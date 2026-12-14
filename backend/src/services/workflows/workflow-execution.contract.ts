/**
 * Phase 2.8D.2 - shared execution contract.
 *
 * Statuses are closed and each one has an operational meaning:
 *  - pending    admitted, nothing has run yet
 *  - running    at least one step was claimed
 *  - succeeded  a finish step confirmed the authorized result
 *  - failed     a step exhausted its budget or the deadline expired
 *  - cancelled  an authorized actor requested cancellation
 *  - revoked    authority (tenant, membership, permission, capability, gate)
 *               disappeared while the execution was alive
 *  - blocked    no step can progress and no terminal outcome exists
 */

export const WORKFLOW_EXECUTION_STOP_REASONS = {
  cancelledByActor: 'cancelled_by_actor',
  authorizationRevoked: 'authorization_revoked',
  deadlineExceeded: 'deadline_exceeded',
  attemptBudgetExhausted: 'attempt_budget_exhausted',
  stepFailed: 'step_failed',
  dagDeadlock: 'dag_deadlock',
  noSelectedFinish: 'no_selected_finish',
  waitExpired: 'wait_expired',
} as const;

export type WorkflowExecutionStopReason =
  (typeof WORKFLOW_EXECUTION_STOP_REASONS)[keyof typeof WORKFLOW_EXECUTION_STOP_REASONS];

export const WORKFLOW_EXECUTION_TERMINAL_STATUSES = [
  'succeeded',
  'failed',
  'cancelled',
  'revoked',
  'blocked',
] as const;

export type WorkflowExecutionStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'revoked'
  | 'blocked';

export type WorkflowStepStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'succeeded'
  | 'skipped'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export function isTerminalExecutionStatus(status: string): boolean {
  return (WORKFLOW_EXECUTION_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export interface AdmissionRequest {
  definitionId: string;
  /** Optional explicit version. It must be published, owned and of this definition. */
  versionId?: string;
  input: Record<string, unknown>;
  idempotencyKey: string;
  correlationId?: string;
  deadlineSeconds?: number;
}

export interface AdmissionScopeFacts {
  tenantId: string;
  actorUserId: string;
}

export interface ClaimedStep {
  executionId: string;
  tenantId: string;
  stepExecutionId: string;
  stepLogicalId: string;
  stepType: string;
  attemptId: string;
  attemptNumber: number;
  attemptToken: string;
  leaseExpiresAt: Date;
}
