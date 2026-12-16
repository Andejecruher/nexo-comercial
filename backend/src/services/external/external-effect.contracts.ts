import type { CredentialOwner } from '../credentials/credential-ownership';
import type { CredentialLeaseMetadata } from '../credentials/credential-lease';
import type { CredentialPrincipal } from '../credentials/credential-authorization';
import type {
  ResourceBudgetOperation,
  ResourceBudgetUnit,
} from '../budgets/resource-budget.catalog';
import type { ExternalOperationDefinition } from './external-operation.catalog';
import type { PinnedDestination } from './destination.resolver';

/**
 * Phase 2.8F.3 - contracts for the external effect boundary.
 *
 * All failures are closed. `uncertain` is a contained terminal outcome, not an
 * invitation to retry: it never releases the budget hold and is never
 * reconciled automatically in this phase.
 */
export type ExternalEffectErrorCode =
  | 'gate_disabled'
  | 'invalid_request'
  | 'operation_blocked'
  | 'operation_unknown'
  | 'transport_unsupported'
  | 'destination_blocked'
  | 'unauthorized'
  | 'request_rejected'
  | 'credential_unavailable'
  | 'credential_revoked'
  | 'budget_denied'
  | 'idempotency_conflict'
  | 'incompatible_replay'
  | 'in_flight_conflict'
  | 'uncertain_conflict'
  | 'fencing_rejected'
  | 'effect_not_owned'
  | 'approval_required'
  | 'approval_rejected'
  | 'settlement_failed'
  | 'cancelled';

export class ExternalEffectError extends Error {
  constructor(
    readonly code: ExternalEffectErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ExternalEffectError';
  }
}

export type ExternalEffectKind =
  | 'workflow_step_effect'
  | 'ai_tool_call'
  | 'quotation_request'
  | 'outbox_event'
  /**
   * Phase 2.8F.5.4.1 - a StructuredExtractionJob is an authorized effect
   * aggregate. Its ownership is proven by a composite foreign key in
   * PostgreSQL, not by a polymorphic reference without integrity.
   */
  | 'structured_extraction_job';

/**
 * Measured provider usage. Integer counts only. `cachedInputTokens` and
 * `reasoningTokens` are breakdown metadata: they are already included in the
 * input/output totals and must never be added again.
 */
export interface ExternalEffectUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly requests?: number;
  readonly cachedInputTokens?: number;
  readonly reasoningTokens?: number;
}

/**
 * `undefined` means "not applicable to this operation" and preserves the
 * legacy hold settlement. `'unknown'` means "the operation is metered but the
 * provider did not report usage": affected dimensions stay uncertain.
 */
export type ExternalEffectUsageResult = ExternalEffectUsage | 'unknown' | undefined;

export type ExternalEffectUsageMeter = (input: {
  readonly definition: ExternalOperationDefinition;
  readonly response: ExternalTransportResponse;
  readonly output: Readonly<Record<string, unknown>> | undefined;
}) => ExternalEffectUsageResult;

/** Server-side planner for the exact units of one request. Never caller data. */
export type ExternalBudgetPlanner = (input: {
  readonly definition: ExternalOperationDefinition;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly requestBytes: number;
}) => readonly import('./external-operation.catalog').ExternalBudgetUnitPlan[];

export type ExternalEffectTerminalStatus = 'confirmed' | 'failed' | 'uncertain' | 'denied';
export type ExternalEffectBindingStatus =
  | 'authorized'
  | 'in_flight'
  | ExternalEffectTerminalStatus;

export type ExternalEffectEvidenceKind =
  | 'authorized'
  | 'dispatched'
  | 'revalidated'
  | 'response'
  | 'denied'
  | 'contained';

/** Authorization port. Implementations combine capability, RBAC and ownership. */
export interface ExternalEffectAuthorizationPort {
  authorize(input: {
    readonly tenantId: string;
    readonly principal: CredentialPrincipal;
    readonly operation: ExternalOperationDefinition;
    readonly correlationId: string;
  }): Promise<{ readonly authorized: boolean; readonly reason?: string }>;
}

/** Fail-closed default: no external effect is authorized without a real port. */
export const DENY_ALL_EXTERNAL_EFFECT_AUTHORIZATION: ExternalEffectAuthorizationPort =
  Object.freeze({
    authorize(): Promise<{ authorized: boolean; reason: string }> {
      return Promise.resolve({ authorized: false, reason: 'no_authorization_port_configured' });
    },
  });

/**
 * Approval precondition port. It only answers whether one approval is usable
 * for one concrete execution; it never grants a capability or a permission.
 */
export interface ExternalEffectApprovalPort {
  validateForExecution(input: {
    readonly tenantId: string;
    readonly approvalId: string;
    readonly effectKind: ExternalEffectKind;
    readonly effectId: string;
    readonly providerId: string;
    readonly operation: string;
    readonly requestHash: string;
    readonly inputDigest: string;
    readonly principalKind: string;
    readonly principalId: string;
  }): Promise<{ readonly valid: boolean; readonly reason?: string }>;
}

/** Fail-closed default: no approval is usable without a real port. */
export const DENY_ALL_EXTERNAL_EFFECT_APPROVALS: ExternalEffectApprovalPort = Object.freeze({
  validateForExecution(): Promise<{ valid: boolean; reason: string }> {
    return Promise.resolve({ valid: false, reason: 'no_approval_port_configured' });
  },
});

/** Input to the controlled transport. Built only from catalogue + pinning. */
export interface ExternalTransportRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly hostname: string;
  readonly port: number;
  readonly pinnedAddress: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Cooperative cancellation of the local transport only. */
  readonly signal?: AbortSignal;
}

export interface ExternalTransportResponse {
  readonly status: number;
  readonly contentType: string;
  /** Decoded UTF-8 body; the transport refuses compressed bodies. */
  readonly body: string;
  readonly bytes: number;
  /**
   * Bounded provider request id (for example `x-request-id`), never the whole
   * header map. Optional: a transport may have no such evidence.
   */
  readonly requestId?: string;
}

export interface ExternalEffectTransport {
  send(request: ExternalTransportRequest): Promise<ExternalTransportResponse>;
}

/** Where the transport authenticates; kept inside `lease.use` only. */
export interface ExternalTransportCredential {
  readonly scheme: 'bearer' | 'api_key_header';
  readonly headerName: string | null;
  readonly secret: string;
}

export interface ResolvedCredentialMetadata {
  readonly referenceId: string;
  readonly version: number;
  readonly providerId: string;
  readonly purpose: string;
  readonly expiresAt: Date;
}

export interface ExternalEffectCredentialPort {
  resolve(input: {
    readonly operation: import('../credentials/credential-catalog').CredentialOperation;
    readonly owner: CredentialOwner;
    readonly principal: CredentialPrincipal;
    readonly correlationId: string;
    readonly bypassCache?: boolean;
    readonly deadlineMs?: number;
  }): Promise<{
    readonly metadata: CredentialLeaseMetadata;
    use<T>(fn: (secret: string) => Promise<T>): Promise<T>;
    dispose(): void;
  }>;
}

export interface ExternalEffectBudgetPort {
  reserve(input: {
    tenantId: string;
    providerId: string;
    operation: ResourceBudgetOperation;
    logicalRequestId: string;
    attemptOrdinal: number;
    requestHash: string;
    deadlineAt: Date;
    units: readonly { unit: ResourceBudgetUnit; quantity: number }[];
    actor: string;
    correlationId: string;
    evidence: Record<string, unknown>;
  }): Promise<{ reservationIds: string[]; replayed: boolean }>;
  settle(input: {
    tenantId: string;
    reservationId: string;
    outcome: 'settled' | 'released' | 'uncertain';
    confirmedQuantity?: number;
    actor: string;
    reason: string;
    evidence: Record<string, unknown>;
  }): Promise<{ status: string; replayed: boolean }>;
  /**
   * Phase 2.8F.5.4.1 - all-or-nothing settlement of the reservations of ONE
   * attempt. Optional for compatibility: a port without it can only settle
   * dimension by dimension, and the caller must not claim atomicity.
   */
  settleBatch?(input: {
    tenantId: string;
    actor: string;
    entries: readonly {
      reservationId: string;
      outcome: 'settled' | 'released' | 'uncertain';
      confirmedQuantity?: number;
      reason: string;
      evidence: Record<string, unknown>;
    }[];
  }): Promise<{ replayed: boolean }>;
}

export interface ExecuteExternalEffectInput {
  readonly tenantId: string;
  readonly principal: CredentialPrincipal;
  /** Server-derived credential owner. Model input never reaches this field. */
  readonly credentialOwner: CredentialOwner;
  readonly effect: { readonly kind: ExternalEffectKind; readonly id: string };
  /** Closed operation name from the catalogue; not a URL, host or provider. */
  readonly operation: string;
  /** Untrusted untrusted payload (model or caller). Validated before use. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attemptOrdinal: number;
  readonly correlationId: string;
  /** Absolute attempt deadline; bounded by the gateway hold window when absent. */
  readonly deadlineAt?: Date;
  /** Cooperative cancellation; it never claims to undo provider-side work. */
  readonly signal?: AbortSignal;
  /**
   * Runs after the durable binding is in_flight and before transport. It lets
   * the caller persist its own attempt receipt. If it throws, no call is made.
   */
  readonly onDispatched?: (bindingId: string) => Promise<void>;
  /** Required for `provider_key`; ignored for other idempotency modes. */
  readonly explicitIdempotencyKey?: string;
  /**
   * Approval decision to consume under the invocation fence. Required by the
   * closed production catalogue (every operation requires human approval).
   */
  readonly approvalId?: string;
}

export type ExternalEffectExecuteResult =
  | {
      readonly status: 'confirmed';
      readonly bindingId: string;
      readonly replayed: boolean;
      /** Present only when this call produced the validated result. */
      readonly output?: Record<string, unknown>;
      readonly strippedAuthorityFields: boolean;
      /** Measured usage when a meter was configured for this operation. */
      readonly usage?: ExternalEffectUsage;
      readonly providerResponseId?: string;
      readonly providerRequestId?: string;
    }
  | {
      readonly status: 'failed';
      readonly bindingId: string;
      readonly replayed: boolean;
      readonly errorCode: string;
    }
  | {
      readonly status: 'uncertain';
      readonly bindingId: string;
      readonly replayed: boolean;
      readonly errorCode: string;
    };

export interface OpenDispatchCommand {
  readonly tenantId: string;
  readonly effectKind: ExternalEffectKind;
  readonly effectId: string;
  readonly providerId: string;
  readonly operation: string;
  readonly credentialReferenceId: string;
  readonly credentialVersion: number;
  readonly attemptToken: string;
  readonly attemptOrdinal: number;
  readonly idempotencyMode: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly intentSnapshot: Readonly<Record<string, unknown>>;
  readonly principalKind: string;
  readonly principalId: string;
  readonly correlationId: string;
  readonly actor: string;
  readonly reservations: readonly { readonly reservationId: string; readonly unit: string }[];
  /** Consumed inside the same transaction that opens the dispatch. */
  readonly approvalId?: string;
  readonly approvalRequestHash?: string;
  readonly approvalInputDigest?: string;
}

export interface ExternalEffectBindingPort {
  openDispatch(
    input: OpenDispatchCommand,
  ): Promise<
    | { readonly kind: 'dispatched'; readonly bindingId: string }
    | { readonly kind: 'existing'; readonly record: OpenBindingRecord }
  >;
  completeInFlight(input: {
    readonly tenantId: string;
    readonly bindingId: string;
    readonly attemptToken: string;
    readonly status: 'confirmed' | 'failed' | 'uncertain';
    readonly errorCode?: string;
    readonly resultHash?: string;
    readonly httpStatus?: number;
    readonly responseBytes?: number;
    readonly actor: string;
    readonly detail?: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly applied: boolean }>;
}

export interface OpenBindingRecord {
  readonly bindingId: string;
  readonly tenantId: string;
  readonly effectKind: ExternalEffectKind;
  readonly effectId: string;
  readonly providerId: string;
  readonly operation: string;
  readonly credentialReferenceId: string;
  readonly credentialVersion: number;
  readonly attemptToken: string;
  readonly attemptOrdinal: number;
  readonly idempotencyMode: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly status: ExternalEffectBindingStatus;
  readonly resultHash: string | null;
  readonly errorCode: string | null;
}

export interface PinnedDestinationSnapshot {
  readonly destination: PinnedDestination;
  readonly definition: ExternalOperationDefinition;
}
