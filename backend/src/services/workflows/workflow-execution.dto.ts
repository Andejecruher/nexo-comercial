import type { WorkflowExecution, WorkflowStepExecution, WorkflowWait } from '@prisma/client';

/**
 * Phase 2.8D.2 - allowlisted projections.
 *
 * Internal evidence (attempt token, lease, worker id, raw input, request hash,
 * idempotency key) never leaves the server. A foreign execution is simply not
 * found, so a UUID probe cannot distinguish ownership.
 */

export interface WorkflowExecutionDto {
  id: string;
  definitionId: string;
  workflowVersionId: string;
  versionDigest: string;
  principalKind: 'human_initiated';
  triggerIdentity: string;
  correlationId: string;
  status: string;
  stopReason: string | null;
  deadlineAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface WorkflowExecutionStepDto {
  stepId: string;
  type: string;
  status: string;
  attemptCount: number;
  failureCount: number;
  maxAttempts: number;
  blockReason: string | null;
  decision: { branch: 'onTrue' | 'onFalse'; selectedStepId: string; result: boolean } | null;
  outputHash: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * Allowlisted wait projection. Correlation keys, expected schemas, payloads,
 * resource ids and the resuming actor stay server-side.
 */
export interface WorkflowWaitDto {
  id: string;
  stepId: string;
  status: string;
  eventType: string;
  expiresAt: string;
  consumedAt: string | null;
  createdAt: string;
}

export interface WorkflowExecutionResultDto {
  executionId: string;
  status: string;
  result: unknown;
  resultHash: string | null;
  finishedAt: string | null;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function toExecutionDto(execution: WorkflowExecution): WorkflowExecutionDto {
  return {
    id: execution.id,
    definitionId: execution.definitionId,
    workflowVersionId: execution.workflowVersionId,
    versionDigest: execution.versionDigest,
    principalKind: 'human_initiated',
    triggerIdentity: execution.triggerIdentity,
    correlationId: execution.correlationId,
    status: execution.status,
    stopReason: execution.stopReason,
    deadlineAt: iso(execution.deadlineAt),
    startedAt: iso(execution.startedAt),
    finishedAt: iso(execution.finishedAt),
    createdAt: execution.createdAt.toISOString(),
  };
}

export function toStepDto(step: WorkflowStepExecution): WorkflowExecutionStepDto {
  const decision =
    step.decision && typeof step.decision === 'object' && !Array.isArray(step.decision)
      ? (step.decision as unknown as WorkflowExecutionStepDto['decision'])
      : null;
  return {
    stepId: step.stepId,
    type: step.stepType,
    status: step.status,
    attemptCount: step.attemptCount,
    failureCount: step.failureCount,
    maxAttempts: step.maxAttempts,
    blockReason: step.blockReason,
    decision,
    outputHash: step.outputHash,
    startedAt: iso(step.startedAt),
    finishedAt: iso(step.finishedAt),
  };
}

export function toWaitDto(wait: WorkflowWait): WorkflowWaitDto {
  return {
    id: wait.id,
    stepId: wait.stepId,
    status: wait.status,
    eventType: wait.eventType,
    expiresAt: wait.expiresAt.toISOString(),
    consumedAt: iso(wait.consumedAt),
    createdAt: wait.createdAt.toISOString(),
  };
}

export function toResultDto(execution: WorkflowExecution): WorkflowExecutionResultDto {
  return {
    executionId: execution.id,
    status: execution.status,
    result: execution.status === 'succeeded' ? execution.result : null,
    resultHash: execution.status === 'succeeded' ? execution.resultHash : null,
    finishedAt: iso(execution.finishedAt),
  };
}
