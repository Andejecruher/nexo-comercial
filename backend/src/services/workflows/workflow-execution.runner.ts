import { env } from '../../config/env.config';
import { createStructuredLogger, type StructuredLogger } from '../../utils/structured-logger';
import { WORKFLOW_RUNTIME_LIMITS } from './workflow-data';
import { validateWorkflowGraph } from './workflow-graph.validator';
import {
  executeDeterministicStep,
  isEffectfulStepType,
  isRunnableStepType,
  isWaitStepType,
  type EffectfulStepRuntime,
  type EffectStepOutcome,
  type RuntimeStep,
  type StepOutcome,
  type StepRuntimeInput,
} from './workflow-step.executors';
import { WORKFLOW_WAIT_LIMITS } from './workflow-event.catalog';
import type { ClaimedStep } from './workflow-execution.contract';
import type { WorkflowExecutionRepository } from './workflow-execution.repository';

/**
 * Phase 2.8D.2D/E/F - durable step runner.
 *
 * It owns no authority and no in-memory lock: work is discovered from
 * PostgreSQL, claimed with a lease and an attempt token, executed
 * deterministically, and confirmed through a fenced checkpoint. A crash before
 * the checkpoint leaves a recoverable lease; a late writer is fenced by the
 * token and the lease.
 */

export interface WorkflowRunnerOptions {
  workerId: string;
  leaseSeconds?: number;
  /** Injectable kill switch; defaults to the server gate. */
  executionEnabled?: () => boolean;
  runningStepsPerTenant?: number;
  logger?: StructuredLogger;
  /** Required by `ai_execution` and `domain_tool`; absent keeps them blocked. */
  effectRuntime?: EffectfulStepRuntime;
}

export type RunOutcome =
  | { kind: 'idle' }
  | { kind: 'confirmed'; executionId: string; stepId: string; executionStatus: string }
  | { kind: 'retried'; executionId: string; stepId: string; attemptNumber: number }
  | { kind: 'failed'; executionId: string; stepId: string; executionStatus: string }
  | { kind: 'fenced'; executionId: string; stepId: string; reason: string }
  | { kind: 'revoked'; executionId: string; stepId: string }
  | { kind: 'deferred'; executionId: string; stepId: string; reason: string }
  | { kind: 'uncertain'; executionId: string; stepId: string; code: string }
  | { kind: 'suspended'; executionId: string; stepId: string; waitId: string }
  | { kind: 'deadline'; executionId: string; stepId: string };

function boundedLease(value: number | undefined): number {
  return Math.min(
    Math.max(value ?? WORKFLOW_RUNTIME_LIMITS.defaultLeaseSeconds, WORKFLOW_RUNTIME_LIMITS.minLeaseSeconds),
    WORKFLOW_RUNTIME_LIMITS.maxLeaseSeconds,
  );
}

export class WorkflowExecutionRunner {
  private readonly leaseSeconds: number;
  private readonly executionEnabled: () => boolean;
  private readonly runningStepsPerTenant: number;
  private readonly log: StructuredLogger;

  constructor(
    private readonly repo: WorkflowExecutionRepository,
    private readonly options: WorkflowRunnerOptions,
  ) {
    this.leaseSeconds = boundedLease(options.leaseSeconds);
    this.executionEnabled = options.executionEnabled ?? (() => env.TENANT_WORKFLOW_EXECUTION_ENABLED);
    this.runningStepsPerTenant =
      options.runningStepsPerTenant ?? WORKFLOW_RUNTIME_LIMITS.maxRunningStepsPerTenant;
    this.log = options.logger ?? createStructuredLogger('WorkflowExecutionRunner');
  }

  /**
   * Processes at most one step. Recovery of abandoned leases runs first so a
   * crashed worker never parks work forever.
   */
  async runOnce(): Promise<RunOutcome> {
    await this.repo.expireDeadlines();
    await this.repo.expireWaits();
    await this.repo.recoverExpired();
    await this.repo.recoverWaitingChildren();
    await this.repo.recoverWaits();
    // A pending event may have arrived before its wait was committed. Matching
    // after the maintenance sweeps closes that race in both commit orders.
    await this.repo.matchPendingEvents(
      WORKFLOW_WAIT_LIMITS.matchBatchSize,
      this.executionEnabled(),
    );
    const claim = await this.repo.claimNext({
      workerId: this.options.workerId,
      leaseSeconds: this.leaseSeconds,
      runningStepsPerTenant: this.runningStepsPerTenant,
    });
    if (!claim) return { kind: 'idle' };
    return this.process(claim);
  }

  /** Drains work with a bounded number of iterations (never a busy loop). */
  async runUntilIdle(maxIterations = 100): Promise<RunOutcome[]> {
    const outcomes: RunOutcome[] = [];
    for (let index = 0; index < maxIterations; index += 1) {
      const outcome = await this.runOnce();
      if (outcome.kind === 'idle') break;
      outcomes.push(outcome);
    }
    return outcomes;
  }

  private async process(claim: ClaimedStep): Promise<RunOutcome> {
    const context = await this.repo.loadClaimContext(claim);
    if (!context) {
      await this.repo.abandonClaim(claim, 'CONTEXT_MISSING');
      return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: 'context_missing' };
    }
    if (!['pending', 'running'].includes(context.execution.status)) {
      await this.repo.abandonClaim(claim, 'EXECUTION_TERMINAL');
      return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: 'execution_terminal' };
    }

    const preflight = await this.repo.preflight(claim, this.executionEnabled());
    if (!preflight.ok) {
      if (preflight.reason === 'deadline_exceeded') {
        await this.repo.failClaimDeadline(claim);
        return { kind: 'deadline', executionId: claim.executionId, stepId: claim.stepLogicalId };
      }
      if (preflight.reason === 'execution_terminal') {
        await this.repo.abandonClaim(claim, 'EXECUTION_TERMINAL');
        return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: preflight.reason };
      }
      await this.repo.revokeClaim(claim, preflight.reason);
      this.log('warn', 'workflow.execution.revoked', claim.executionId, {
        tenantId: claim.tenantId,
        stepId: claim.stepLogicalId,
        reason: preflight.reason,
      });
      return { kind: 'revoked', executionId: claim.executionId, stepId: claim.stepLogicalId };
    }

    const validation = validateWorkflowGraph(context.version.graph);
    if (!validation.ok) {
      const failed = await this.repo.confirmFailure(claim, {
        code: 'WORKFLOW_VERSION_INVALID',
        message: 'Published graph is not runnable',
      });
      return this.fromFailure(claim, failed);
    }
    const graphStep = validation.graph.steps.find((step) => step.id === context.step.stepId);
    if (!graphStep || graphStep.type !== context.step.stepType || !isRunnableStepType(graphStep.type)) {
      const failed = await this.repo.confirmFailure(claim, {
        code: 'WORKFLOW_STEP_TYPE_BLOCKED',
        message: 'Step does not match the pinned graph',
      });
      return this.fromFailure(claim, failed);
    }
    if (isWaitStepType(graphStep.type)) {
      return this.suspendOnWait(claim, graphStep.config);
    }

    const runtimeStep: RuntimeStep = {
      id: graphStep.id,
      type: graphStep.type,
      dependsOn: graphStep.dependsOn,
      config: graphStep.config,
    };
    const runtimeInput: StepRuntimeInput = {
      executionInput: (context.execution.input ?? {}) as Record<string, unknown>,
      stepOutputs: context.stepOutputs,
      dependsOn: graphStep.dependsOn,
      outputSchema: context.version.outputSchema,
    };

    const started = Date.now();
    let outcome: StepOutcome;
    if (isEffectfulStepType(graphStep.type)) {
      const runtime = this.options.effectRuntime;
      if (!runtime) {
        // Without an injected authorization boundary these types stay
        // blocked, exactly as in 2.8D.2.
        const failed = await this.repo.confirmFailure(claim, {
          code: 'WORKFLOW_STEP_TYPE_BLOCKED',
          message: 'No effect runtime is configured for this step type',
        });
        return this.fromFailure(claim, failed);
      }
      const effect: EffectStepOutcome = await runtime.execute({
        claim,
        execution: context.execution,
        graphStep,
        runtimeInput,
      });
      if (effect.kind === 'deferred') {
        const deferred = await this.repo.deferClaim(claim, effect.reason);
        return deferred === 'deferred'
          ? { kind: 'deferred', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: effect.reason }
          : { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: 'defer_fenced' };
      }
      if (effect.kind === 'uncertain') {
        const settled = await this.repo.confirmUncertain(claim, effect.code);
        return settled === 'uncertain'
          ? { kind: 'uncertain', executionId: claim.executionId, stepId: claim.stepLogicalId, code: effect.code }
          : { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: 'uncertain_fenced' };
      }
      if (effect.kind === 'incompatible') {
        const failed = await this.repo.confirmPermanentFailure(claim, {
          code: effect.code,
          message: effect.message,
        });
        return this.fromFailure(claim, failed);
      }
      outcome =
        effect.kind === 'failed'
          ? { kind: 'failed', code: effect.code, message: effect.message }
          : { kind: 'succeeded', output: effect.output };
    } else {
      outcome = executeDeterministicStep(runtimeStep, runtimeInput);
    }
    const durationMs = Date.now() - started;

    if (outcome.kind === 'failed') {
      const failed = await this.repo.confirmFailure(claim, {
        code: outcome.code,
        message: outcome.message,
      });
      this.log('warn', 'workflow.step.failed', claim.executionId, {
        tenantId: claim.tenantId,
        stepId: claim.stepLogicalId,
        attemptId: claim.attemptId,
        attemptNumber: claim.attemptNumber,
        code: outcome.code,
        durationMs,
      });
      return this.fromFailure(claim, failed);
    }

    const confirmed = await this.repo.confirmSuccess(
      claim,
      {
        output: outcome.output,
        ...(outcome.kind === 'succeeded' && outcome.decision
          ? { decision: outcome.decision }
          : {}),
        ...(outcome.kind === 'finish' ? { finishResult: outcome.result } : {}),
      },
      this.executionEnabled(),
    );

    if (confirmed.kind === 'fenced') {
      this.log('warn', 'workflow.step.fenced', claim.executionId, {
        tenantId: claim.tenantId,
        stepId: claim.stepLogicalId,
        attemptId: claim.attemptId,
        reason: confirmed.reason,
      });
      return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: confirmed.reason };
    }
    if (confirmed.kind === 'revoked') {
      return { kind: 'revoked', executionId: claim.executionId, stepId: claim.stepLogicalId };
    }
    if (confirmed.kind === 'deadline') {
      return { kind: 'deadline', executionId: claim.executionId, stepId: claim.stepLogicalId };
    }

    this.log('info', 'workflow.step.completed', claim.executionId, {
      tenantId: claim.tenantId,
      stepId: claim.stepLogicalId,
      attemptId: claim.attemptId,
      attemptNumber: claim.attemptNumber,
      executionStatus: confirmed.executionStatus,
      durationMs,
    });
    return {
      kind: 'confirmed',
      executionId: claim.executionId,
      stepId: claim.stepLogicalId,
      executionStatus: confirmed.executionStatus,
    };
  }

  /**
   * Registers (or reuses) the durable wait and releases the claim. The wait is
   * not a running step: it holds no lease, no concurrency slot and no retry
   * budget while it is open.
   */
  private async suspendOnWait(
    claim: ClaimedStep,
    config: Record<string, unknown>,
  ): Promise<RunOutcome> {
    const eventType = typeof config.eventType === 'string' ? config.eventType : '';
    const timeoutSeconds =
      typeof config.timeoutSeconds === 'number' &&
      Number.isInteger(config.timeoutSeconds) &&
      config.timeoutSeconds >= 1 &&
      config.timeoutSeconds <= WORKFLOW_WAIT_LIMITS.maxTimeoutSeconds
        ? config.timeoutSeconds
        : 0;
    if (!eventType || timeoutSeconds === 0) {
      const failed = await this.repo.confirmPermanentFailure(claim, {
        code: 'WORKFLOW_WAIT_INVALID',
        message: 'Wait configuration is not valid',
      });
      return this.fromFailure(claim, failed);
    }
    const expectedSchema =
      typeof config.inputSchema === 'object' &&
      config.inputSchema !== null &&
      !Array.isArray(config.inputSchema)
        ? (config.inputSchema as Record<string, unknown>)
        : undefined;

    const outcome = await this.repo.suspendOnWait(claim, {
      eventType,
      timeoutSeconds,
      ...(expectedSchema ? { expectedSchema } : {}),
    });
    if (outcome.kind === 'suspended') {
      return {
        kind: 'suspended',
        executionId: claim.executionId,
        stepId: claim.stepLogicalId,
        waitId: outcome.waitId,
      };
    }
    if (outcome.kind === 'fenced') {
      return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: outcome.reason };
    }
    if (outcome.kind === 'revoked') {
      return { kind: 'revoked', executionId: claim.executionId, stepId: claim.stepLogicalId };
    }
    if (outcome.kind === 'deadline') {
      return { kind: 'deadline', executionId: claim.executionId, stepId: claim.stepLogicalId };
    }
    const failed = await this.repo.confirmPermanentFailure(claim, {
      code: 'WORKFLOW_WAIT_INVALID',
      message: outcome.reason,
    });
    return this.fromFailure(claim, failed);
  }

  private fromFailure(
    claim: ClaimedStep,
    failed: Awaited<ReturnType<WorkflowExecutionRepository['confirmFailure']>>,
  ): RunOutcome {
    if (failed.kind === 'retryable') {
      return {
        kind: 'retried',
        executionId: claim.executionId,
        stepId: claim.stepLogicalId,
        attemptNumber: failed.attemptNumber,
      };
    }
    if (failed.kind === 'fenced') {
      return { kind: 'fenced', executionId: claim.executionId, stepId: claim.stepLogicalId, reason: failed.reason };
    }
    return {
      kind: 'failed',
      executionId: claim.executionId,
      stepId: claim.stepLogicalId,
      executionStatus: failed.executionStatus,
    };
  }
}
