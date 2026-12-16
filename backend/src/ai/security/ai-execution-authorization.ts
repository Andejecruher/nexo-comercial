import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type AiRun } from '@prisma/client';
import { env } from '../../config/env.config';
import type { PrismaService } from '../../services/prisma.service';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { createStructuredLogger } from '../../utils/structured-logger';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { DepartmentRepository } from '../../repositories/department.repository';
import { EventRepository } from '../../repositories/event.repository';
import { NeighborhoodRepository } from '../../repositories/neighborhood.repository';
import { HistoricalDepartmentSource } from '../../repositories';
import { TENANT_AI_EXECUTION_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import { TENANT_OPERATION_PERMISSIONS } from '../../services/authorization/domain-operation-permissions';
import type { AIToolCall, AIToolDefinition } from '../core/types';
import { isBotAllowed } from '../fsm/fsm-guards';
import { projectAgent, type ResolvedLineAgent } from '../registry/agent.registry';
import type { ResolvedTopicPrompt } from '../registry/topic.registry';
import { ToolRegistry } from '../registry/tool.registry';
import { GetMunicipalInfoTool } from '../tools/get-municipal-info.tool';
import { GetWeeklyEventsTool } from '../tools/get-weekly-events.tool';
import { ValidateNeighborhoodTool } from '../tools/validate-neighborhood.tool';
import { UpdateCitizenProfileTool } from '../tools/update-citizen-profile.tool';
import { isInternalAiToolHandlerKey } from '../tools/internal-tool.catalog';
import {
  TenantDomainAdapter,
  TENANT_OPERATIONS,
  isTenantOperation,
  type TenantOperation,
} from '../adapters/tenant-domain.adapter';
import { containAbandonedAttempt } from './ai-run-recovery';
import { validatesToolInput } from './tool-input-schema';
import { readConversationalControl } from '../../repositories/conversational-control.reader';
import { automatedControlAllowed } from '../../config/conversational-control';
import type { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';

export type AiExecutionPrincipal =
  | { kind: 'historical_compat'; trigger: 'historical_inbound_message' }
  | { kind: 'human_initiated'; actorUserId: string }
  | { kind: 'inbound_provider'; sourceEventId: string }
  | { kind: 'automation'; policyId: string }
  | { kind: 'platform_maintenance'; operation: string };

type AdmittedPrincipal =
  | { kind: 'historical_compat'; trigger: 'historical_inbound_message' }
  | { kind: 'human_initiated'; actorUserId: string; tenantId: string };

const HISTORICAL_POLICY = 'historical-inbound:v1';
const HUMAN_POLICY = 'human-initiated:live:v1';
const LEASE_MS = 120_000;
/**
 * A durable admission is an intent, not a claim: the run waits in `pending`
 * until a worker claims it. The admission deadline bounds that wait; it is
 * always clamped by the parent workflow deadline when one exists.
 */
const ADMISSION_DEADLINE_MS = 15 * 60_000;
const scopes = new WeakSet<object>();
const log = createStructuredLogger('AiExecutionAuthorization');

export interface AiExecutionScope {
  readonly executionId: string;
  readonly attemptToken: string;
  readonly deadline: Date;
  readonly principal: AdmittedPrincipal;
}

function policyFor(principal: AdmittedPrincipal): string {
  return principal.kind === 'historical_compat' ? HISTORICAL_POLICY : HUMAN_POLICY;
}

// The permission table is shared with workflow `domain_tool` steps: see
// services/authorization/domain-operation-permissions.ts.

type Admission =
  | { kind: 'admitted'; scope: AiExecutionScope; tools: AIToolDefinition[] }
  | { kind: 'queued'; executionId: string; tools: AIToolDefinition[] }
  | { kind: 'replay'; executionId: string };

/** A worker-claimed execution: the scope is rebuilt from persisted rows. */
export interface ResumedAiExecution {
  scope: AiExecutionScope;
  tools: AIToolDefinition[];
}

export type StartExecutionInput = Selection & {
  principal: AiExecutionPrincipal;
  agent: ResolvedLineAgent['agent'];
  topic: ResolvedTopicPrompt;
  correlationId: string;
  maxIterations: number;
  maxToolCalls: number;
  /** Server-derived upper bound (the parent workflow deadline). Never a payload. */
  deadlineAt?: Date;
};

type Selection = Pick<
  AiRun,
  'conversationId' | 'citizenId' | 'communicationLineId' | 'agentId' | 'topicId' | 'promptId'
> & {
  sourceMessageId: string;
  tenantId?: string | null;
};

const operations = {
  validateNeighborhood: ['query'],
  getMunicipalInfo: ['category', 'query'],
  getWeeklyEvents: ['categoria', 'dia_semana', 'ubicacion', 'requiere_registro', 'limite'],
  updateCitizenProfile: ['citizenId', 'phone', 'name', 'neighborhood', 'email', 'interests'],
} as const;
type Operation = keyof typeof operations;

function operationFor(tool: AIToolDefinition): Operation | undefined {
  if (
    tool.kind !== 'internal' ||
    !tool.inputSchema ||
    !isInternalAiToolHandlerKey(tool.internalKey)
  ) {
    return undefined;
  }
  return Object.prototype.hasOwnProperty.call(operations, tool.internalKey)
    ? (tool.internalKey as Operation)
    : undefined;
}

function tenantOperationFor(tool: AIToolDefinition): TenantOperation | undefined {
  if (
    tool.kind !== 'internal' ||
    !tool.inputSchema ||
    !isInternalAiToolHandlerKey(tool.internalKey)
  ) {
    return undefined;
  }
  return isTenantOperation(tool.internalKey) ? tool.internalKey : undefined;
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, entry: unknown) => {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)));
        }
        return entry;
      }),
    )
    .digest('hex');
}

function toolDenied(reason: string): Record<string, unknown> {
  return { error: 'AI_TOOL_DENIED', reason };
}

export class AiExecutionAuthorization {
  private readonly registry: ToolRegistry;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeNotifier?: RealtimeNotifier,
  ) {
    this.registry = new ToolRegistry(prisma);
  }

  /**
   * Immediate admission (legacy inbound path): the caller executes the run in
   * its own process, so the row is claimed at creation.
   */
  async start(input: StartExecutionInput): Promise<Admission | undefined> {
    return this.begin(input, false);
  }

  /**
   * Durable admission: persists the intent as a `pending` run with no lease and
   * no attempt token. A worker discovers and claims it later, so a crash
   * between the HTTP commit and the hand-off cannot lose work.
   */
  async admit(input: StartExecutionInput): Promise<Admission | undefined> {
    return this.begin(input, true);
  }

  private async begin(
    input: StartExecutionInput,
    durable: boolean,
  ): Promise<Admission | undefined> {
    const principal = input.principal;
    if (principal.kind === 'historical_compat') {
      if (principal.trigger !== 'historical_inbound_message') return undefined;
    } else if (principal.kind === 'human_initiated') {
      if (!isUuid(principal.actorUserId)) return undefined;
    } else {
      // inbound_provider, automation and platform_maintenance are recognized
      // principals but no approved persisted policy producer exists yet, so
      // they remain denied by default.
      return undefined;
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ai:${input.sourceMessageId}`}, 0))`;
      const prior = await tx.aiRun.findUnique({
        where: { sourceMessageId: input.sourceMessageId },
      });
      if (prior) {
        const expectedActor = principal.kind === 'human_initiated' ? principal.actorUserId : null;
        if (
          prior.principalKind !== principal.kind ||
          prior.actorUserId !== expectedActor ||
          prior.conversationId !== input.conversationId ||
          prior.citizenId !== input.citizenId ||
          prior.communicationLineId !== input.communicationLineId
        )
          return undefined;
        // A lost model turn cannot be reconstructed without resubmitting it.
        // Preserve its identity and effect history, and expire abandoned attempts.
        await containAbandonedAttempt(tx, prior.id);
        return { kind: 'replay' as const, executionId: prior.id };
      }

      const tenantId =
        principal.kind === 'human_initiated'
          ? await this.conversationTenant(tx, input.conversationId)
          : null;
      if (principal.kind === 'human_initiated') {
        if (!tenantId) return undefined;
        if (!(await this.isDelegated(tx, principal.actorUserId, tenantId))) return undefined;
      }

      const configuration = await this.configuration(tx, { ...input, tenantId });
      if (
        !configuration ||
        digest(configuration.agent) !== digest(input.agent) ||
        configuration.promptContent !== input.topic.promptContent
      )
        return undefined;
      const admitted: AdmittedPrincipal =
        principal.kind === 'human_initiated'
          ? { kind: 'human_initiated', actorUserId: principal.actorUserId, tenantId: tenantId! }
          : { kind: 'historical_compat', trigger: 'historical_inbound_message' };
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      const requestedDeadline = durable
        ? new Date(now.getTime() + ADMISSION_DEADLINE_MS)
        : new Date(now.getTime() + LEASE_MS);
      // A child can never outlive its parent workflow.
      const deadline =
        durable && input.deadlineAt && input.deadlineAt.getTime() < requestedDeadline.getTime()
          ? input.deadlineAt
          : requestedDeadline;
      if (durable && deadline.getTime() <= now.getTime()) return undefined;
      const attemptToken = durable ? null : randomUUID();

      const pick = admitted.kind === 'human_initiated' ? tenantOperationFor : operationFor;
      const tools = configuration.bindings
        .filter((tool) => pick(tool) !== undefined)
        .filter(
          (tool) =>
            configuration.bindings.filter((candidate) => candidate.name === tool.name).length === 1,
        );

      const run = await tx.aiRun.create({
        data: {
          conversationId: input.conversationId,
          citizenId: input.citizenId,
          communicationLineId: input.communicationLineId,
          sourceMessageId: input.sourceMessageId,
          agentId: input.agentId,
          topicId: input.topicId,
          promptId: input.promptId,
          provider: configuration.agent.provider,
          model: configuration.agent.model,
          inputMessage: '',
          promptSnapshot: '',
          maxSteps: input.maxIterations,
          maxToolCalls: input.maxToolCalls,
          principalKind: admitted.kind,
          actorUserId: admitted.kind === 'human_initiated' ? admitted.actorUserId : null,
          policyIdentity: policyFor(admitted),
          configurationDigest: configuration.identity,
          createdAt: now,
          correlationId: input.correlationId,
          status: durable ? 'pending' : 'running',
          attemptToken,
          leaseUntil: durable ? null : deadline,
          deadline,
        },
      });
      if (durable) return { kind: 'queued' as const, executionId: run.id, tools };

      const scope: AiExecutionScope = Object.freeze({
        executionId: run.id,
        attemptToken: attemptToken!,
        deadline,
        principal: Object.freeze(admitted),
      });
      scopes.add(scope);
      return { kind: 'admitted' as const, scope, tools };
    });
  }

  /**
   * Rebuilds a scope for a run a worker has just claimed. The attempt token and
   * every authority fact come from persisted rows; nothing is taken from a
   * transport payload. Returns undefined when the live revalidation fails.
   */
  async resume(runId: string, attemptToken: string): Promise<ResumedAiExecution | undefined> {
    if (!isUuid(runId) || !isUuid(attemptToken)) return undefined;
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.aiRun.findUnique({ where: { id: runId } });
      if (
        !run ||
        run.status !== 'running' ||
        run.attemptToken !== attemptToken ||
        !run.deadline
      ) {
        return undefined;
      }
      let principal: AdmittedPrincipal;
      if (run.principalKind === 'human_initiated') {
        if (!run.actorUserId) return undefined;
        const tenantId = await this.conversationTenant(tx, run.conversationId);
        if (!tenantId) return undefined;
        principal = { kind: 'human_initiated', actorUserId: run.actorUserId, tenantId };
      } else if (run.principalKind === 'historical_compat') {
        principal = { kind: 'historical_compat', trigger: 'historical_inbound_message' };
      } else {
        return undefined;
      }
      const scope: AiExecutionScope = Object.freeze({
        executionId: run.id,
        attemptToken,
        deadline: run.deadline,
        principal: Object.freeze(principal),
      });
      scopes.add(scope);
      const live = await this.live(tx, scope);
      if (!live) return undefined;
      const pick = principal.kind === 'human_initiated' ? tenantOperationFor : operationFor;
      const tools = live.configuration.bindings
        .filter((tool) => pick(tool) !== undefined)
        .filter(
          (tool) =>
            live.configuration.bindings.filter((candidate) => candidate.name === tool.name)
              .length === 1,
        );
      return { scope, tools };
    });
  }

  /**
   * Renews the lease of a live claim. It never extends the absolute deadline,
   * never resets a budget or counter, never revives an expired lease and never
   * restores lost authority. A false result means the caller is fenced and must
   * stop producing effects.
   *
   * Uses the PostgreSQL clock so a skewed worker clock cannot extend a lease.
   */
  async renewLease(scope: AiExecutionScope, leaseSeconds: number): Promise<boolean> {
    if (!scopes.has(scope)) return false;
    const bounded = Math.min(300, Math.max(5, Math.ceil(leaseSeconds)));
    const rows = await this.prisma.$executeRaw`
      UPDATE ai_runs
      SET lease_until = LEAST(deadline, clock_timestamp() + make_interval(secs => ${bounded}))
      WHERE id = ${scope.executionId}::uuid
        AND attempt_token = ${scope.attemptToken}::uuid
        AND status = 'running' AND stop_reason IS NULL
        AND lease_until > clock_timestamp()
        AND deadline > clock_timestamp()`;
    return rows === 1;
  }

  /** Settles a claim whose authority was lost, without touching counters. */
  async abandonClaim(runId: string, attemptToken: string, reason: string): Promise<boolean> {
    const rows = await this.prisma.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = ${reason.slice(0, 40)},
        finished_at = clock_timestamp()
      WHERE id = ${runId}::uuid AND attempt_token = ${attemptToken}::uuid
        AND status = 'running'`;
    return rows === 1;
  }

  async nextStep(scope: AiExecutionScope): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const live = await this.guard(tx, scope);
      if (!live || live.run.steps >= live.run.maxSteps) return false;
      return (
        (await tx.$executeRaw`
        UPDATE ai_runs SET steps = steps + 1 WHERE id = ${scope.executionId}::uuid
          AND attempt_token = ${scope.attemptToken}::uuid AND lease_until > clock_timestamp()`) ===
        1
      );
    });
  }

  async revalidate(scope: AiExecutionScope): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => (await this.guard(tx, scope)) !== undefined);
  }

  /**
   * Finalizes a run. `after` runs inside the same transaction, so a parent
   * workflow step can be settled atomically with the child result: either both
   * commit or neither does.
   */
  async finish(
    scope: AiExecutionScope,
    status: 'completed' | 'failed' | 'skipped',
    after?: (tx: Prisma.TransactionClient, runId: string) => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const finished = await this.finishInTransaction(tx, scope, status);
      if (finished && after) await after(tx, scope.executionId);
      return finished;
    });
  }

  async commitReply(
    tx: Prisma.TransactionClient,
    scope: AiExecutionScope,
    persist: (resource: { conversationId: string; phone: string; lineId: string }) => Promise<void>,
  ): Promise<boolean> {
    const live = await this.live(tx, scope);
    if (!live) return false;
    await persist({
      conversationId: live.run.conversationId,
      phone: live.configuration.phone,
      lineId: live.run.communicationLineId,
    });
    if (!(await this.finishInTransaction(tx, scope, 'completed')))
      throw new Error('AI_EXECUTION_LEASE_LOST');
    return true;
  }

  private async finishInTransaction(
    tx: Prisma.TransactionClient,
    scope: AiExecutionScope,
    status: 'completed' | 'failed' | 'skipped',
  ) {
    if (!(await this.lease(tx, scope))) return false;
    return (
      (await tx.$executeRaw`
        UPDATE ai_runs SET status = ${status}::ai_run_status, finished_at = clock_timestamp()
        WHERE id = ${scope.executionId}::uuid AND attempt_token = ${scope.attemptToken}::uuid
          AND status = 'running'
          AND lease_until > clock_timestamp() AND deadline > clock_timestamp()`) === 1
    );
  }

  /**
   * Lease-only check used to finalize a run. A tool adapter may legitimately
   * change the configuration mid-run (handover silences the bot); that must not
   * prevent the run that performed the effect from committing its final status.
   */
  private async lease(tx: Prisma.TransactionClient, scope: AiExecutionScope) {
    if (!scopes.has(scope)) return undefined;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM ai_runs WHERE id = ${scope.executionId}::uuid
        AND principal_kind = ${scope.principal.kind}
        AND policy_identity = ${policyFor(scope.principal)}
        AND attempt_token = ${scope.attemptToken}::uuid AND status = 'running'
        AND stop_reason IS NULL
        AND lease_until > clock_timestamp() AND deadline > clock_timestamp()
      FOR UPDATE`;
    if (!rows.length) return undefined;
    return tx.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
  }

  /**
   * Loop guard. It proves the run still holds its lease and, for a private run,
   * that the actor's live delegation is intact. It deliberately does NOT require
   * the configuration to be unchanged: a handover tool legitimately silences the
   * bot inside the same run. Tool invocation still performs the full
   * configuration check, so no further effect is applied after a handoff.
   */
  private async guard(tx: Prisma.TransactionClient, scope: AiExecutionScope) {
    const run = await this.lease(tx, scope);
    if (!run) return undefined;
    const tenantId =
      run.principalKind === 'human_initiated'
        ? await this.conversationTenant(tx, run.conversationId)
        : undefined;
    if (run.principalKind === 'human_initiated' && !tenantId) {
      await this.retire(tx, run.id, 'authority_changed');
      return undefined;
    }
    // Human control is a live boundary, not a cached flag. It is checked on
    // every model step and every tool call, so a handover during an in-flight
    // provider call stops the next step even if no lease was lost.
    const control = await readConversationalControl(tx, run.conversationId, tenantId ?? undefined);
    if (!control || !automatedControlAllowed(control.state)) {
      await this.retire(tx, run.id, 'human_control');
      return undefined;
    }
    if (run.principalKind !== 'human_initiated') return this.live(tx, scope);
    if (!run.actorUserId) {
      await this.retire(tx, run.id, 'authority_changed');
      return undefined;
    }
    const permissions = await this.permissionsFor(tx, run.actorUserId, tenantId!);
    if (permissions === undefined) {
      await this.retire(tx, run.id, 'authority_changed');
      return undefined;
    }
    return { run, tenantId: tenantId!, permissions };
  }

  async cancel(scope: AiExecutionScope): Promise<void> {
    if (!scopes.has(scope)) return;
    await this.prisma.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = 'cancelled', finished_at = clock_timestamp()
      WHERE id = ${scope.executionId}::uuid AND attempt_token = ${scope.attemptToken}::uuid
        AND status = 'running' AND lease_until > clock_timestamp()`;
  }

  /** Cancels an admitted run that no worker has claimed yet. */
  async cancelPending(runId: string, actorUserId: string, tenantId: string): Promise<boolean> {
    const rows = await this.prisma.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = 'cancelled',
        finished_at = clock_timestamp()
      WHERE id = ${runId}::uuid AND principal_kind = 'human_initiated'
        AND actor_user_id = ${actorUserId}::uuid AND status = 'pending'
        AND attempt_token IS NULL AND lease_until IS NULL
        AND EXISTS (
          SELECT 1 FROM conversations c
          WHERE c.id = ai_runs.conversation_id
            AND c.conversation_tenant_id = ${tenantId}::uuid
        )`;
    return rows === 1;
  }

  async invoke(
    scope: AiExecutionScope,
    ordinal: number,
    call: AIToolCall,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!Number.isSafeInteger(ordinal) || ordinal < 1 || !scopes.has(scope))
      return toolDenied('invalid_scope');
    return this.prisma.$transaction(async (tx) => {
      const live = await this.live(tx, scope);
      if (!live || signal?.aborted || ordinal > (live.run.maxToolCalls ?? 0))
        return toolDenied('execution_unavailable');
      const { run, configuration } = live;
      const matching = configuration.bindings.filter((binding) => binding.name === call.name);
      if (matching.length !== 1) {
        log('info', 'ai.tool.denied', run.correlationId ?? undefined, {
          executionId: run.id,
          ordinal,
          reason: 'binding_unavailable',
        });
        return toolDenied('binding_unavailable');
      }
      const [tool] = matching;
      const human = run.principalKind === 'human_initiated';
      const operation = human ? tenantOperationFor(tool) : operationFor(tool);
      const allowed = operation
        ? human
          ? TENANT_OPERATIONS[operation as TenantOperation]
          : operations[operation as Operation]
        : undefined;
      const input = call.input;
      const schemaOk = input !== undefined && validatesToolInput(tool.inputSchema, input);
      const allowedFields =
        schemaOk &&
        allowed !== undefined &&
        Object.keys(input).every((key) => allowed.includes(key));
      const conversationOk =
        input === undefined ||
        input.conversationId === undefined ||
        (typeof input.conversationId === 'string' &&
          input.conversationId === run.conversationId);
      const resourceOk =
        schemaOk &&
        resourceMatches(input, 'citizenId', run.citizenId) &&
        conversationOk &&
        (input.phone === undefined ||
          (typeof input.phone === 'string' &&
            normalizePhoneForStorage(input.phone) === configuration.phone));
      const permissionOk =
        !human ||
        (operation !== undefined &&
          live.permissions !== undefined &&
          TENANT_OPERATION_PERMISSIONS[operation as TenantOperation].every((permission) =>
            live.permissions!.includes(permission),
          ));
      const reason = !operation
        ? 'operation_blocked'
        : !schemaOk || !allowedFields
          ? 'invalid_parameters'
          : !resourceOk
            ? 'resource_outside_execution'
            : !permissionOk
              ? 'permission_denied'
              : undefined;
      const requestHash = digest({
        toolId: tool.id,
        validInput: schemaOk ? input : undefined,
        reason,
      });
      const prior = await tx.aiToolCall.findUnique({
        where: { runId_invocationOrdinal: { runId: run.id, invocationOrdinal: ordinal } },
      });
      if (prior) {
        if (prior.requestHash !== requestHash) return toolDenied('invocation_conflict');
        if (prior.status === 'completed') return outputRecord(prior.outputPayload);
        return toolDenied(prior.decisionReason ?? 'invocation_unavailable');
      }
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      await tx.aiRun.update({ where: { id: run.id }, data: { toolCallsCount: { increment: 1 } } });
      const invocation = await tx.aiToolCall.create({
        data: {
          runId: run.id,
          toolId: tool.id,
          toolName: tool.name,
          invocationOrdinal: ordinal,
          attemptToken: scope.attemptToken,
          requestHash,
          decisionReason: reason,
          status: reason ? 'blocked' : 'running',
          finishedAt: reason ? now : undefined,
        },
      });
      if (reason || !operation || !input) return toolDenied(reason ?? 'operation_blocked');

      const result = human
        ? await new TenantDomainAdapter(tx, {
            tenantId: live.tenantId!,
            actorUserId: run.actorUserId ?? '',
            conversationId: run.conversationId,
            citizenId: run.citizenId,
            communicationLineId: run.communicationLineId,
          }, this.realtimeNotifier).execute(operation as TenantOperation, input)
        : await this.executeLocal(tx, operation as Operation, input, run.citizenId);
      const [{ alive, finishedAt }] = await tx.$queryRaw<{ alive: boolean; finishedAt: Date }[]>`
        SELECT lease_until > clock_timestamp() AND deadline > clock_timestamp() AS alive,
          clock_timestamp() AS "finishedAt" FROM ai_runs WHERE id = ${run.id}::uuid`;
      // Throwing rolls back the local effect and its receipt together.
      if (!alive || signal?.aborted) throw new Error('AI_EXECUTION_LEASE_LOST_OR_CANCELLED');
      await tx.aiToolCall.update({
        where: { id: invocation.id },
        data: {
          status: 'completed',
          outputPayload: outputRecord(result),
          finishedAt,
          durationMs: finishedAt.getTime() - now.getTime(),
        },
      });
      return result;
    });
  }

  private async executeLocal(
    tx: Prisma.TransactionClient,
    operation: Operation,
    input: Record<string, unknown>,
    citizenId: string,
  ) {
    const db = tx as PrismaService;
    const neighborhoods = new NeighborhoodRepository(db);
    switch (operation) {
      case 'updateCitizenProfile': {
        const tool = new UpdateCitizenProfileTool(new CitizenRepository(db), neighborhoods);
        const result = outputRecord(await tool.execute({
          citizenId, name: input.name, email: input.email,
          neighborhood: input.neighborhood, interests: input.interests,
        }));
        // The domain tool returns a full contact row. It is not model evidence.
        return result.updated === true ? { updated: true } : { error: 'PROFILE_UPDATE_DENIED' };
      }
      case 'validateNeighborhood':
        return outputRecord(await new ValidateNeighborhoodTool(neighborhoods).execute(input));
      case 'getMunicipalInfo':
        return outputRecord(
          await new GetMunicipalInfoTool(
            new EventRepository(db),
            new HistoricalDepartmentSource(new DepartmentRepository(db)),
          ).execute(input),
        );
      case 'getWeeklyEvents': {
        const events = new EventRepository(db);
        return outputRecord(await new GetWeeklyEventsTool(events, events).execute(input));
      }
    }
  }

  private async live(tx: Prisma.TransactionClient, scope: AiExecutionScope) {
    if (!scopes.has(scope)) return undefined;
    const rows = await tx.$queryRaw<{ id: string; tenantId: string | null }[]>`
      SELECT r.id, c.conversation_tenant_id AS "tenantId"
      FROM ai_runs r JOIN conversations c ON c.id = r.conversation_id
      WHERE r.id = ${scope.executionId}::uuid
        AND r.principal_kind = ${scope.principal.kind}
        AND r.policy_identity = ${policyFor(scope.principal)}
        AND r.attempt_token = ${scope.attemptToken}::uuid AND r.status = 'running'
        AND r.stop_reason IS NULL
        AND r.lease_until > clock_timestamp() AND r.deadline > clock_timestamp()
      FOR UPDATE OF r`;
    if (!rows.length) return undefined;
    const run = await tx.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
    if (!run.sourceMessageId) return undefined;
    const tenantId = rows[0].tenantId;

    // A child run can never outlive or outrank its parent workflow. This is
    // re-read live on every step and tool invocation, never cached.
    const [parent] = await tx.$queryRaw<{ status: string; deadlineExpired: boolean }[]>`
      SELECT e.status::text AS status,
        (e.deadline_at IS NOT NULL AND e.deadline_at <= clock_timestamp()) AS "deadlineExpired"
      FROM workflow_step_executions s
      JOIN workflow_executions e ON e.id = s.execution_id
      WHERE s.ai_run_id = ${run.id}::uuid`;
    if (parent && (parent.status !== 'pending' && parent.status !== 'running')) {
      await this.retire(tx, run.id, 'parent_authority_changed');
      return undefined;
    }
    if (parent?.deadlineExpired) {
      await this.retire(tx, run.id, 'parent_deadline_exceeded');
      return undefined;
    }

    let permissions: string[] | undefined;
    if (run.principalKind === 'human_initiated') {
      if (!run.actorUserId || !tenantId) {
        await this.retire(tx, run.id, 'authority_changed');
        return undefined;
      }
      permissions = await this.permissionsFor(tx, run.actorUserId, tenantId);
      if (permissions === undefined) {
        await this.retire(tx, run.id, 'authority_changed');
        return undefined;
      }
    }

    const configuration = await this.configuration(tx, {
      ...run,
      sourceMessageId: run.sourceMessageId,
      tenantId,
    });
    if (!configuration || configuration.identity !== run.configurationDigest) {
      await this.retire(tx, run.id, 'authority_changed');
      return undefined;
    }
    return { run, configuration, tenantId, permissions };
  }

  private async retire(
    tx: Prisma.TransactionClient,
    runId: string,
    stopReason: string,
  ): Promise<void> {
    await tx.aiRun.update({
      where: { id: runId },
      data: { status: 'skipped', stopReason, finishedAt: new Date() },
    });
  }

  private async conversationTenant(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ): Promise<string | null> {
    const [row] = await tx.$queryRaw<{ tenantId: string | null }[]>`
      SELECT conversation_tenant_id AS "tenantId" FROM conversations
      WHERE id = ${conversationId}::uuid`;
    return row?.tenantId ?? null;
  }

  /**
   * Live delegation: the actor's current permissions inside one active tenant.
   * It is never cached and never derived from the model. A missing global gate,
   * tenant capability, active tenant, active membership, active user or the
   * execution permission all deny the run.
   */
  private async permissionsFor(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string,
  ): Promise<string[] | undefined> {
    if (!env.TENANT_PRIVATE_AI_EXECUTION_ENABLED) return undefined;
    const [scope] = await tx.$queryRaw<
      { tenantStatus: string; membershipStatus: string; capable: boolean }[]
    >`
      SELECT t.status::text AS "tenantStatus", m.status::text AS "membershipStatus",
        EXISTS (
          SELECT 1 FROM tenant_capabilities tc
          WHERE tc.tenant_id = t.id AND tc.capability = 'ai_execution' AND tc.enabled
        ) AS capable
      FROM tenants t
      JOIN tenant_memberships m ON m.tenant_id = t.id AND m.user_id = ${actorUserId}::uuid
      JOIN users u ON u.id = m.user_id AND u.is_active
      WHERE t.id = ${tenantId}::uuid`;
    if (!scope) return undefined;
    if (scope.tenantStatus !== 'active') return undefined;
    if (scope.membershipStatus !== 'active') return undefined;
    if (!scope.capable) return undefined;

    const rows = await tx.$queryRaw<{ slug: string }[]>`
      SELECT DISTINCT p.slug
      FROM tenant_memberships m
      JOIN tenant_membership_roles tmr
        ON tmr.tenant_id = m.tenant_id AND tmr.membership_id = m.id
      JOIN tenant_roles tr ON tr.tenant_id = tmr.tenant_id AND tr.id = tmr.tenant_role_id
      JOIN tenant_role_permissions trp
        ON trp.tenant_id = tr.tenant_id AND trp.tenant_role_id = tr.id
      JOIN permissions p ON p.id = trp.permission_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.user_id = ${actorUserId}::uuid
        AND p.is_active`;
    const slugs = rows.map((row) => row.slug);
    return slugs.includes(TENANT_AI_EXECUTION_PERMISSION_SLUG) ? slugs : undefined;
  }

  private async isDelegated(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string,
  ): Promise<boolean> {
    return (await this.permissionsFor(tx, actorUserId, tenantId)) !== undefined;
  }

  private async configuration(tx: Prisma.TransactionClient, input: Selection) {
    const tenantId = input.tenantId ?? null;
    const resource = tenantId
      ? await this.tenantResource(tx, input, tenantId)
      : await this.historicalResource(tx, input);
    if (!resource?.phone || !isBotAllowed({ flowState: resource.flow })) return undefined;
    await tx.$queryRaw`
      SELECT b.id FROM ai_topic_tools b JOIN ai_tools t ON t.id = b.tool_id
      WHERE b.topic_id = ${input.topicId}::uuid ORDER BY b.id FOR SHARE OF b, t`;
    const [agentRow, prompt, bindings] = await Promise.all([
      tx.aiAgent.findUniqueOrThrow({ where: { id: input.agentId } }),
      tx.aiPrompt.findUniqueOrThrow({ where: { id: input.promptId } }),
      this.registry.getExecutionBindings(
        tx,
        input.topicId,
        tenantId
          ? { ownerScope: 'tenant', tenantId }
          : { ownerScope: 'platform_historical' },
      ),
    ]);
    const agent = projectAgent(agentRow);
    const identity = digest({
      policy: tenantId ? HUMAN_POLICY : HISTORICAL_POLICY,
      ...(tenantId ? { tenantId } : {}),
      agent,
      agentVersion: agentRow.updatedAt,
      topicId: input.topicId,
      promptId: prompt.id,
      version: prompt.version,
      prompt: digest(prompt.content),
      handoverAt: resource.handoverAt,
      phone: resource.phone,
      bindings,
    });
    return { agent, identity, bindings, promptContent: prompt.content, phone: resource.phone };
  }

  private async historicalResource(tx: Prisma.TransactionClient, input: Selection) {
    const [resource] = await tx.$queryRaw<
      {
        phone: string | null;
        flow: Parameters<typeof isBotAllowed>[0]['flowState'];
        handoverAt: Date | null;
      }[]
    >`
      SELECT ct.phone, cm.flow_state AS flow, cm.handover_at AS "handoverAt"
      FROM conversations c
      JOIN conversation_meta cm ON cm.conversation_id = c.id AND cm.tenant_id IS NULL
      JOIN citizens ct ON ct.id = c.citizen_id AND ct.citizen_tenant_id IS NULL
      JOIN messages m ON m.conversation_id = c.id AND m.tenant_id IS NULL AND m.direction = 'inbound'
      JOIN communication_lines l ON l.id = c.communication_line_id AND l.communication_line_tenant_id IS NULL
      JOIN ai_agents a ON a.id = COALESCE(l.agent_id, l.ai_agent_id)
      JOIN ai_agent_topics at ON at.agent_id = a.id
      JOIN ai_topics t ON t.id = at.topic_id
      JOIN ai_prompts p ON p.id = ${input.promptId}::uuid
      WHERE c.id = ${input.conversationId}::uuid AND c.conversation_tenant_id IS NULL
        AND c.citizen_id = ${input.citizenId}::uuid AND m.id = ${input.sourceMessageId}::uuid
        AND c.bot_enabled AND c.attendance_mode = 'bot' AND c.status <> 'closed'
        AND cm.handover_at IS NULL
        AND l.id = ${input.communicationLineId}::uuid AND cm.communication_line_id = l.id
        AND l.channel = 'whatsapp' AND l.is_active AND l.ai_enabled
        AND a.id = ${input.agentId}::uuid AND a.is_active AND a.owner_scope = 'platform_historical'
        AND t.id = ${input.topicId}::uuid AND t.is_active AND at.is_active AND p.is_active
        AND (p.id = at.prompt_id OR (p.id = t.system_prompt_id AND NOT EXISTS (
          SELECT 1 FROM ai_prompts preferred WHERE preferred.id = at.prompt_id AND preferred.is_active
        )))
      FOR NO KEY UPDATE OF c, cm, ct
      FOR SHARE OF m, l, a, at, t, p`;
    return resource;
  }

  private async tenantResource(
    tx: Prisma.TransactionClient,
    input: Selection,
    tenantId: string,
  ) {
    const [resource] = await tx.$queryRaw<
      {
        phone: string | null;
        flow: Parameters<typeof isBotAllowed>[0]['flowState'];
        handoverAt: Date | null;
      }[]
    >`
      SELECT ct.phone, cm.flow_state AS flow, cm.handover_at AS "handoverAt"
      FROM conversations c
      JOIN conversation_meta cm ON cm.conversation_id = c.id AND cm.tenant_id = ${tenantId}::uuid
      JOIN citizens ct ON ct.id = c.citizen_id AND ct.citizen_tenant_id = ${tenantId}::uuid
      JOIN messages m ON m.conversation_id = c.id AND m.tenant_id = ${tenantId}::uuid
        AND m.direction = 'inbound'
      JOIN communication_lines l ON l.id = c.communication_line_id
        AND l.communication_line_tenant_id = ${tenantId}::uuid
      JOIN ai_agents a ON a.id = COALESCE(l.agent_id, l.ai_agent_id)
      JOIN ai_agent_topics at ON at.agent_id = a.id
      JOIN ai_topics t ON t.id = at.topic_id
      JOIN ai_prompts p ON p.id = ${input.promptId}::uuid
      WHERE c.id = ${input.conversationId}::uuid
        AND c.conversation_tenant_id = ${tenantId}::uuid
        AND c.citizen_id = ${input.citizenId}::uuid AND m.id = ${input.sourceMessageId}::uuid
        AND c.bot_enabled AND c.attendance_mode = 'bot' AND c.status <> 'closed'
        AND cm.handover_at IS NULL
        AND l.id = ${input.communicationLineId}::uuid AND cm.communication_line_id = l.id
        AND l.channel = 'whatsapp' AND l.is_active AND l.ai_enabled
        AND a.id = ${input.agentId}::uuid AND a.is_active AND a.owner_scope = 'tenant'
        AND a.tenant_id = ${tenantId}::uuid
        AND t.id = ${input.topicId}::uuid AND t.is_active AND at.is_active AND p.is_active
        AND t.owner_scope = 'tenant' AND t.tenant_id = ${tenantId}::uuid
        AND p.owner_scope = 'tenant' AND p.tenant_id = ${tenantId}::uuid
        AND (p.id = at.prompt_id OR (p.id = t.system_prompt_id AND NOT EXISTS (
          SELECT 1 FROM ai_prompts preferred WHERE preferred.id = at.prompt_id AND preferred.is_active
        )))
      FOR NO KEY UPDATE OF c, cm, ct
      FOR SHARE OF m, l, a, at, t, p`;
    return resource;
  }
}

function resourceMatches(input: Record<string, unknown>, field: string, id: string): boolean {
  return (
    input[field] === undefined ||
    (typeof input[field] === 'string' && input[field].toLowerCase() === id)
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function outputRecord(value: unknown): Prisma.InputJsonObject {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) <= 16_384) return JSON.parse(text) as Prisma.InputJsonObject;
  }
  return { error: 'TOOL_RESULT_UNAVAILABLE' };
}
