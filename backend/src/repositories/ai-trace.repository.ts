import type { Prisma } from '@prisma/client';
import { requireTenantId } from '../database/tenant-context';
import type { PrismaService } from '../services/prisma.service';

type TraceStepType =
  | 'routing'
  | 'llm_call'
  | 'tool_call'
  | 'tool_rejected'
  | 'state_transition'
  | 'guardrail'
  | 'outbound';

export type RunTerminationCode =
  | 'completed'
  | 'max_steps'
  | 'blocked_state'
  | 'handoff'
  | 'guardrail'
  | 'aborted'
  | 'error';

export interface TraceStepWrite {
  sequenceOrder: number;
  stepType: TraceStepType;
  name: string;
  status: 'ok' | 'error' | 'blocked' | 'skipped';
  toolCallId?: string;
  iteration?: number;
  startedAt?: Date;
  finishedAt?: Date;
  durationMs?: number;
  metadata?: Prisma.InputJsonObject;
}

interface RunSummary {
  terminationCode: RunTerminationCode;
  totalDurationMs: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
}

interface OutboundTraceLink {
  outboundMessageId: string;
  outboxEventId: string;
}

export class AiTraceRepository {
  constructor(
    private readonly prisma: Pick<
      PrismaService,
      'aiRun' | 'aiTraceStep' | 'message' | 'outboxEvent'
    >,
  ) {}

  async createStep(runId: string, step: TraceStepWrite): Promise<void> {
    const tenantId = requireTenantId();
    const { toolCallId, ...data } = step;
    await this.prisma.aiTraceStep.create({
      data: {
        ...data,
        tenantId,
        run: { connect: { id: runId, tenantId } },
        ...(toolCallId ? { toolCall: { connect: { id: toolCallId, tenantId, runId } } } : {}),
      },
    });
  }

  async updateRunSummary(runId: string, summary: RunSummary): Promise<void> {
    const tenantId = requireTenantId();
    await this.prisma.aiRun.update({ where: { id: runId, tenantId }, data: summary });
  }

  async linkOutboundToRun(
    runId: string,
    conversationId: string,
    idempotencyKey: string,
  ): Promise<OutboundTraceLink | undefined> {
    const tenantId = requireTenantId();
    const where = { tenantId_idempotencyKey: { tenantId, idempotencyKey }, conversationId };
    const [message, event] = await Promise.all([
      this.prisma.message.findUnique({
        where: { ...where, direction: 'outbound' },
        select: { id: true },
      }),
      this.prisma.outboxEvent.findUnique({ where, select: { id: true } }),
    ]);
    if (!message || !event) return undefined;
    const link = { outboundMessageId: message.id, outboxEventId: event.id };
    await this.prisma.aiRun.update({
      where: { id: runId, tenantId, conversationId },
      data: link,
    });
    return link;
  }
}
