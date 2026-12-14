import {
  Prisma,
  type WorkflowExecution,
  type WorkflowStepExecution,
  type WorkflowVersion,
  type WorkflowWait,
} from '@prisma/client';
import crypto from 'node:crypto';
import type { PrismaService } from '../prisma.service';
import { AppError } from '../../utils/app-error';
import { TenantWorkScheduler } from '../concurrency/tenant-work-scheduler.service';
import { assertNoReservedKeys, jsonBytes, sha256 } from './workflow-data';
import {
  isRunnableStepType,
  validateAgainstSchema,
  type BranchDecision,
} from './workflow-step.executors';
import { validateWorkflowGraph, type WorkflowGraph } from './workflow-graph.validator';
import { evaluateDag, type DagStep, type DagTransition } from './workflow-dag.runtime';
import {
  WORKFLOW_EXECUTION_STOP_REASONS,
  type AdmissionRequest,
  type ClaimedStep,
} from './workflow-execution.contract';
import {
  WORKFLOW_WAIT_LIMITS,
  findWorkflowEvent,
  isAdmissibleWorkflowEvent,
} from './workflow-event.catalog';
import { WORKFLOW_RUNTIME_LIMITS, type WorkflowRuntimeLimits } from './workflow-data';
import {
  assertWorkflowExecutionScope,
  requireWorkflowExecutionAccess,
  type TenantWorkflowExecutionScope,
} from './workflow-execution.scope';

type Db = PrismaService | Prisma.TransactionClient;

export interface AdmitOutcome {
  execution: WorkflowExecution;
  replay: boolean;
  stepCount: number;
}

export interface ClaimOptions {
  workerId: string;
  leaseSeconds: number;
  runningStepsPerTenant: number;
}

export interface ClaimContext {
  claim: ClaimedStep;
  execution: WorkflowExecution;
  version: WorkflowVersion;
  step: WorkflowStepExecution;
  steps: WorkflowStepExecution[];
  stepOutputs: Record<string, unknown>;
}

export interface ConfirmedOutcome {
  output: unknown;
  decision?: BranchDecision;
  finishResult?: unknown;
}

export type CheckpointResult =
  | { kind: 'confirmed'; executionStatus: string; transitions: DagTransition[] }
  | { kind: 'fenced'; reason: string }
  | { kind: 'revoked' }
  | { kind: 'deadline' };

export type FailureResult =
  | { kind: 'retryable'; attemptNumber: number }
  | { kind: 'failed'; executionStatus: string; transitions: DagTransition[] }
  | { kind: 'fenced'; reason: string };

export interface AuthorityResult {
  ok: boolean;
  reason?: 'tenant_inactive' | 'membership_inactive' | 'permission_revoked' | 'capability_disabled' | 'definition_inactive';
}

export interface WaitConfig {
  eventType: string;
  timeoutSeconds: number;
  expectedSchema?: Record<string, unknown>;
}

export type SuspendWaitResult =
  | { kind: 'suspended'; waitId: string; reused: boolean }
  | { kind: 'fenced'; reason: string }
  | { kind: 'revoked'; reason: string }
  | { kind: 'deadline' }
  | { kind: 'incompatible'; reason: string };

export interface RecordEventInput {
  tenantId: string;
  eventType: string;
  resourceId: string;
  payload: Record<string, unknown>;
  occurredAt?: Date;
  externalEventId?: string;
  correlationId?: string;
}

export type RecordEventResult =
  | { kind: 'recorded' | 'replayed'; eventId: string }
  | { kind: 'not_admissible'; reason: string }
  | { kind: 'invalid'; reason: string }
  | { kind: 'incompatible'; reason: string };

export type ConsumeWaitResult =
  | { kind: 'consumed'; executionStatus: string; waitId: string }
  | { kind: 'no_event' }
  | { kind: 'settled'; status: string }
  | { kind: 'expired' }
  | { kind: 'revoked'; reason: string }
  | { kind: 'fenced'; reason: string }
  | { kind: 'rejected'; reason: string };

export type ResumeWaitResult =
  | { kind: 'resumed'; waitId: string; executionStatus: string; replay: boolean }
  | { kind: 'not_found' }
  | { kind: 'not_active'; status: string }
  | { kind: 'expired' }
  | { kind: 'revoked'; reason: string }
  | { kind: 'conflict'; reason: string }
  | { kind: 'invalid_payload'; issues: string[] }
  | { kind: 'manual_not_allowed' };

function conflict(code: string, message: string): AppError {
  return new AppError(message, 409, code);
}

function notFound(): AppError {
  return new AppError('Workflow execution not found', 404, 'WORKFLOW_EXECUTION_NOT_FOUND');
}

function shaOrNull(value: unknown): string | null {
  return value === undefined ? null : sha256(value);
}

function graphOf(version: WorkflowVersion): WorkflowGraph {
  const validation = validateWorkflowGraph(version.graph);
  if (!validation.ok) {
    throw conflict('WORKFLOW_VERSION_INVALID', 'Published workflow graph is not runnable');
  }
  return validation.graph;
}

function branchTargets(graph: WorkflowGraph): Map<string, { onTrue: string; onFalse: string }> {
  const map = new Map<string, { onTrue: string; onFalse: string }>();
  for (const step of graph.steps) {
    if (step.type === 'condition') {
      map.set(step.id, {
        onTrue: String(step.config.onTrue),
        onFalse: String(step.config.onFalse),
      });
    }
  }
  return map;
}

/**
 * Phase 2.8D.2B-F - tenant-scoped execution repository.
 *
 * Every method asserts a branded scope and merges `tenant_id` last. Execution,
 * step and attempt UUIDs are filters, never authorization. Distributed
 * coordination uses PostgreSQL row locks, `SKIP LOCKED`, `clock_timestamp()`
 * leases and attempt tokens: never an in-memory lock.
 */
export class WorkflowExecutionRepository {
  private readonly scheduler: TenantWorkScheduler;
  private readonly limits: WorkflowRuntimeLimits;

  constructor(
    private readonly prisma: PrismaService,
    limits: Partial<WorkflowRuntimeLimits> = {},
    /**
     * Admit `ai_execution` / `domain_tool`. Defaults to false: without an
     * injected effect runtime those types stay blocked exactly as in 2.8D.2.
     */
    private readonly allowEffectfulSteps = false,
  ) {
    this.scheduler = new TenantWorkScheduler(prisma);
    this.limits = { ...WORKFLOW_RUNTIME_LIMITS, ...limits };
  }

  // ── Admission ─────────────────────────────────────────────────────────────

  async admit(scope: TenantWorkflowExecutionScope, request: AdmissionRequest): Promise<AdmitOutcome> {
    requireWorkflowExecutionAccess(scope, 'start');
    assertWorkflowExecutionScope(scope);
    if (jsonBytes(request.input) > WORKFLOW_RUNTIME_LIMITS.maxInputBytes) {
      throw new AppError('Workflow input exceeds the limit', 413, 'WORKFLOW_INPUT_TOO_LARGE');
    }
    try {
      assertNoReservedKeys(request.input);
    } catch {
      throw new AppError('Workflow input contains a reserved key', 400, 'WORKFLOW_INPUT_INVALID');
    }
    if (!request.idempotencyKey || request.idempotencyKey.length > 128) {
      throw new AppError('Idempotency key is required', 400, 'WORKFLOW_IDEMPOTENCY_KEY_REQUIRED');
    }
    const correlationId = request.correlationId ?? crypto.randomUUID();
    const deadlineSeconds = Math.min(
      Math.max(request.deadlineSeconds ?? WORKFLOW_RUNTIME_LIMITS.defaultExecutionSeconds, 1),
      WORKFLOW_RUNTIME_LIMITS.maxExecutionSeconds,
    );
    const requestHash = sha256({
      definitionId: request.definitionId,
      versionId: request.versionId ?? null,
      input: request.input,
    });

    const existing = await this.findByIdempotency(scope, request.definitionId, request.idempotencyKey);
    if (existing) return this.replay(existing, requestHash);

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const definition = await tx.workflowDefinition.findFirst({
            where: { id: request.definitionId, tenantId: scope.tenantId },
            select: { id: true, status: true, publishedVersionId: true },
          });
          if (!definition) throw notFound();
          if (definition.status !== 'active') {
            throw conflict('WORKFLOW_INACTIVE', 'Workflow definition is inactive');
          }
          const versionId = request.versionId ?? definition.publishedVersionId;
          if (!versionId) {
            throw conflict('WORKFLOW_NOT_PUBLISHED', 'Workflow has no published version');
          }
          const version = await tx.workflowVersion.findFirst({
            where: {
              id: versionId,
              tenantId: scope.tenantId,
              definitionId: definition.id,
              status: 'published',
            },
          });
          if (!version) {
            throw conflict('WORKFLOW_VERSION_NOT_PUBLISHED', 'Workflow version is not published');
          }
          const graph = graphOf(version);
          const blocked = graph.steps.filter(
            (step) =>
              !isRunnableStepType(step.type) ||
              (!this.allowEffectfulSteps &&
                (step.type === 'ai_execution' || step.type === 'domain_tool')),
          );
          if (blocked.length > 0) {
            throw new AppError(
              'Workflow contains step types that are not executable in this checkpoint',
              422,
              'WORKFLOW_STEP_TYPE_BLOCKED',
              { steps: blocked.map((step) => ({ id: step.id, type: step.type })) },
            );
          }
          // A wait is a business dependency on one tenant-owned resource. The
          // event must be in the enabled catalogue and the execution must be
          // bound to a conversation by its source message; a definition cannot
          // choose another tenant's resource.
          const waitSteps = graph.steps.filter((step) => step.type === 'wait_for_event');
          if (waitSteps.length > 0) {
            const inadmissible = waitSteps.filter(
              (step) => !isAdmissibleWorkflowEvent(step.config.eventType),
            );
            if (inadmissible.length > 0) {
              throw new AppError(
                'Workflow waits for an event that is not admissible',
                422,
                'WORKFLOW_WAIT_EVENT_NOT_ADMISSIBLE',
                { steps: inadmissible.map((step) => ({ id: step.id, eventType: step.config.eventType })) },
              );
            }
            if (!sourceMessageIdOfInput(request.input)) {
              throw new AppError(
                'Workflow waits require a source message binding',
                422,
                'WORKFLOW_WAIT_RESOURCE_REQUIRED',
              );
            }
          }
          const issues = validateAgainstSchema(request.input, version.inputSchema);
          if (issues.length > 0) {
            throw new AppError('Workflow input is invalid', 422, 'WORKFLOW_INPUT_INVALID', {
              issues: issues.slice(0, 10),
            });
          }

          const open = await tx.workflowExecution.count({
            where: {
              tenantId: scope.tenantId,
              status: { in: ['pending', 'running'] },
            },
          });
          if (open >= this.limits.maxOpenExecutionsPerTenant) {
            throw new AppError(
              'Too many open workflow executions for this tenant',
              429,
              'WORKFLOW_EXECUTION_BACKPRESSURE',
            );
          }

          const execution = await tx.workflowExecution.create({
            data: {
              tenantId: scope.tenantId,
              definitionId: definition.id,
              workflowVersionId: version.id,
              versionDigest: version.digest,
              principalKind: 'human_initiated',
              initiatedByUserId: scope.actorUserId,
              triggerIdentity: 'manual',
              input: request.input as Prisma.InputJsonValue,
              requestHash,
              idempotencyKey: request.idempotencyKey,
              correlationId,
              deadlineAt: new Date(Date.now() + deadlineSeconds * 1000),
              maxStepAttempts: WORKFLOW_RUNTIME_LIMITS.defaultMaxStepAttempts,
            },
          });

          const stepRows = graph.steps.map((step) => ({
            tenantId: scope.tenantId,
            executionId: execution.id,
            stepId: step.id,
            stepType: step.type,
            status: step.id === graph.start ? ('ready' as const) : ('pending' as const),
            dependsOn: step.dependsOn as unknown as Prisma.InputJsonValue,
            maxAttempts: execution.maxStepAttempts,
          }));
          await tx.workflowStepExecution.createMany({ data: stepRows });

          return { execution, replay: false, stepCount: stepRows.length };
        },
        { timeout: 15_000 },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.findByIdempotency(scope, request.definitionId, request.idempotencyKey);
        if (raced) return this.replay(raced, requestHash);
      }
      throw error;
    }
  }

  private replay(
    existing: { id: string; requestHash: string },
    requestHash: string,
  ): Promise<AdmitOutcome> {
    if (existing.requestHash !== requestHash) {
      throw conflict(
        'WORKFLOW_IDEMPOTENCY_CONFLICT',
        'Idempotency key was already used with a different request',
      );
    }
    return this.prisma.workflowExecution
      .findUniqueOrThrow({ where: { id: existing.id } })
      .then((execution) => ({ execution, replay: true, stepCount: 0 }));
  }

  private findByIdempotency(
    scope: TenantWorkflowExecutionScope,
    definitionId: string,
    idempotencyKey: string,
  ): Promise<{ id: string; requestHash: string } | null> {
    requireWorkflowExecutionAccess(scope, 'start');
    return this.prisma.workflowExecution.findFirst({
      where: {
        tenantId: scope.tenantId,
        initiatedByUserId: scope.actorUserId,
        definitionId,
        idempotencyKey,
      },
      select: { id: true, requestHash: true },
    });
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  findExecution(scope: TenantWorkflowExecutionScope, id: string): Promise<WorkflowExecution | null> {
    requireWorkflowExecutionAccess(scope, 'read');
    return this.prisma.workflowExecution.findFirst({
      where: { id, tenantId: scope.tenantId },
    });
  }

  async listSteps(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
  ): Promise<WorkflowStepExecution[]> {
    requireWorkflowExecutionAccess(scope, 'read');
    const execution = await this.findExecution(scope, executionId);
    if (!execution) throw notFound();
    return this.prisma.workflowStepExecution.findMany({
      where: { executionId, tenantId: scope.tenantId },
      orderBy: [{ createdAt: 'asc' }, { stepId: 'asc' }],
    });
  }

  // ── Cancellation ──────────────────────────────────────────────────────────

  async cancel(
    scope: TenantWorkflowExecutionScope,
    id: string,
    reason: string,
  ): Promise<{ execution: WorkflowExecution; changed: boolean }> {
    requireWorkflowExecutionAccess(scope, 'cancel');
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM workflow_executions
        WHERE id = ${id}::uuid AND tenant_id = ${scope.tenantId}::uuid
        FOR UPDATE`;
      if (!row) throw notFound();
      if (!['pending', 'running'].includes(row.status)) {
        const execution = await tx.workflowExecution.findUniqueOrThrow({ where: { id } });
        return { execution, changed: false };
      }
      const stop = reason.slice(0, 100);
      const execution = await tx.workflowExecution.update({
        where: { id },
        data: {
          status: 'cancelled',
          stopReason: stop,
          finishedAt: new Date(),
        },
      });
      await tx.$executeRaw`
        UPDATE workflow_step_executions
        SET status = 'cancelled', block_reason = ${stop}, finished_at = clock_timestamp(),
            updated_at = clock_timestamp()
        WHERE execution_id = ${id}::uuid
          AND status IN ('pending', 'ready', 'running', 'waiting')`;
      await tx.$executeRaw`
        UPDATE workflow_step_attempts
        SET status = 'abandoned', finished_at = clock_timestamp(),
            error_code = 'EXECUTION_CANCELLED'
        WHERE execution_id = ${id}::uuid AND status = 'running'`;
      // An active wait never accepts an event after cancellation. A consumed
      // wait is evidence and is left untouched.
      await tx.$executeRaw`
        UPDATE workflow_waits
        SET status = 'cancelled', stop_reason = ${stop}, updated_at = clock_timestamp()
        WHERE execution_id = ${id}::uuid AND status = 'waiting'`;
      // A pending child admitted by a cancelled parent is stopped too. A
      // running child is fenced by the live parent check on its next step.
      await tx.$executeRaw`
        UPDATE ai_runs SET status = 'skipped', stop_reason = 'parent_cancelled',
            finished_at = clock_timestamp()
        WHERE status = 'pending' AND id IN (
          SELECT ai_run_id FROM workflow_step_executions
          WHERE execution_id = ${id}::uuid AND ai_run_id IS NOT NULL
        )`;
      return { execution, changed: true };
    }, { timeout: 15_000 });
  }

  // ── Claim ────────────────────────────────────────────────────────────────

  /**
   * Claims exactly one ready step with `FOR UPDATE SKIP LOCKED`. Fairness uses
   * the shared TenantWorkScheduler cursor: the tenant served least recently is
   * considered first, and a deferred tenant is not starved (its work stays).
   */
  async claimNext(options: ClaimOptions): Promise<ClaimedStep | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          {
            id: string;
            execution_id: string;
            tenant_id: string;
            step_id: string;
            step_type: string;
            attempt_count: number;
          }[]
        >`
          WITH candidate AS (
            SELECT s.id AS step_id
            FROM workflow_step_executions s
            JOIN workflow_executions e ON e.id = s.execution_id
            JOIN tenants tn ON tn.id = e.tenant_id AND tn.status = 'active'
            LEFT JOIN tenant_work_scheduler t ON t.tenant_id = e.tenant_id
            WHERE s.status = 'ready'
              AND e.status IN ('pending', 'running')
              AND (e.deadline_at IS NULL OR e.deadline_at > clock_timestamp())
              AND (t.deferred_until IS NULL OR t.deferred_until <= clock_timestamp())
              AND (
                SELECT count(*)
                FROM workflow_step_executions r
                JOIN workflow_executions re ON re.id = r.execution_id
                WHERE re.tenant_id = e.tenant_id AND r.status = 'running'
              ) < ${options.runningStepsPerTenant}
            ORDER BY COALESCE(t.last_served_at, to_timestamp(0)) ASC,
                     e.tenant_id ASC, s.id ASC
            FOR UPDATE OF s SKIP LOCKED
            LIMIT 1
          )
          UPDATE workflow_step_executions s
          SET status = 'running',
              attempt_count = s.attempt_count + 1,
              started_at = COALESCE(s.started_at, clock_timestamp()),
              updated_at = clock_timestamp()
          FROM candidate c
          WHERE s.id = c.step_id
          RETURNING s.id, s.execution_id, s.tenant_id, s.step_id, s.step_type, s.attempt_count`;
        const claimed = rows[0];
        if (!claimed) return null;

        const advanced = await tx.$queryRaw<{ id: string }[]>`
          UPDATE workflow_executions
          SET status = 'running', started_at = COALESCE(started_at, clock_timestamp()),
              updated_at = clock_timestamp()
          WHERE id = ${claimed.execution_id}::uuid AND status IN ('pending', 'running')
          RETURNING id`;
        if (advanced.length === 0) throw new ClaimAborted();

        const [attempt] = await tx.$queryRaw<
          { id: string; attempt_token: string; lease_expires_at: Date; attempt_number: number }[]
        >`
          INSERT INTO workflow_step_attempts
            (id, tenant_id, execution_id, step_execution_id, attempt_number,
             attempt_token, worker_id, status, lease_expires_at, created_at)
          VALUES
            (gen_random_uuid(), ${claimed.tenant_id}::uuid, ${claimed.execution_id}::uuid,
             ${claimed.id}::uuid, ${claimed.attempt_count}, gen_random_uuid(),
             ${options.workerId}, 'running',
             clock_timestamp() + make_interval(secs => ${options.leaseSeconds}),
             clock_timestamp())
          RETURNING id, attempt_token, lease_expires_at, attempt_number`;

        await this.scheduler.markServed([claimed.tenant_id], tx);
        return {
          executionId: claimed.execution_id,
          tenantId: claimed.tenant_id,
          stepExecutionId: claimed.id,
          stepLogicalId: claimed.step_id,
          stepType: claimed.step_type,
          attemptId: attempt!.id,
          attemptNumber: attempt!.attempt_number,
          attemptToken: attempt!.attempt_token,
          leaseExpiresAt: attempt!.lease_expires_at,
        } satisfies ClaimedStep;
      }, { timeout: 15_000 });
    } catch (error) {
      if (error instanceof ClaimAborted) return null;
      throw error;
    }
  }

  async loadClaimContext(claim: ClaimedStep): Promise<ClaimContext | null> {
    const execution = await this.prisma.workflowExecution.findUnique({
      where: { id: claim.executionId },
    });
    if (!execution) return null;
    const [version, step, steps] = await Promise.all([
      this.prisma.workflowVersion.findUnique({ where: { id: execution.workflowVersionId } }),
      this.prisma.workflowStepExecution.findUnique({ where: { id: claim.stepExecutionId } }),
      this.prisma.workflowStepExecution.findMany({
        where: { executionId: execution.id },
        orderBy: { stepId: 'asc' },
      }),
    ]);
    if (!version || !step) return null;
    const stepOutputs: Record<string, unknown> = {};
    for (const row of steps) {
      if (row.status === 'succeeded' && row.output !== null) {
        stepOutputs[row.stepId] = row.output;
      }
    }
    return { claim, execution, version, step, steps, stepOutputs };
  }

  // ── Lease ────────────────────────────────────────────────────────────────

  async renewLease(claim: ClaimedStep, leaseSeconds: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE workflow_step_attempts a
      SET lease_expires_at = clock_timestamp() + make_interval(secs => ${leaseSeconds}),
          heartbeat_at = clock_timestamp()
      FROM workflow_step_executions s
      WHERE a.id = ${claim.attemptId}::uuid
        AND a.attempt_token = ${claim.attemptToken}::uuid
        AND a.status = 'running'
        AND a.lease_expires_at > clock_timestamp()
        AND s.id = a.step_execution_id AND s.status = 'running'
      RETURNING a.id`;
    return rows.length === 1;
  }

  // ── Checkpoint ───────────────────────────────────────────────────────────

  async confirmSuccess(
    claim: ClaimedStep,
    outcome: ConfirmedOutcome,
    gateEnabled: boolean,
  ): Promise<CheckpointResult> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockClaim(tx, claim);
      if (!locked) return { kind: 'fenced', reason: 'attempt_not_found' };
      if (!['pending', 'running'].includes(locked.executionStatus)) {
        await this.abandonAttempt(tx, claim, 'EXECUTION_TERMINAL');
        return { kind: 'fenced', reason: 'execution_terminal' };
      }
      if (locked.attemptStatus !== 'running') return { kind: 'fenced', reason: 'attempt_settled' };
      if (!locked.leaseValid) return { kind: 'fenced', reason: 'lease_expired' };

      const authority = await this.checkAuthority(tx, {
        executionId: locked.executionId,
        tenantId: locked.tenantId,
      });
      if (!authority.ok) {
        await this.revokeLocked(tx, claim, authority.reason ?? 'authority_revoked');
        return { kind: 'revoked' };
      }
      if (!gateEnabled) {
        await this.revokeLocked(tx, claim, 'global_gate_disabled');
        return { kind: 'revoked' };
      }
      if (locked.deadlineExpired) {
        await this.failDeadlineLocked(tx, claim);
        return { kind: 'deadline' };
      }

      await tx.$executeRaw`
        UPDATE workflow_step_attempts
        SET status = 'succeeded', finished_at = clock_timestamp()
        WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;

      const outputHash = shaOrNull(outcome.output);
      await tx.workflowStepExecution.update({
        where: { id: claim.stepExecutionId },
        data: {
          status: 'succeeded',
          output: outcome.output as Prisma.InputJsonValue,
          outputHash,
          ...(outcome.decision
            ? { decision: outcome.decision as unknown as Prisma.InputJsonValue }
            : {}),
          finishedAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const reconciled = await this.reconcile(tx, locked.executionId, locked.workflowVersionId, {
        finishResult: outcome.finishResult,
      });
      return {
        kind: 'confirmed',
        executionStatus: reconciled.executionStatus,
        transitions: reconciled.transitions,
      };
    }, { timeout: 15_000 });
  }

  async confirmFailure(
    claim: ClaimedStep,
    failure: { code: string; message: string },
  ): Promise<FailureResult> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockClaim(tx, claim);
      if (!locked) return { kind: 'fenced', reason: 'attempt_not_found' };
      if (!['pending', 'running'].includes(locked.executionStatus)) {
        await this.abandonAttempt(tx, claim, 'EXECUTION_TERMINAL');
        return { kind: 'fenced', reason: 'execution_terminal' };
      }
      if (locked.attemptStatus !== 'running') return { kind: 'fenced', reason: 'attempt_settled' };
      if (!locked.leaseValid) return { kind: 'fenced', reason: 'lease_expired' };

      await tx.$executeRaw`
        UPDATE workflow_step_attempts
        SET status = 'failed', finished_at = clock_timestamp(),
            error_code = ${failure.code.slice(0, 64)},
            error_message = ${failure.message.slice(0, 2000)}
        WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;

      const step = await tx.workflowStepExecution.findUniqueOrThrow({
        where: { id: claim.stepExecutionId },
      });
      const failureCount = step.failureCount + 1;
      if (failureCount < step.maxAttempts) {
        await tx.workflowStepExecution.update({
          where: { id: step.id },
          data: { status: 'ready', failureCount, blockReason: failure.code.slice(0, 200) },
        });
        return { kind: 'retryable', attemptNumber: locked.attemptNumber };
      }

      await tx.workflowStepExecution.update({
        where: { id: step.id },
        data: {
          status: 'failed',
          failureCount,
          blockReason: failure.code.slice(0, 200),
          finishedAt: new Date(),
        },
      });
      const reconciled = await this.reconcile(tx, locked.executionId, locked.workflowVersionId, {
        forceFailed: true,
        stopReason: WORKFLOW_EXECUTION_STOP_REASONS.attemptBudgetExhausted,
      });
      return {
        kind: 'failed',
        executionStatus: reconciled.executionStatus,
        transitions: reconciled.transitions,
      };
    }, { timeout: 15_000 });
  }

  /** Fails aggregates whose deadline passed even if no step is running. */
  async expireDeadlines(limit = 20): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM workflow_executions
        WHERE status IN ('pending', 'running')
          AND deadline_at IS NOT NULL AND deadline_at <= clock_timestamp()
        ORDER BY deadline_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${limit}`;
      for (const row of rows) {
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'failed', finished_at = clock_timestamp(),
              error_code = 'DEADLINE_EXCEEDED'
          WHERE execution_id = ${row.id}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'blocked', block_reason = 'deadline_exceeded',
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE execution_id = ${row.id}::uuid
            AND status IN ('pending', 'ready', 'running', 'waiting')`;
        await tx.$executeRaw`
          UPDATE ai_runs SET status = (CASE WHEN status = 'pending' THEN 'skipped' ELSE 'failed' END)::ai_run_status,
              stop_reason = 'parent_deadline_exceeded', finished_at = clock_timestamp()
          WHERE status IN ('pending', 'running') AND id IN (
            SELECT ai_run_id FROM workflow_step_executions
            WHERE execution_id = ${row.id}::uuid AND ai_run_id IS NOT NULL
          )`;
        await tx.$executeRaw`
          UPDATE workflow_waits
          SET status = 'expired', stop_reason = 'deadline_exceeded', updated_at = clock_timestamp()
          WHERE execution_id = ${row.id}::uuid AND status = 'waiting'`;
        await tx.$executeRaw`
          UPDATE workflow_executions
          SET status = 'failed', stop_reason = 'deadline_exceeded',
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = ${row.id}::uuid AND status IN ('pending', 'running')`;
      }
      return rows.length;
    }, { timeout: 15_000 });
  }

  // ── Recovery ────────────────────────────────────────────────────────────

  /**
   * Read-only revalidation before a step runs. It never mutates: it answers
   * whether the claimed work may still execute under live authority.
   */
  async preflight(
    claim: ClaimedStep,
    gateEnabled: boolean,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const execution = await this.prisma.workflowExecution.findUnique({
      where: { id: claim.executionId },
      select: { tenantId: true, status: true, deadlineAt: true },
    });
    if (!execution) return { ok: false, reason: 'execution_not_found' };
    if (!['pending', 'running'].includes(execution.status)) {
      return { ok: false, reason: 'execution_terminal' };
    }
    if (execution.deadlineAt !== null && execution.deadlineAt.getTime() <= Date.now()) {
      return { ok: false, reason: 'deadline_exceeded' };
    }
    if (!gateEnabled) return { ok: false, reason: 'global_gate_disabled' };
    const authority = await this.checkAuthority(this.prisma, {
      executionId: claim.executionId,
      tenantId: execution.tenantId,
    });
    return authority.ok ? { ok: true } : { ok: false, reason: authority.reason ?? 'authority_revoked' };
  }

  /** Revokes a claimed step when preflight finds missing authority. */
  async revokeClaim(claim: ClaimedStep, reason: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockClaim(tx, claim);
      if (!locked || locked.attemptStatus !== 'running') return false;
      await this.revokeLocked(tx, claim, reason);
      return true;
    }, { timeout: 15_000 });
  }

  /** Fails a claimed step whose execution deadline already expired. */
  async failClaimDeadline(claim: ClaimedStep): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockClaim(tx, claim);
      if (!locked || locked.attemptStatus !== 'running') return false;
      await this.failDeadlineLocked(tx, claim);
      return true;
    }, { timeout: 15_000 });
  }

  /** Releases a claim whose aggregate is already terminal (no state change). */
  async abandonClaim(claim: ClaimedStep, reason: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE workflow_step_attempts
      SET status = 'abandoned', finished_at = clock_timestamp(), error_code = ${reason.slice(0, 64)}
      WHERE id = ${claim.attemptId}::uuid AND attempt_token = ${claim.attemptToken}::uuid
        AND status = 'running'
      RETURNING id`;
    return rows.length === 1;
  }

  /**
   * Expires abandoned leases in a bounded batch. A deterministic step is
   * recoverable under its logical identity: the attempt is preserved as
   * evidence, the attempt counter is never reset, and a confirmed checkpoint is
   * never repeated.
   */
  async recoverExpired(limit = 20): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const expired = await tx.$queryRaw<
        {
          id: string;
          execution_id: string;
          step_execution_id: string;
          attempt_number: number;
        }[]
      >`
        SELECT a.id, a.execution_id, a.step_execution_id, a.attempt_number
        FROM workflow_step_attempts a
        WHERE a.status = 'running' AND a.lease_expires_at <= clock_timestamp()
        ORDER BY a.lease_expires_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${limit}`;
      let recovered = 0;
      for (const attempt of expired) {
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'expired', finished_at = clock_timestamp(),
              error_code = 'LEASE_EXPIRED'
          WHERE id = ${attempt.id}::uuid AND status = 'running'`;
        const [step] = await tx.$queryRaw<
          { id: string; status: string; attempt_count: number; max_attempts: number; execution_id: string }[]
        >`
          SELECT id, status::text AS status, attempt_count, max_attempts, execution_id
          FROM workflow_step_executions
          WHERE id = ${attempt.step_execution_id}::uuid
          FOR UPDATE`;
        if (!step) continue;
        const [execution] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status::text AS status FROM workflow_executions
          WHERE id = ${step.execution_id}::uuid FOR UPDATE`;
        if (!execution) continue;
        if (!['pending', 'running'].includes(execution.status)) {
          if (['pending', 'ready', 'running'].includes(step.status)) {
            await tx.$executeRaw`
              UPDATE workflow_step_executions
              SET status = 'cancelled', finished_at = clock_timestamp(),
                  updated_at = clock_timestamp()
              WHERE id = ${step.id}::uuid`;
          }
          continue;
        }
        if (step.status !== 'running') continue;
        if (step.attempt_count >= step.max_attempts) {
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'failed', block_reason = 'attempt_budget_exhausted',
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${step.id}::uuid`;
          const executionRow = await tx.workflowExecution.findUniqueOrThrow({
            where: { id: step.execution_id },
          });
          await this.reconcile(tx, executionRow.id, executionRow.workflowVersionId, {
            forceFailed: true,
            stopReason: WORKFLOW_EXECUTION_STOP_REASONS.attemptBudgetExhausted,
          });
        } else {
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'ready', updated_at = clock_timestamp()
            WHERE id = ${step.id}::uuid`;
        }
        recovered += 1;
      }
      return recovered;
    }, { timeout: 15_000 });
  }

  // ── Effectful steps (Phase 2.8D.3) ───────────────────────────────────────

  /**
   * Releases a claim while a durably admitted child (AiRun) or effect runs.
   * The step holds no running attempt afterwards, so it consumes no
   * concurrency slot; completion re-arms it from persisted evidence.
   */
  async deferClaim(claim: ClaimedStep, reason: string): Promise<'deferred' | 'fenced'> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockClaim(tx, claim);
        if (!locked || locked.attemptStatus !== 'running' || !locked.leaseValid) {
          return 'fenced';
        }
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'abandoned', finished_at = clock_timestamp(),
              error_code = ${reason.slice(0, 64)}
          WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'waiting', updated_at = clock_timestamp()
          WHERE id = ${claim.stepExecutionId}::uuid AND status = 'running'`;
        return 'deferred';
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Settles a step whose effect may have happened but cannot be verified. It
   * is terminal: no automatic retry, no dependent step, no success claim.
   */
  async confirmUncertain(claim: ClaimedStep, code: string): Promise<'uncertain' | 'fenced'> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockClaim(tx, claim);
        if (!locked || locked.attemptStatus !== 'running' || !locked.leaseValid) {
          return 'fenced';
        }
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'uncertain', finished_at = clock_timestamp(),
              error_code = ${code.slice(0, 64)}
          WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'uncertain', block_reason = ${code.slice(0, 200)},
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = ${claim.stepExecutionId}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_executions
          SET status = 'blocked', stop_reason = 'effect_uncertain',
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = ${claim.executionId}::uuid AND status IN ('pending', 'running')`;
        await tx.$executeRaw`
          UPDATE workflow_waits
          SET status = 'cancelled', stop_reason = 'effect_uncertain', updated_at = clock_timestamp()
          WHERE execution_id = ${claim.executionId}::uuid AND status = 'waiting'`;
        return 'uncertain';
      },
      { timeout: 15_000 },
    );
  }

  /** Fails a step without consuming the retry budget (incompatible replay). */
  async confirmPermanentFailure(
    claim: ClaimedStep,
    failure: { code: string; message: string },
  ): Promise<FailureResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockClaim(tx, claim);
        if (!locked) return { kind: 'fenced', reason: 'attempt_not_found' } as const;
        if (!['pending', 'running'].includes(locked.executionStatus)) {
          await this.abandonAttempt(tx, claim, 'EXECUTION_TERMINAL');
          return { kind: 'fenced', reason: 'execution_terminal' } as const;
        }
        if (locked.attemptStatus !== 'running') {
          return { kind: 'fenced', reason: 'attempt_settled' } as const;
        }
        if (!locked.leaseValid) return { kind: 'fenced', reason: 'lease_expired' } as const;
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'failed', finished_at = clock_timestamp(),
              error_code = ${failure.code.slice(0, 64)},
              error_message = ${failure.message.slice(0, 2000)}
          WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'failed', block_reason = ${failure.code.slice(0, 200)},
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = ${claim.stepExecutionId}::uuid`;
        const reconciled = await this.reconcile(tx, locked.executionId, locked.workflowVersionId, {
          forceFailed: true,
          stopReason: WORKFLOW_EXECUTION_STOP_REASONS.stepFailed,
        });
        return {
          kind: 'failed',
          executionStatus: reconciled.executionStatus,
          transitions: reconciled.transitions,
        } as const;
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Settles a waiting step from the terminal state of its child AiRun. Called
   * in the child's finalization transaction (or by the recovery sweep). It
   * never copies a model answer into a new run and never restarts a child.
   */
  async settleAiChild(tx: Prisma.TransactionClient, aiRunId: string): Promise<void> {
    const [link] = await tx.$queryRaw<
      {
        step_id: string;
        execution_id: string;
        step_status: string;
        run_status: string;
        stop_reason: string | null;
      }[]
    >`
      SELECT s.id AS step_id, e.id AS execution_id, s.status::text AS step_status,
             r.status::text AS run_status, r.stop_reason
      FROM workflow_step_executions s
      JOIN ai_runs r ON r.id = s.ai_run_id
      JOIN workflow_executions e ON e.id = s.execution_id
      WHERE s.ai_run_id = ${aiRunId}::uuid`;
    if (!link) return;

    // Lock order execution -> step -> run matches cancellation, so a child
    // completion and a parent cancellation cannot deadlock each other.
    const [execution] = await tx.$queryRaw<
      { status: string; workflow_version_id: string }[]
    >`
      SELECT status::text AS status, workflow_version_id
      FROM workflow_executions WHERE id = ${link.execution_id}::uuid FOR UPDATE`;
    if (!execution) return;
    const [step] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM workflow_step_executions
      WHERE id = ${link.step_id}::uuid FOR UPDATE`;
    const [run] = await tx.$queryRaw<
      { status: string; stop_reason: string | null }[]
    >`
      SELECT status::text AS status, stop_reason FROM ai_runs
      WHERE id = ${aiRunId}::uuid FOR UPDATE`;
    if (!step || !run || step.status !== 'waiting') return;

    const parentAlive = ['pending', 'running'].includes(execution.status);
    if (!parentAlive) {
      if (run.status === 'pending') {
        await tx.$executeRaw`
          UPDATE ai_runs SET status = 'skipped', stop_reason = 'parent_cancelled',
              finished_at = clock_timestamp()
          WHERE id = ${aiRunId}::uuid AND status = 'pending'`;
      }
      return;
    }

    if (run.status === 'pending' || run.status === 'running') return;

    if (run.status === 'completed') {
      await tx.$executeRaw`
        UPDATE workflow_step_executions
        SET status = 'ready', block_reason = NULL, updated_at = clock_timestamp()
        WHERE id = ${link.step_id}::uuid AND status = 'waiting'`;
      await this.reconcile(tx, link.execution_id, execution.workflow_version_id, {});
      return;
    }

    if (run.stop_reason === 'attempt_uncertain' || run.stop_reason === 'deadline_exceeded') {
      await tx.$executeRaw`
        UPDATE workflow_step_executions
        SET status = 'uncertain', block_reason = ${run.stop_reason?.slice(0, 200)},
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${link.step_id}::uuid AND status = 'waiting'`;
      await tx.$executeRaw`
        UPDATE workflow_executions
        SET status = 'blocked', stop_reason = 'effect_uncertain',
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${link.execution_id}::uuid AND status IN ('pending', 'running')`;
      return;
    }

    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'failed', block_reason = ${(run.stop_reason ?? 'ai_child_failed').slice(0, 200)},
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${link.step_id}::uuid AND status = 'waiting'`;
    await this.reconcile(tx, link.execution_id, execution.workflow_version_id, {
      forceFailed: true,
      stopReason: WORKFLOW_EXECUTION_STOP_REASONS.stepFailed,
    });
  }

  /**
   * Repairs a parent interrupted after its child became terminal. The atomic
   * path settles both together; this sweep covers a process that died before
   * it could, and never repeats the child.
   */
  async recoverWaitingChildren(limit = 20): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ ai_run_id: string }[]>`
          SELECT s.ai_run_id
          FROM workflow_step_executions s
          JOIN ai_runs r ON r.id = s.ai_run_id
          JOIN workflow_executions e ON e.id = s.execution_id
          WHERE s.status = 'waiting' AND s.ai_run_id IS NOT NULL
            AND (
              r.status::text IN ('completed', 'failed', 'skipped')
              OR (e.status::text NOT IN ('pending', 'running'))
              OR (e.deadline_at IS NOT NULL AND e.deadline_at <= clock_timestamp())
            )
          ORDER BY s.updated_at ASC
          LIMIT ${limit}`;
        for (const row of rows) await this.settleAiChild(tx, row.ai_run_id);
        return rows.length;
      },
      { timeout: 15_000 },
    );
  }

  // ── Durable waits (Phase 2.8D.4) ─────────────────────────────────────────

  /**
   * Suspends a claimed `wait_for_event` step on a durable wait.
   *
   * The wait row, the step `waiting` state and the release of the attempt
   * commit together. No lease is kept while the wait is open: the step holds
   * no concurrency slot and the wait does not consume the retry budget. A
   * retry of the same logical step reuses the active wait instead of creating a
   * second one.
   */
  async suspendOnWait(claim: ClaimedStep, config: WaitConfig): Promise<SuspendWaitResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockClaim(tx, claim);
        if (!locked) return { kind: 'fenced', reason: 'attempt_not_found' } as const;
        if (!['pending', 'running'].includes(locked.executionStatus)) {
          await this.abandonAttempt(tx, claim, 'EXECUTION_TERMINAL');
          return { kind: 'fenced', reason: 'execution_terminal' } as const;
        }
        if (locked.attemptStatus !== 'running') return { kind: 'fenced', reason: 'attempt_settled' } as const;
        if (!locked.leaseValid) return { kind: 'fenced', reason: 'lease_expired' } as const;

        const authority = await this.checkAuthority(tx, {
          executionId: locked.executionId,
          tenantId: locked.tenantId,
        });
        if (!authority.ok) {
          await this.revokeLocked(tx, claim, authority.reason ?? 'authority_revoked');
          return { kind: 'revoked', reason: authority.reason ?? 'authority_revoked' } as const;
        }
        if (locked.deadlineExpired) {
          await this.failDeadlineLocked(tx, claim);
          return { kind: 'deadline' } as const;
        }

        const entry = findWorkflowEvent(config.eventType);
        if (!entry || entry.status !== 'enabled') {
          return { kind: 'incompatible', reason: 'event_not_admissible' } as const;
        }
        const resourceId = await this.executionConversation(tx, locked.executionId, locked.tenantId);
        if (!resourceId) return { kind: 'incompatible', reason: 'resource_unbound' } as const;

        const [step] = await tx.$queryRaw<
          { step_type: string; started_at: Date | null; status: string }[]
        >`
          SELECT step_type, started_at, status::text AS status
          FROM workflow_step_executions
          WHERE id = ${claim.stepExecutionId}::uuid
          FOR UPDATE`;
        if (!step || step.step_type !== 'wait_for_event' || step.status !== 'running') {
          return { kind: 'incompatible', reason: 'step_not_waitable' } as const;
        }

        const [clock] = await tx.$queryRaw<{ now: Date; expires_at: Date }[]>`
          SELECT clock_timestamp() AS now,
                 LEAST(
                   clock_timestamp() + make_interval(secs => ${config.timeoutSeconds}),
                   COALESCE(deadline_at, 'infinity'::timestamptz)
                 ) AS expires_at
          FROM workflow_executions WHERE id = ${locked.executionId}::uuid`;
        if (!clock) return { kind: 'fenced', reason: 'execution_missing' } as const;
        const notBefore = step.started_at ?? clock.now;
        const expected = config.expectedSchema ?? entry.payloadSchema;
        const correlationKey = sha256({
          tenantId: locked.tenantId,
          executionId: locked.executionId,
          stepId: claim.stepLogicalId,
          eventType: config.eventType,
          resourceKind: entry.resourceKind,
          resourceId,
        });

        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO workflow_waits
            (id, tenant_id, execution_id, step_execution_id, step_id, event_type,
             resource_kind, resource_id, correlation_key, expected_schema,
             not_before_at, status, created_at, expires_at, updated_at)
          VALUES
            (gen_random_uuid(), ${locked.tenantId}::uuid, ${locked.executionId}::uuid,
             ${claim.stepExecutionId}::uuid, ${claim.stepLogicalId}, ${config.eventType},
             ${entry.resourceKind}, ${resourceId}::uuid, ${correlationKey},
             ${JSON.stringify(expected)}::jsonb, ${notBefore}, 'waiting',
             clock_timestamp(), ${clock.expires_at}, clock_timestamp())
          ON CONFLICT ("step_execution_id") WHERE "status" = 'waiting' DO NOTHING
          RETURNING id`;
        let waitId = inserted[0]?.id;
        let reused = false;
        if (!waitId) {
          const existing = await tx.workflowWait.findFirst({
            where: { stepExecutionId: claim.stepExecutionId, status: 'waiting' },
            select: { id: true, eventType: true, resourceId: true },
          });
          if (!existing) return { kind: 'incompatible', reason: 'wait_identity_conflict' } as const;
          if (existing.eventType !== config.eventType || existing.resourceId !== resourceId) {
            return { kind: 'incompatible', reason: 'wait_identity_conflict' } as const;
          }
          waitId = existing.id;
          reused = true;
        }

        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'waiting', updated_at = clock_timestamp()
          WHERE id = ${claim.stepExecutionId}::uuid AND status = 'running'`;
        await tx.$executeRaw`
          UPDATE workflow_step_attempts
          SET status = 'abandoned', finished_at = clock_timestamp(),
              error_code = 'SUSPENDED_ON_WAIT'
          WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
        return { kind: 'suspended', waitId, reused } as const;
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Records one durable event. It is transport evidence, not a grant: no
   * execution is created and no permission is derived from it. The producer is
   * the catalog entry, never a caller-supplied string.
   */
  async recordEvent(input: RecordEventInput): Promise<RecordEventResult> {
    const entry = findWorkflowEvent(input.eventType);
    if (!entry || entry.status !== 'enabled') {
      return { kind: 'not_admissible', reason: 'event_not_admissible' };
    }
    const issues = validateAgainstSchema(input.payload, entry.payloadSchema);
    if (issues.length > 0) return { kind: 'invalid', reason: issues.slice(0, 5).join('; ') };
    if (jsonBytes(input.payload) > WORKFLOW_WAIT_LIMITS.maxPayloadBytes) {
      return { kind: 'invalid', reason: 'payload_too_large' };
    }
    const payloadHash = sha256(input.payload);
    return this.prisma.$transaction(
      async (tx) => {
        const owned = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM conversations
          WHERE id = ${input.resourceId}::uuid AND conversation_tenant_id = ${input.tenantId}::uuid`;
        if (owned.length === 0) return { kind: 'invalid', reason: 'resource_not_owned' } as const;

        if (input.externalEventId) {
          const existing = await tx.workflowEventInbox.findFirst({
            where: {
              tenantId: input.tenantId,
              producer: entry.producer,
              externalEventId: input.externalEventId,
            },
            select: { id: true, payloadHash: true },
          });
          if (existing) {
            return existing.payloadHash === payloadHash
              ? { kind: 'replayed', eventId: existing.id }
              : { kind: 'incompatible', reason: 'external_event_id_reused_with_other_payload' };
          }
        }

        const [inserted] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO workflow_event_inbox
            (id, tenant_id, event_type, resource_kind, resource_id, producer,
             occurred_at, recorded_at, external_event_id, correlation_id, payload,
             payload_hash, status)
          VALUES
            (gen_random_uuid(), ${input.tenantId}::uuid, ${input.eventType},
             ${entry.resourceKind}, ${input.resourceId}::uuid, ${entry.producer},
             COALESCE(${input.occurredAt ?? null}::timestamptz, clock_timestamp()),
             clock_timestamp(), ${input.externalEventId ?? null},
             ${input.correlationId ?? null}::uuid, ${JSON.stringify(input.payload)}::jsonb,
             ${payloadHash}, 'pending')
          RETURNING id`;
        return { kind: 'recorded', eventId: inserted!.id } as const;
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Matches pending events to waiting waits. An event is consumed by at most
   * one wait (no implicit fanout); the oldest eligible wait wins. Events that
   * occurred before the wait's first claim are historical and never match.
   */
  async matchPendingEvents(limit = WORKFLOW_WAIT_LIMITS.matchBatchSize, gateEnabled = true): Promise<number> {
    const candidates = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT w.id
      FROM workflow_waits w
      WHERE w.status = 'waiting'
        AND w.expires_at > clock_timestamp()
        AND EXISTS (
          SELECT 1 FROM workflow_event_inbox ev
          WHERE ev.tenant_id = w.tenant_id
            AND ev.event_type = w.event_type
            AND ev.resource_kind = w.resource_kind
            AND ev.resource_id = w.resource_id
            AND ev.status = 'pending'
            AND ev.occurred_at >= w.not_before_at
            AND ev.occurred_at <= w.expires_at
        )
      ORDER BY w.created_at ASC, w.id ASC
      LIMIT ${limit}`;
    let consumed = 0;
    for (const candidate of candidates) {
      const outcome = await this.consumeWait(candidate.id, { gateEnabled });
      if (outcome.kind === 'consumed') consumed += 1;
    }
    return consumed;
  }

  /**
   * Consumes the oldest matching event into one wait and confirms the step
   * checkpoint atomically. A consumed wait is terminal: a duplicate event finds
   * no active wait and never creates another checkpoint or successor.
   */
  async consumeWait(
    waitId: string,
    options: { gateEnabled?: boolean; eventId?: string; resumedByUserId?: string; tenantId?: string } = {},
  ): Promise<ConsumeWaitResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockExecutionAndWait(tx, waitId, options.tenantId);
        if (!locked) return { kind: 'fenced', reason: 'wait_not_found' } as const;
        const { wait, execution } = locked;
        if (wait.status !== 'waiting') return { kind: 'settled', status: wait.status } as const;

        const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        if (wait.expires_at <= clock!.now) {
          await this.expireWaitLocked(
            tx,
            wait,
            execution,
            execution.deadline_expired ? 'deadline_exceeded' : 'wait_expired',
          );
          return { kind: 'expired' } as const;
        }

        if (!['pending', 'running'].includes(execution.status)) {
          await this.closeWait(tx, wait.id, 'cancelled', 'execution_terminal');
          return { kind: 'settled', status: 'cancelled' } as const;
        }

        const [step] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status::text AS status FROM workflow_step_executions
          WHERE id = ${wait.step_execution_id}::uuid FOR UPDATE`;
        if (!step || step.status !== 'waiting') {
          await this.closeWait(tx, wait.id, 'cancelled', 'step_not_waiting');
          return { kind: 'settled', status: 'cancelled' } as const;
        }

        const authority = await this.checkAuthority(tx, {
          executionId: wait.execution_id,
          tenantId: wait.tenant_id,
        });
        if (!authority.ok) {
          await this.closeWait(tx, wait.id, 'revoked', authority.reason ?? 'authority_revoked');
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'cancelled', block_reason = ${(authority.reason ?? 'authority_revoked').slice(0, 200)},
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
          await tx.$executeRaw`
            UPDATE workflow_executions
            SET status = 'revoked', stop_reason = ${(authority.reason ?? 'authority_revoked').slice(0, 100)},
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.execution_id}::uuid AND status IN ('pending', 'running')`;
          return { kind: 'revoked', reason: authority.reason ?? 'authority_revoked' } as const;
        }
        if (execution.deadline_expired) {
          await this.expireWaitLocked(tx, wait, execution, 'deadline_exceeded');
          return { kind: 'expired' } as const;
        }
        if (!(options.gateEnabled ?? true)) {
          await this.closeWait(tx, wait.id, 'revoked', 'global_gate_disabled');
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'cancelled', block_reason = 'global_gate_disabled',
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
          await tx.$executeRaw`
            UPDATE workflow_executions
            SET status = 'revoked', stop_reason = 'global_gate_disabled',
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.execution_id}::uuid AND status IN ('pending', 'running')`;
          return { kind: 'revoked', reason: 'global_gate_disabled' } as const;
        }

        const [event] = await tx.$queryRaw<EventRow[]>`
          SELECT id, payload, payload_hash
          FROM workflow_event_inbox
          WHERE tenant_id = ${wait.tenant_id}::uuid
            AND event_type = ${wait.event_type}
            AND resource_kind = ${wait.resource_kind}
            AND resource_id = ${wait.resource_id}::uuid
            AND status = 'pending'
            AND occurred_at >= ${wait.not_before_at}
            AND occurred_at <= ${wait.expires_at}
            ${options.eventId ? Prisma.sql`AND id = ${options.eventId}::uuid` : Prisma.empty}
          ORDER BY occurred_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`;
        if (!event) return { kind: 'no_event' } as const;

        const issues = validateAgainstSchema(event.payload, wait.expected_schema);
        if (issues.length > 0) {
          const reason = issues.slice(0, 5).join('; ').slice(0, 100);
          await tx.$executeRaw`
            UPDATE workflow_event_inbox
            SET status = 'rejected', rejected_at = clock_timestamp(), rejection_reason = ${reason}
            WHERE id = ${event.id}::uuid AND status = 'pending'`;
          return { kind: 'rejected', reason } as const;
        }

        const consumed = await this.consumeLocked(tx, wait, event, options.resumedByUserId);
        if (!consumed) return { kind: 'fenced', reason: 'event_consumed_concurrently' } as const;
        return consumed;
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Authenticated manual delivery of an event to one wait. The resuming actor
   * is evidence only: the original principal authority is revalidated and the
   * event never transfers it.
   */
  async resumeWait(input: {
    tenantId: string;
    executionId: string;
    waitId: string;
    actorUserId: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    gateEnabled: boolean;
  }): Promise<ResumeWaitResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockExecutionAndWait(tx, input.waitId, input.tenantId, input.executionId);
        if (!locked) return { kind: 'not_found' } as const;
        const { wait } = locked;
        const entry = findWorkflowEvent(wait.event_type);
        if (!entry || !entry.manualResume) return { kind: 'manual_not_allowed' } as const;

        const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        if (wait.status === 'consumed') {
          const replay = await this.waitReplay(tx, wait, input.idempotencyKey, input.payload);
          return replay ?? { kind: 'conflict', reason: 'wait_already_consumed' };
        }
        if (wait.status !== 'waiting') return { kind: 'not_active', status: wait.status } as const;
        if (wait.expires_at <= clock!.now) {
          await this.expireWaitLocked(
            tx,
            wait,
            locked.execution,
            locked.execution.deadline_expired ? 'deadline_exceeded' : 'wait_expired',
          );
          return { kind: 'expired' } as const;
        }

        const issues = validateAgainstSchema(input.payload, wait.expected_schema);
        if (issues.length > 0) return { kind: 'invalid_payload', issues: issues.slice(0, 10) } as const;

        const { execution } = locked;
        if (!['pending', 'running'].includes(execution.status)) {
          return { kind: 'not_active', status: execution.status } as const;
        }
        const authority = await this.checkAuthority(tx, {
          executionId: wait.execution_id,
          tenantId: wait.tenant_id,
        });
        if (!authority.ok) {
          await this.closeWait(tx, wait.id, 'revoked', authority.reason ?? 'authority_revoked');
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'cancelled', block_reason = ${(authority.reason ?? 'authority_revoked').slice(0, 200)},
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
          await tx.$executeRaw`
            UPDATE workflow_executions
            SET status = 'revoked', stop_reason = ${(authority.reason ?? 'authority_revoked').slice(0, 100)},
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.execution_id}::uuid AND status IN ('pending', 'running')`;
          return { kind: 'revoked', reason: authority.reason ?? 'authority_revoked' } as const;
        }
        if (execution.deadline_expired) {
          await this.expireWaitLocked(tx, wait, execution, 'deadline_exceeded');
          return { kind: 'expired' } as const;
        }
        if (!input.gateEnabled) {
          await this.closeWait(tx, wait.id, 'revoked', 'global_gate_disabled');
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'cancelled', block_reason = 'global_gate_disabled',
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
          await tx.$executeRaw`
            UPDATE workflow_executions
            SET status = 'revoked', stop_reason = 'global_gate_disabled',
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.execution_id}::uuid AND status IN ('pending', 'running')`;
          return { kind: 'revoked', reason: 'global_gate_disabled' } as const;
        }

        const payloadHash = sha256(input.payload);
        let event = await tx.workflowEventInbox.findFirst({
          where: {
            tenantId: input.tenantId,
            producer: entry.producer,
            externalEventId: input.idempotencyKey,
          },
          select: { id: true, payloadHash: true, status: true, consumedByWaitId: true },
        });
        if (event) {
          if (event.payloadHash !== payloadHash) {
            return { kind: 'conflict', reason: 'idempotency_key_reused_with_other_payload' } as const;
          }
          if (event.status === 'consumed' && event.consumedByWaitId !== wait.id) {
            return { kind: 'conflict', reason: 'event_already_consumed' } as const;
          }
        } else {
          event = await tx.workflowEventInbox.create({
            data: {
              tenantId: input.tenantId,
              eventType: wait.event_type,
              resourceKind: wait.resource_kind,
              resourceId: wait.resource_id,
              producer: entry.producer,
              occurredAt: clock!.now,
              externalEventId: input.idempotencyKey,
              payload: input.payload as Prisma.InputJsonValue,
              payloadHash,
            },
            select: { id: true, payloadHash: true, status: true, consumedByWaitId: true },
          });
        }

        if (event.status === 'consumed' && event.consumedByWaitId === wait.id) {
          return {
            kind: 'resumed',
            waitId: wait.id,
            executionStatus: 'running',
            replay: true,
          } as const;
        }
        if (event.status !== 'pending') {
          return { kind: 'conflict', reason: 'event_not_pending' } as const;
        }

        const consumed = await this.consumeLocked(
          tx,
          wait,
          { id: event.id, payload: input.payload, payload_hash: payloadHash },
          input.actorUserId,
        );
        if (!consumed || consumed.kind !== 'consumed') {
          return { kind: 'conflict', reason: 'wait_not_consumable' } as const;
        }
        return {
          kind: 'resumed',
          waitId: wait.id,
          executionStatus: consumed.executionStatus,
          replay: false,
        } as const;
      },
      { timeout: 15_000 },
    );
  }

  /** Tenant-owned waits of one execution, for the allowlisted DTO. */
  async listWaits(scope: TenantWorkflowExecutionScope, executionId: string): Promise<WorkflowWait[]> {
    requireWorkflowExecutionAccess(scope, 'read');
    const execution = await this.findExecution(scope, executionId);
    if (!execution) throw notFound();
    return this.prisma.workflowWait.findMany({
      where: { executionId, tenantId: scope.tenantId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Expires waiting waits in a bounded batch with the PostgreSQL clock. A wait
   * that is being consumed or cancelled concurrently is skipped by the row
   * lock, so exactly one transition wins.
   */
  async expireWaits(limit = WORKFLOW_WAIT_LIMITS.expiryBatchSize): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM workflow_waits
          WHERE status = 'waiting' AND expires_at <= clock_timestamp()
          ORDER BY expires_at ASC, id ASC
          LIMIT ${limit}`;
        let expired = 0;
        for (const row of rows) {
          const locked = await this.lockExecutionAndWait(tx, row.id);
          if (!locked || locked.wait.status !== 'waiting') continue;
          const { wait, execution } = locked;
          const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
          if (wait.expires_at > clock!.now) continue;
          if (!['pending', 'running'].includes(execution.status)) {
            await this.closeWait(tx, row.id, 'cancelled', 'execution_terminal');
            continue;
          }
          const reason = execution.deadline_expired ? 'deadline_exceeded' : 'wait_expired';
          await this.closeWait(tx, row.id, 'expired', reason);
          await tx.$executeRaw`
            UPDATE workflow_step_executions
            SET status = 'failed', block_reason = ${reason},
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
          await this.reconcile(tx, wait.execution_id, execution.workflow_version_id, {
            forceFailed: true,
            stopReason:
              reason === 'deadline_exceeded'
                ? WORKFLOW_EXECUTION_STOP_REASONS.deadlineExceeded
                : WORKFLOW_EXECUTION_STOP_REASONS.waitExpired,
          });
          expired += 1;
        }
        return expired;
      },
      { timeout: 15_000 },
    );
  }

  /** Repairs waits whose parent or step settled while no process noticed. */
  async recoverWaits(limit = WORKFLOW_WAIT_LIMITS.expiryBatchSize): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT w.id FROM workflow_waits w
      JOIN workflow_executions e ON e.id = w.execution_id
      LEFT JOIN workflow_step_executions s ON s.id = w.step_execution_id
      WHERE w.status = 'waiting'
        AND (
          e.status::text NOT IN ('pending', 'running')
          OR s.status::text NOT IN ('waiting')
          OR (e.deadline_at IS NOT NULL AND e.deadline_at <= clock_timestamp())
        )
      ORDER BY w.created_at ASC
      LIMIT ${limit}`;
    for (const row of rows) {
      await this.prisma.$transaction(
        async (tx) => {
          const locked = await this.lockExecutionAndWait(tx, row.id);
          if (!locked || locked.wait.status !== 'waiting') return;
          const { execution } = locked;
          if (!['pending', 'running'].includes(execution.status)) {
            await this.closeWait(tx, row.id, 'cancelled', 'execution_terminal');
            return;
          }
          if (execution.deadline_expired) {
            await this.closeWait(tx, row.id, 'expired', 'deadline_exceeded');
            return;
          }
          await this.closeWait(tx, row.id, 'cancelled', 'step_not_waiting');
        },
        { timeout: 15_000 },
      );
    }
    return rows.length;
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private async lockClaim(
    tx: Prisma.TransactionClient,
    claim: ClaimedStep,
  ): Promise<{
    attemptStatus: string;
    attemptNumber: number;
    leaseValid: boolean;
    stepStatus: string;
    executionStatus: string;
    executionId: string;
    workflowVersionId: string;
    tenantId: string;
    initiatedByUserId: string;
    deadlineExpired: boolean;
  } | null> {
    const [row] = await tx.$queryRaw<
      {
        attempt_status: string;
        attempt_number: number;
        lease_valid: boolean;
        step_status: string;
        execution_status: string;
        execution_id: string;
        workflow_version_id: string;
        tenant_id: string;
        initiated_by_user_id: string;
        deadline_expired: boolean;
      }[]
    >`
      SELECT a.status::text AS attempt_status, a.attempt_number,
             (a.lease_expires_at > clock_timestamp()) AS lease_valid,
             s.status::text AS step_status, e.status::text AS execution_status,
             e.id AS execution_id, e.workflow_version_id, e.tenant_id,
             e.initiated_by_user_id,
             (e.deadline_at IS NOT NULL AND e.deadline_at <= clock_timestamp())
               AS deadline_expired
      FROM workflow_step_attempts a
      JOIN workflow_step_executions s ON s.id = a.step_execution_id
      JOIN workflow_executions e ON e.id = a.execution_id
      WHERE a.id = ${claim.attemptId}::uuid
        AND a.attempt_token = ${claim.attemptToken}::uuid
        AND a.step_execution_id = ${claim.stepExecutionId}::uuid
      FOR UPDATE OF a, s, e`;
    if (!row) return null;
    return {
      attemptStatus: row.attempt_status,
      attemptNumber: row.attempt_number,
      leaseValid: row.lease_valid,
      stepStatus: row.step_status,
      executionStatus: row.execution_status,
      executionId: row.execution_id,
      workflowVersionId: row.workflow_version_id,
      tenantId: row.tenant_id,
      initiatedByUserId: row.initiated_by_user_id,
      deadlineExpired: row.deadline_expired,
    };
  }

  private async abandonAttempt(
    tx: Prisma.TransactionClient,
    claim: ClaimedStep,
    code: string,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE workflow_step_attempts
      SET status = 'abandoned', finished_at = clock_timestamp(), error_code = ${code}
      WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
  }

  /**
   * Rebuilds authority from persisted rows. A persisted permission snapshot is
   * never the source: the membership, its role grants, the capability row and
   * the tenant status are read live. The worker gains no commercial authority
   * by owning a claim.
   */
  private async checkAuthority(
    db: Db,
    locked: { executionId: string; tenantId: string },
  ): Promise<AuthorityResult> {
    const [row] = await db.$queryRaw<
      {
        tenant_status: string;
        user_active: boolean;
        membership_status: string | null;
        has_permission: boolean;
        has_capability: boolean;
        definition_active: boolean;
      }[]
    >`
      SELECT t.status::text AS tenant_status, u.is_active AS user_active,
             m.status::text AS membership_status,
             EXISTS (
               SELECT 1 FROM tenant_memberships m3
               JOIN tenant_membership_roles mr
                 ON mr.membership_id = m3.id AND mr.tenant_id = m3.tenant_id
               JOIN tenant_role_permissions rp
                 ON rp.tenant_role_id = mr.tenant_role_id AND rp.tenant_id = m3.tenant_id
               JOIN permissions p ON p.id = rp.permission_id
               WHERE m3.tenant_id = e.tenant_id AND m3.user_id = e.initiated_by_user_id
                 AND m3.status = 'active'
                 AND p.slug = 'tenant.workflows.execution.start' AND p.is_active
             ) AS has_permission,
             EXISTS (
               SELECT 1 FROM tenant_capabilities c
               WHERE c.tenant_id = e.tenant_id
                 AND c.capability = 'workflows_execution' AND c.enabled
             ) AS has_capability,
             EXISTS (
               SELECT 1 FROM workflow_definitions d
               WHERE d.id = e.definition_id AND d.status = 'active'
             ) AS definition_active
      FROM workflow_executions e
      JOIN tenants t ON t.id = e.tenant_id
      JOIN users u ON u.id = e.initiated_by_user_id
      LEFT JOIN tenant_memberships m
        ON m.tenant_id = e.tenant_id AND m.user_id = e.initiated_by_user_id
      WHERE e.id = ${locked.executionId}::uuid AND e.tenant_id = ${locked.tenantId}::uuid
      LIMIT 1`;
    if (!row) return { ok: false, reason: 'tenant_inactive' };
    if (row.tenant_status !== 'active') return { ok: false, reason: 'tenant_inactive' };
    if (!row.user_active) return { ok: false, reason: 'membership_inactive' };
    if (row.membership_status !== 'active') return { ok: false, reason: 'membership_inactive' };
    if (!row.has_permission) return { ok: false, reason: 'permission_revoked' };
    if (!row.has_capability) return { ok: false, reason: 'capability_disabled' };
    if (!row.definition_active) return { ok: false, reason: 'definition_inactive' };
    return { ok: true };
  }

  private async revokeLocked(
    tx: Prisma.TransactionClient,
    claim: ClaimedStep,
    reason: string,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE workflow_step_attempts
      SET status = 'abandoned', finished_at = clock_timestamp(),
          error_code = 'AUTHORIZATION_REVOKED'
      WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'cancelled', block_reason = ${reason.slice(0, 200)},
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${claim.stepExecutionId}::uuid
        AND status IN ('pending', 'ready', 'running')`;
    await tx.$executeRaw`
      UPDATE workflow_executions
      SET status = 'revoked', stop_reason = ${reason.slice(0, 100)},
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${claim.executionId}::uuid AND status IN ('pending', 'running')`;
    await tx.$executeRaw`
      UPDATE workflow_waits
      SET status = 'revoked', stop_reason = ${reason.slice(0, 100)}, updated_at = clock_timestamp()
      WHERE execution_id = ${claim.executionId}::uuid AND status = 'waiting'`;
  }

  private async failDeadlineLocked(
    tx: Prisma.TransactionClient,
    claim: ClaimedStep,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE workflow_step_attempts
      SET status = 'failed', finished_at = clock_timestamp(), error_code = 'DEADLINE_EXCEEDED'
      WHERE id = ${claim.attemptId}::uuid AND status = 'running'`;
    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'failed', block_reason = 'deadline_exceeded',
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${claim.stepExecutionId}::uuid
        AND status IN ('pending', 'ready', 'running')`;
    await tx.$executeRaw`
      UPDATE workflow_executions
      SET status = 'failed', stop_reason = 'deadline_exceeded',
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${claim.executionId}::uuid AND status IN ('pending', 'running')`;
    await tx.$executeRaw`
      UPDATE workflow_waits
      SET status = 'expired', stop_reason = 'deadline_exceeded', updated_at = clock_timestamp()
      WHERE execution_id = ${claim.executionId}::uuid AND status = 'waiting'`;
  }

  /**
   * Applies the deterministic DAG policy after a step became terminal and
   * updates the aggregate. The execution row is locked by the caller, so two
   * checkpoints of the same execution serialize and can never create a
   * duplicate successor transition.
   */
  private async reconcile(
    tx: Prisma.TransactionClient,
    executionId: string,
    workflowVersionId: string,
    options: { finishResult?: unknown; forceFailed?: boolean; stopReason?: string },
  ): Promise<{ executionStatus: string; transitions: DagTransition[] }> {
    const version = await tx.workflowVersion.findUniqueOrThrow({
      where: { id: workflowVersionId },
    });
    const graph = graphOf(version);
    const targets = branchTargets(graph);
    const rows = await tx.workflowStepExecution.findMany({
      where: { executionId },
      orderBy: { stepId: 'asc' },
    });
    const dagSteps: DagStep[] = rows.map((row) => ({
      id: row.stepId,
      type: row.stepType,
      dependsOn: Array.isArray(row.dependsOn) ? (row.dependsOn as string[]) : [],
      status: row.status as DagStep['status'],
      decision:
        row.decision && typeof row.decision === 'object' && !Array.isArray(row.decision)
          ? (row.decision as unknown as DagStep['decision'])
          : null,
      branchTargets: targets.get(row.stepId) ?? null,
    }));
    const evaluation = evaluateDag(dagSteps);
    for (const transition of evaluation.transitions) {
      if (transition.status === 'ready') {
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = 'ready', updated_at = clock_timestamp()
          WHERE execution_id = ${executionId}::uuid AND step_id = ${transition.stepId}
            AND status = 'pending'`;
      } else {
        await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET status = ${transition.status}::workflow_step_status,
              block_reason = ${transition.reason ?? null},
              finished_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE execution_id = ${executionId}::uuid AND step_id = ${transition.stepId}
            AND status = 'pending'`;
      }
    }

    const [execution] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM workflow_executions
      WHERE id = ${executionId}::uuid FOR UPDATE`;
    if (!execution || !['pending', 'running'].includes(execution.status)) {
      return { executionStatus: execution?.status ?? 'unknown', transitions: evaluation.transitions };
    }

    if (options.forceFailed || evaluation.outcome === 'failed') {
      await tx.$executeRaw`
        UPDATE workflow_executions
        SET status = 'failed',
            stop_reason = ${options.stopReason ?? WORKFLOW_EXECUTION_STOP_REASONS.stepFailed},
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${executionId}::uuid`;
      await this.settleRemainingSteps(tx, executionId);
      return { executionStatus: 'failed', transitions: evaluation.transitions };
    }
    if (evaluation.outcome === 'succeeded' && options.finishResult !== undefined) {
      const resultHash = sha256(options.finishResult);
      await tx.$executeRaw`
        UPDATE workflow_executions
        SET status = 'succeeded', result = ${JSON.stringify(options.finishResult)}::jsonb,
            result_hash = ${resultHash}, finished_at = clock_timestamp(),
            updated_at = clock_timestamp()
        WHERE id = ${executionId}::uuid`;
      await this.settleRemainingSteps(tx, executionId);
      return { executionStatus: 'succeeded', transitions: evaluation.transitions };
    }
    if (evaluation.outcome === 'blocked') {
      const stop =
        evaluation.stopReason === 'no_selected_finish'
          ? WORKFLOW_EXECUTION_STOP_REASONS.noSelectedFinish
          : WORKFLOW_EXECUTION_STOP_REASONS.dagDeadlock;
      await tx.$executeRaw`
        UPDATE workflow_executions
        SET status = 'blocked', stop_reason = ${stop},
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${executionId}::uuid`;
      await this.settleRemainingSteps(tx, executionId);
      return { executionStatus: 'blocked', transitions: evaluation.transitions };
    }
    return { executionStatus: 'running', transitions: evaluation.transitions };
  }

  /** A terminal aggregate never leaves claimable work behind. */
  private async settleRemainingSteps(
    tx: Prisma.TransactionClient,
    executionId: string,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'blocked', block_reason = 'execution_terminal',
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid
        AND status IN ('pending', 'ready', 'waiting')`;
    // An open wait of a terminal execution is closed too. A consumed wait is
    // evidence and is never touched.
    await tx.$executeRaw`
      UPDATE workflow_waits
      SET status = 'cancelled', stop_reason = 'execution_terminal', updated_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid AND status = 'waiting'`;
  }

  // ── Wait internals ──────────────────────────────────────────────────────

  /** Conversation bound to an execution by its source message, re-read live. */
  private async executionConversation(
    tx: Prisma.TransactionClient,
    executionId: string,
    tenantId: string,
  ): Promise<string | undefined> {
    const [row] = await tx.$queryRaw<{ conversation_id: string }[]>`
      SELECT m.conversation_id
      FROM workflow_executions e
      JOIN messages m
        ON m.tenant_id = e.tenant_id
       AND m.id = COALESCE(
             CASE WHEN (e.input->>'sourceMessageId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (e.input->>'sourceMessageId')::uuid END,
             CASE WHEN (e.input->>'messageId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (e.input->>'messageId')::uuid END)
      JOIN conversations c
        ON c.id = m.conversation_id AND c.conversation_tenant_id = e.tenant_id
      WHERE e.id = ${executionId}::uuid AND e.tenant_id = ${tenantId}::uuid
      LIMIT 1`;
    return row?.conversation_id;
  }

  /**
   * Locks a wait in the same order as cancellation and checkpointing:
   * execution -> wait -> (step). Peeking the wait first only reads its parent
   * id; the wait is re-read under lock and its state re-checked by the caller.
   */
  private async lockExecutionAndWait(
    tx: Prisma.TransactionClient,
    waitId: string,
    tenantId?: string,
    executionId?: string,
  ): Promise<
    | {
        wait: WaitRow;
        execution: {
          id: string;
          status: string;
          workflow_version_id: string;
          deadline_expired: boolean;
        };
      }
    | undefined
  > {
    const [peek] = await tx.$queryRaw<{ execution_id: string }[]>`
      SELECT execution_id FROM workflow_waits
      WHERE id = ${waitId}::uuid
        ${tenantId ? Prisma.sql`AND tenant_id = ${tenantId}::uuid` : Prisma.empty}
        ${executionId ? Prisma.sql`AND execution_id = ${executionId}::uuid` : Prisma.empty}`;
    if (!peek) return undefined;
    const [execution] = await tx.$queryRaw<
      { id: string; status: string; workflow_version_id: string; deadline_expired: boolean }[]
    >`
      SELECT id, status::text AS status, workflow_version_id,
             (deadline_at IS NOT NULL AND deadline_at <= clock_timestamp()) AS deadline_expired
      FROM workflow_executions WHERE id = ${peek.execution_id}::uuid FOR UPDATE`;
    if (!execution) return undefined;
    const [wait] = await tx.$queryRaw<WaitRow[]>`
      SELECT id, tenant_id, execution_id, step_execution_id, step_id, event_type,
             resource_kind, resource_id, expected_schema, not_before_at, expires_at,
             status::text AS status, consumed_event_id, payload_hash
      FROM workflow_waits WHERE id = ${waitId}::uuid FOR UPDATE`;
    if (!wait || wait.execution_id !== execution.id) return undefined;
    return { wait, execution };
  }

  /**
   * Terminalizes an expired wait on demand: the wait is expired, its step
   * failed and the aggregate reconciled. A resume can therefore never report
   * "expired" while leaving a waiting row behind.
   */
  private async expireWaitLocked(
    tx: Prisma.TransactionClient,
    wait: WaitRow,
    execution: { workflow_version_id: string },
    reason: 'wait_expired' | 'deadline_exceeded',
  ): Promise<void> {
    await this.closeWait(tx, wait.id, 'expired', reason);
    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'failed', block_reason = ${reason},
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;
    await this.reconcile(tx, wait.execution_id, execution.workflow_version_id, {
      forceFailed: true,
      stopReason:
        reason === 'deadline_exceeded'
          ? WORKFLOW_EXECUTION_STOP_REASONS.deadlineExceeded
          : WORKFLOW_EXECUTION_STOP_REASONS.waitExpired,
    });
  }

  /** One-way terminalization of an active wait. */
  private async closeWait(
    tx: Prisma.TransactionClient,
    waitId: string,
    status: 'expired' | 'cancelled' | 'revoked',
    reason: string,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE workflow_waits
      SET status = ${status}::workflow_wait_status,
          stop_reason = ${reason.slice(0, 100)},
          updated_at = clock_timestamp()
      WHERE id = ${waitId}::uuid AND status = 'waiting'`;
  }

  /**
   * Consumes one locked event into one locked wait and persists the step
   * checkpoint. Assumes the caller holds the wait, execution and step locks.
   */
  private async consumeLocked(
    tx: Prisma.TransactionClient,
    wait: WaitRow,
    event: EventRow,
    resumedByUserId?: string,
  ): Promise<{ kind: 'consumed'; executionStatus: string; waitId: string } | undefined> {
    const consumedEvent = await tx.$executeRaw`
      UPDATE workflow_event_inbox
      SET status = 'consumed', consumed_by_wait_id = ${wait.id}::uuid,
          consumed_at = clock_timestamp()
      WHERE id = ${event.id}::uuid AND status = 'pending'`;
    if (consumedEvent !== 1) return undefined;

    const consumedWait = await tx.$executeRaw`
      UPDATE workflow_waits
      SET status = 'consumed', consumed_event_id = ${event.id}::uuid,
          payload = ${JSON.stringify(event.payload)}::jsonb,
          payload_hash = ${event.payload_hash},
          consumed_at = clock_timestamp(),
          resumed_by_user_id = ${resumedByUserId ?? null}::uuid,
          updated_at = clock_timestamp()
      WHERE id = ${wait.id}::uuid AND status = 'waiting'`;
    if (consumedWait !== 1) throw new Error('WORKFLOW_WAIT_CONSUMPTION_LOST');

    const outputHash = sha256(event.payload);
    await tx.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'succeeded', output = ${JSON.stringify(event.payload)}::jsonb,
          output_hash = ${outputHash}, finished_at = clock_timestamp(),
          updated_at = clock_timestamp()
      WHERE id = ${wait.step_execution_id}::uuid AND status = 'waiting'`;

    const [execution] = await tx.$queryRaw<{ workflow_version_id: string }[]>`
      SELECT workflow_version_id FROM workflow_executions
      WHERE id = ${wait.execution_id}::uuid`;
    const reconciled = await this.reconcile(
      tx,
      wait.execution_id,
      execution!.workflow_version_id,
      {},
    );
    return { kind: 'consumed', executionStatus: reconciled.executionStatus, waitId: wait.id };
  }

  /** Idempotent replay of a manual resume with the same key and payload. */
  private async waitReplay(
    tx: Prisma.TransactionClient,
    wait: WaitRow,
    idempotencyKey: string,
    payload: Record<string, unknown>,
  ): Promise<ResumeWaitResult | undefined> {
    const entry = findWorkflowEvent(wait.event_type);
    if (!entry) return undefined;
    const event = await tx.workflowEventInbox.findFirst({
      where: {
        tenantId: wait.tenant_id,
        producer: entry.producer,
        externalEventId: idempotencyKey,
      },
      select: { payloadHash: true, consumedByWaitId: true },
    });
    if (!event || event.consumedByWaitId !== wait.id) return undefined;
    if (event.payloadHash !== sha256(payload)) {
      return { kind: 'conflict', reason: 'idempotency_key_reused_with_other_payload' };
    }
    return { kind: 'resumed', waitId: wait.id, executionStatus: 'running', replay: true };
  }
}

interface WaitRow {
  id: string;
  tenant_id: string;
  execution_id: string;
  step_execution_id: string;
  step_id: string;
  event_type: string;
  resource_kind: string;
  resource_id: string;
  expected_schema: unknown;
  not_before_at: Date;
  expires_at: Date;
  status: string;
  consumed_event_id: string | null;
  payload_hash: string | null;
}

interface EventRow {
  id: string;
  payload: unknown;
  payload_hash: string;
}

function sourceMessageIdOfInput(input: Record<string, unknown>): string | undefined {
  for (const key of ['sourceMessageId', 'messageId']) {
    const value = input[key];
    if (
      typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ) {
      return value;
    }
  }
  return undefined;
}

/** Internal rollback sentinel: a claim loses the race against cancellation. */
class ClaimAborted extends Error {}
