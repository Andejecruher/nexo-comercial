import { AppError } from '../../utils/app-error';

/**
 * Phase 2.8D.1 (PRE-4) — closed denial taxonomy for the authenticated
 * execution producer.
 *
 * The internal reason is a closed, stable identifier used for logs and
 * observability. It is NEVER returned to the caller: every reason maps to a
 * small public projection so a denial can never enumerate foreign resources or
 * reveal which control rejected the request.
 *
 * There is no free-form reason anywhere in this module. Adding a value requires
 * an explicit mapping; a missing mapping is a compile-time error.
 */
export const AI_EXECUTION_DENIAL_REASON = {
  /** The global `TENANT_PRIVATE_AI_EXECUTION_ENABLED` kill switch is off. */
  gateDisabled: 'gate_disabled',
  /** The tenant `ai_execution` capability is not enabled. */
  capabilityDisabled: 'capability_disabled',
  /** The actor lacks `tenant.ai.execution` inside the selected tenant. */
  permissionMissing: 'permission_missing',
  /** The access token is not bound to an active session. */
  sessionInvalid: 'session_invalid',
  /** The membership is not active or the tenant is not active. */
  membershipInvalid: 'membership_invalid',
  /** The referenced message/conversation/agent/topic/prompt does not exist. */
  resourceNotFound: 'resource_not_found',
  /** The referenced resource exists but belongs to another tenant. */
  resourceForeign: 'resource_foreign',
  /** The configured agent, line or topic is disabled. */
  agentDisabled: 'agent_disabled',
  /** The live delegation recheck inside the boundary rejected the actor. */
  delegationInvalid: 'delegation_invalid',
  /** The same request identity resolved to incompatible server-side inputs. */
  idempotencyConflict: 'idempotency_conflict',
  /** The execution already reached a terminal state. */
  executionTerminal: 'execution_terminal',
  /** The domain state (bot, handover, conversation status) blocks execution. */
  domainStateIncompatible: 'domain_state_incompatible',
  /** The payload is malformed or carries a forbidden field. */
  invalidRequest: 'invalid_request',
  /** No durable consumer is integrated to execute an admitted run. */
  consumerUnavailable: 'consumer_unavailable',
} as const;

export type AiExecutionDenialReason =
  (typeof AI_EXECUTION_DENIAL_REASON)[keyof typeof AI_EXECUTION_DENIAL_REASON];

interface PublicProjection {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/**
 * Public projection. Foreign and unknown resources are indistinguishable: both
 * return the same opaque 404 so a caller cannot probe another tenant's IDs.
 */
const PROJECTION: Readonly<Record<AiExecutionDenialReason, PublicProjection>> = {
  gate_disabled: {
    status: 403,
    code: 'FEATURE_UNAVAILABLE',
    message: 'AI execution is not available',
  },
  capability_disabled: {
    status: 403,
    code: 'FEATURE_UNAVAILABLE',
    message: 'AI execution is not available',
  },
  permission_missing: {
    status: 403,
    code: 'TENANT_ACCESS_DENIED',
    message: 'Workspace access denied',
  },
  session_invalid: {
    status: 401,
    code: 'SESSION_INVALID',
    message: 'Authentication required',
  },
  membership_invalid: {
    status: 403,
    code: 'TENANT_ACCESS_DENIED',
    message: 'Workspace access denied',
  },
  resource_not_found: {
    status: 404,
    code: 'NOT_FOUND',
    message: 'Execution target not found',
  },
  resource_foreign: {
    status: 404,
    code: 'NOT_FOUND',
    message: 'Execution target not found',
  },
  agent_disabled: {
    status: 404,
    code: 'NOT_FOUND',
    message: 'Execution target not found',
  },
  delegation_invalid: {
    status: 403,
    code: 'TENANT_ACCESS_DENIED',
    message: 'Workspace access denied',
  },
  idempotency_conflict: {
    status: 409,
    code: 'IDEMPOTENCY_CONFLICT',
    message: 'The execution identity conflicts with an existing request',
  },
  execution_terminal: {
    status: 409,
    code: 'EXECUTION_TERMINAL',
    message: 'The execution already finished',
  },
  domain_state_incompatible: {
    status: 409,
    code: 'EXECUTION_STATE_INCOMPATIBLE',
    message: 'The conversation state does not allow this execution',
  },
  invalid_request: {
    status: 400,
    code: 'VALIDATION_ERROR',
    message: 'Invalid execution request',
  },
  consumer_unavailable: {
    status: 503,
    code: 'EXECUTION_CONSUMER_UNAVAILABLE',
    message: 'No durable execution consumer is available',
  },
};

export function publicProjectionFor(reason: AiExecutionDenialReason): PublicProjection {
  return PROJECTION[reason];
}

/**
 * Maps an internal reason to the existing `AppError` contract. The internal
 * reason is deliberately dropped here: it may appear in structured logs, never
 * in the HTTP body.
 */
export function denialError(reason: AiExecutionDenialReason): AppError {
  const projection = PROJECTION[reason];
  return new AppError(projection.message, projection.status, projection.code);
}
