import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.config';
import { createStructuredLogger, type StructuredLogger } from '../../utils/structured-logger';
import { AIOrchestrator, type OrchestratorLimits } from '../../ai/orchestrator/orchestrator';
import { AILogger } from '../../ai/logging/ai.logger';
import type { ProviderFactory } from '../../ai/providers/provider.factory';
import { projectAgent } from '../../ai/registry/agent.registry';
import { ToolRegistry } from '../../ai/registry/tool.registry';
import { TopicRegistry } from '../../ai/registry/topic.registry';
import { ToolRunner } from '../../ai/runners/tool.runner';
import {
  AiExecutionAuthorization,
  type AiExecutionScope,
} from '../../ai/security/ai-execution-authorization';
import type { AIToolDefinition } from '../../ai/core/types';
import type { PrismaService } from '../prisma.service';
import type { AiChildCompletionPort } from './ai-child-completion.port';
import {
  AI_DISPATCH_LIMITS,
  AiExecutionDispatchRepository,
  type AiDispatchClaim,
} from './ai-execution-dispatch.repository';

/**
 * Phase 2.8D.3B - durable AI worker.
 *
 * It owns no admission authority: it claims one persisted `pending` run,
 * rebuilds authority from rows through `AiExecutionAuthorization.resume`, runs
 * the existing ReAct orchestrator with the claimed scope and persists the
 * outcome with a fenced update. A crash before the final update leaves a lease
 * that recovery can expire; a late worker is fenced by the attempt token.
 */

export type AiWorkerOutcome =
  | { kind: 'idle' }
  | { kind: 'completed'; runId: string; tenantId: string }
  | { kind: 'failed'; runId: string; tenantId: string; reason: string }
  | { kind: 'revoked'; runId: string; tenantId: string }
  | { kind: 'deadline'; runId: string; tenantId: string };

export interface AiExecutionWorkerDeps {
  prisma: PrismaService;
  authorization: AiExecutionAuthorization;
  providerFactory: Pick<ProviderFactory, 'create'>;
  childCompletion?: AiChildCompletionPort;
  workerId: string;
  leaseSeconds?: number;
  executionEnabled?: () => boolean;
  maxDispatchAttempts?: number;
  limits?: Partial<OrchestratorLimits>;
  logger?: StructuredLogger;
  /** Test override; defaults to one third of the lease. */
  heartbeatIntervalMs?: number;
  /** Test kill switch: a worker without heartbeat can lose its lease. */
  heartbeatEnabled?: boolean;
}

function boundedLease(value: number | undefined): number {
  return Math.min(
    Math.max(value ?? AI_DISPATCH_LIMITS.defaultLeaseSeconds, AI_DISPATCH_LIMITS.minLeaseSeconds),
    AI_DISPATCH_LIMITS.maxLeaseSeconds,
  );
}

export class AiExecutionWorker {
  private readonly dispatch: AiExecutionDispatchRepository;
  private readonly leaseSeconds: number;
  private readonly executionEnabled: () => boolean;
  private readonly maxDispatchAttempts: number;
  private readonly log: StructuredLogger;

  constructor(private readonly deps: AiExecutionWorkerDeps) {
    this.dispatch = new AiExecutionDispatchRepository(deps.prisma);
    this.leaseSeconds = boundedLease(deps.leaseSeconds);
    this.executionEnabled =
      deps.executionEnabled ?? (() => env.TENANT_PRIVATE_AI_EXECUTION_ENABLED);
    this.maxDispatchAttempts =
      deps.maxDispatchAttempts ?? AI_DISPATCH_LIMITS.maxDispatchAttempts;
    this.log = deps.logger ?? createStructuredLogger('AiExecutionWorker');
  }

  async runOnce(): Promise<AiWorkerOutcome> {
    await this.dispatch.expireDeadlines();
    await this.dispatch.recoverExpired({ maxDispatchAttempts: this.maxDispatchAttempts });

    const claim = await this.dispatch.claimNext({ leaseSeconds: this.leaseSeconds });
    if (!claim) return { kind: 'idle' };

    if (!this.executionEnabled()) {
      await this.deps.authorization.abandonClaim(
        claim.runId,
        claim.attemptToken,
        'global_gate_disabled',
      );
      return { kind: 'revoked', runId: claim.runId, tenantId: claim.tenantId };
    }

    const resumed = await this.deps.authorization.resume(claim.runId, claim.attemptToken);
    if (!resumed) {
      await this.deps.authorization.abandonClaim(
        claim.runId,
        claim.attemptToken,
        'authority_changed',
      );
      return { kind: 'revoked', runId: claim.runId, tenantId: claim.tenantId };
    }

    const abort = new AbortController();
    const heartbeat = this.startHeartbeat(resumed.scope, abort);
    try {
      return await this.executeClaim(claim, resumed.scope, resumed.tools, abort.signal);
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
  }

  private async executeClaim(
    claim: AiDispatchClaim,
    scope: AiExecutionScope,
    tools: AIToolDefinition[],
    abortSignal: AbortSignal,
  ): Promise<AiWorkerOutcome> {
    const prepared = await this.prepare(claim, abortSignal);
    if (!prepared) {
      await this.deps.authorization.finish(scope, 'failed', (tx, runId) =>
        this.settle(tx, runId),
      );
      return { kind: 'failed', runId: claim.runId, tenantId: claim.tenantId, reason: 'context_invalid' };
    }

    const orchestrator = new AIOrchestrator(
      this.deps.providerFactory as ProviderFactory,
      new TopicRegistry(this.deps.prisma),
      new ToolRegistry(this.deps.prisma),
      new ToolRunner(this.deps.authorization),
      new AILogger(this.deps.prisma),
      this.deps.limits,
      this.deps.authorization,
    );

    const result = await orchestrator.run({
      context: prepared.context,
      lineId: prepared.lineId,
      agent: prepared.agent,
      historyMessages: prepared.historyMessages,
      execution: scope,
      admittedTools: tools,
      topicPrompt: prepared.topicPrompt,
      promptSnapshot: prepared.promptSnapshot,
      deferFinalization: true,
    });

    const status = result.handled && result.responseText ? 'completed' : 'failed';
    const finished = await this.deps.authorization.finish(
      scope,
      status,
      async (tx, runId) => {
        await tx.$executeRaw`
          UPDATE ai_runs SET model_response = ${result.responseText?.slice(0, 16_000) ?? null}
          WHERE id = ${runId}::uuid`;
        await this.settle(tx, runId);
      },
    );

    if (!finished) {
      // A lost lease is not a result. Recovery will settle the run and the
      // waiting parent from persisted evidence; nothing is overwritten here.
      // If the run already reached a terminal state, settle the parent now in a
      // separate short transaction (never repeating the child).
      await this.deps.prisma.$transaction(async (tx) => this.settle(tx, claim.runId));
      return { kind: 'failed', runId: claim.runId, tenantId: claim.tenantId, reason: 'lease_lost' };
    }

    this.log('info', 'ai.execution.worker.finished', claim.runId, {
      tenantId: claim.tenantId,
      status,
      workerId: this.deps.workerId,
    });
    return status === 'completed'
      ? { kind: 'completed', runId: claim.runId, tenantId: claim.tenantId }
      : { kind: 'failed', runId: claim.runId, tenantId: claim.tenantId, reason: 'run_failed' };
  }

  async runUntilIdle(maxIterations = 20): Promise<AiWorkerOutcome[]> {
    const outcomes: AiWorkerOutcome[] = [];
    for (let index = 0; index < maxIterations; index += 1) {
      const outcome = await this.runOnce();
      if (outcome.kind === 'idle') break;
      outcomes.push(outcome);
    }
    return outcomes;
  }

  /**
   * Lease heartbeat. It is a short standalone UPDATE (never a held
   * transaction), renews at one third of the lease, and aborts the in-flight
   * work when the lease can no longer be renewed. It never extends the
   * deadline, resets counters or restores authority: those are revalidated
   * separately on every model step and tool call.
   */
  private startHeartbeat(scope: AiExecutionScope, abort: AbortController): NodeJS.Timeout | undefined {
    if (this.deps.heartbeatEnabled === false) return undefined;
    const intervalMs =
      this.deps.heartbeatIntervalMs ??
      Math.max(250, Math.floor((this.leaseSeconds * 1000) / 3));
    let inFlight = false;
    let stopped = false;
    const timer = setInterval(() => {
      if (inFlight || stopped) return;
      inFlight = true;
      void this.deps.authorization
        .renewLease(scope, this.leaseSeconds)
        .then((renewed) => {
          if (!renewed) {
            stopped = true;
            abort.abort();
          }
        })
        .catch(() => {
          stopped = true;
          abort.abort();
        })
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  private async settle(tx: Prisma.TransactionClient, runId: string): Promise<void> {
    await this.deps.childCompletion?.settle(tx, runId);
  }

  private async prepare(
    claim: AiDispatchClaim,
    abortSignal?: AbortSignal,
  ): Promise<
    | {
        context: {
          conversationId: string;
          citizenId: string;
          phone: string;
          messageId: string;
          messageText: string;
          flowState: string;
          correlationId: string;
          abortSignal?: AbortSignal;
        };
        lineId: string;
        agent: ReturnType<typeof projectAgent>;
        topicPrompt: {
          topicId: string;
          topicSlug: string;
          promptId: string;
          promptContent: string;
        };
        promptSnapshot: string;
        historyMessages: Array<{ role: 'user' | 'assistant'; content: string }>;
      }
    | undefined
  > {
    const run = await this.deps.prisma.aiRun.findUnique({
      where: { id: claim.runId },
      include: {
        conversation: { include: { meta: true } },
        citizen: true,
        agent: true,
        topic: true,
        prompt: true,
      },
    });
    if (!run || !run.sourceMessageId || !run.deadline) return undefined;

    const source = await this.deps.prisma.message.findUnique({
      where: { id: run.sourceMessageId },
      select: { body: true },
    });
    const history = await this.deps.prisma.message.findMany({
      where: { conversationId: run.conversationId, id: { not: run.sourceMessageId } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { direction: true, body: true },
    });

    return {
      context: {
        conversationId: run.conversationId,
        citizenId: run.citizenId,
        phone: run.citizen.phone ?? '',
        messageId: run.sourceMessageId,
        messageText: run.inputMessage || source?.body || '',
        flowState: run.conversation.meta?.flowState ?? 'BOT_FLOW',
        correlationId: run.correlationId ?? run.id,
        ...(abortSignal ? { abortSignal } : {}),
      },
      lineId: run.communicationLineId,
      agent: projectAgent(run.agent),
      topicPrompt: {
        topicId: run.topicId,
        topicSlug: run.topic.slug,
        promptId: run.promptId,
        promptContent: run.prompt.content,
      },
      promptSnapshot: run.promptSnapshot || run.prompt.content,
      historyMessages: history
        .reverse()
        .filter((message) => typeof message.body === 'string')
        .map((message) => ({
          role: message.direction === 'inbound' ? ('user' as const) : ('assistant' as const),
          content: message.body as string,
        })),
    };
  }
}
