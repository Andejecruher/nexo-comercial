import { env } from '../../config/env.config';
import { AppError } from '../../utils/app-error';
import type { PrismaService } from '../prisma.service';
import type { WorkflowRuntimeLimits } from './workflow-data';
import {
  toExecutionDto,
  toResultDto,
  toStepDto,
  toWaitDto,
  type WorkflowExecutionDto,
  type WorkflowExecutionResultDto,
  type WorkflowExecutionStepDto,
  type WorkflowWaitDto,
} from './workflow-execution.dto';
import type {
  AdmissionRequest,
} from './workflow-execution.contract';
import { WorkflowExecutionRepository } from './workflow-execution.repository';
import type { TenantWorkflowExecutionScope } from './workflow-execution.scope';

/**
 * Phase 2.8D.2C - tenant-facing execution service.
 *
 * Admission is durable: the execution and every logical step commit together.
 * A 202 is returned only when a consumer is declared available; otherwise the
 * request is refused with EXECUTION_CONSUMER_UNAVAILABLE instead of accepting
 * work nothing would execute. Reads and cancellation never depend on the
 * operational gate.
 */

export interface WorkflowExecutionServiceOptions {
  /** Declares a running durable consumer. Defaults to WORKFLOW_EXECUTION_WORKER_ENABLED. */
  consumerAvailable?: () => boolean;
  /** Test/config overrides for bounded runtime limits. */
  limits?: Partial<WorkflowRuntimeLimits>;
  /** Admit effectful step types. Only true when an effect runtime is wired. */
  allowEffectfulSteps?: boolean;
  /** Operational gate rechecked before an event resumes a step. */
  executionEnabled?: () => boolean;
}

export interface ResumeWaitOutcome {
  waitId: string;
  status: 'consumed';
  executionStatus: string;
  replay: boolean;
}

export interface StartExecutionOutcome {
  execution: WorkflowExecutionDto;
  replay: boolean;
  stepCount: number;
}

export class WorkflowExecutionService {
  private readonly repo: WorkflowExecutionRepository;
  private readonly consumerAvailable: () => boolean;
  private readonly executionEnabled: () => boolean;

  constructor(prisma: PrismaService, options: WorkflowExecutionServiceOptions = {}) {
    this.repo = new WorkflowExecutionRepository(
      prisma,
      options.limits,
      options.allowEffectfulSteps ?? false,
    );
    this.consumerAvailable =
      options.consumerAvailable ?? (() => env.WORKFLOW_EXECUTION_WORKER_ENABLED);
    this.executionEnabled =
      options.executionEnabled ?? (() => env.TENANT_WORKFLOW_EXECUTION_ENABLED);
  }

  async start(
    scope: TenantWorkflowExecutionScope,
    request: AdmissionRequest,
  ): Promise<StartExecutionOutcome> {
    if (!this.consumerAvailable()) {
      throw new AppError(
        'No durable workflow execution consumer is available',
        503,
        'EXECUTION_CONSUMER_UNAVAILABLE',
      );
    }
    const admitted = await this.repo.admit(scope, request);
    return {
      execution: toExecutionDto(admitted.execution),
      replay: admitted.replay,
      stepCount: admitted.stepCount,
    };
  }

  async get(scope: TenantWorkflowExecutionScope, executionId: string): Promise<WorkflowExecutionDto> {
    const execution = await this.repo.findExecution(scope, executionId);
    if (!execution) throw this.notFound();
    return toExecutionDto(execution);
  }

  async steps(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
  ): Promise<WorkflowExecutionStepDto[]> {
    const rows = await this.repo.listSteps(scope, executionId);
    return rows.map(toStepDto);
  }

  async result(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
  ): Promise<WorkflowExecutionResultDto> {
    const execution = await this.repo.findExecution(scope, executionId);
    if (!execution) throw this.notFound();
    if (execution.status !== 'succeeded') {
      throw new AppError(
        'Workflow execution has no authorized result yet',
        409,
        'WORKFLOW_EXECUTION_NOT_SUCCEEDED',
        { status: execution.status },
      );
    }
    return toResultDto(execution);
  }

  async cancel(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
    reason: string,
  ): Promise<{ execution: WorkflowExecutionDto; changed: boolean }> {
    const cancelled = await this.repo.cancel(scope, executionId, reason);
    return { execution: toExecutionDto(cancelled.execution), changed: cancelled.changed };
  }

  async waits(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
  ): Promise<WorkflowWaitDto[]> {
    const rows = await this.repo.listWaits(scope, executionId);
    return rows.map(toWaitDto);
  }

  /**
   * Manual delivery of an event to one wait. The resuming actor needs the
   * resume permission (scope), but the original principal is revalidated from
   * persisted authority inside the repository: the event never transfers it.
   */
  async resume(
    scope: TenantWorkflowExecutionScope,
    executionId: string,
    waitId: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<ResumeWaitOutcome> {
    const outcome = await this.repo.resumeWait({
      tenantId: scope.tenantId,
      executionId,
      waitId,
      actorUserId: scope.actorUserId,
      idempotencyKey,
      payload,
      gateEnabled: this.executionEnabled(),
    });
    switch (outcome.kind) {
      case 'resumed':
        return {
          waitId: outcome.waitId,
          status: 'consumed',
          executionStatus: outcome.executionStatus,
          replay: outcome.replay,
        };
      case 'not_found':
        throw new AppError('Workflow wait not found', 404, 'WORKFLOW_WAIT_NOT_FOUND');
      case 'not_active':
        throw new AppError('Workflow wait is not active', 409, 'WORKFLOW_WAIT_NOT_ACTIVE', {
          status: outcome.status,
        });
      case 'expired':
        throw new AppError('Workflow wait has expired', 409, 'WORKFLOW_WAIT_EXPIRED');
      case 'revoked':
        throw new AppError('Workflow wait authority was revoked', 403, 'WORKFLOW_WAIT_AUTHORITY_REVOKED', {
          reason: outcome.reason,
        });
      case 'conflict':
        throw new AppError('Workflow wait conflict', 409, 'WORKFLOW_WAIT_CONFLICT', {
          reason: outcome.reason,
        });
      case 'invalid_payload':
        throw new AppError('Workflow wait payload is invalid', 422, 'WORKFLOW_WAIT_PAYLOAD_INVALID', {
          issues: outcome.issues,
        });
      case 'contained':
        throw new AppError(
          'Human control owns this conversation; return control before resuming',
          423,
          'WORKFLOW_HUMAN_CONTROL_ACTIVE',
          { reason: outcome.reason },
        );
      case 'manual_not_allowed':
        throw new AppError(
          'This event cannot be delivered manually',
          403,
          'WORKFLOW_WAIT_MANUAL_RESUME_DENIED',
        );
    }
  }

  private notFound(): AppError {
    return new AppError('Workflow execution not found', 404, 'WORKFLOW_EXECUTION_NOT_FOUND');
  }
}
