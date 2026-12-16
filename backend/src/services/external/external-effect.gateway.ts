import { createHash, randomUUID } from 'node:crypto';
import { env } from '../../config/env.config';
import { CredentialResolutionError } from '../credentials/credential-errors';
import { ResourceBudgetError } from '../budgets/resource-budget.service';
import {
  ExternalEffectError,
  type ExecuteExternalEffectInput,
  type ExternalEffectApprovalPort,
  DENY_ALL_EXTERNAL_EFFECT_APPROVALS,
  type ExternalEffectAuthorizationPort,
  type ExternalEffectBindingPort,
  type ExternalEffectBudgetPort,
  type ExternalEffectCredentialPort,
  type ExternalEffectExecuteResult,
  type ExternalEffectTransport,
  type ExternalEffectUsage,
  type ExternalEffectUsageMeter,
  type ExternalEffectUsageResult,
  type ExternalBudgetPlanner,
  type ExternalTransportRequest,
  type ExternalTransportResponse,
  type OpenBindingRecord,
} from './external-effect.contracts';
import type {
  ExternalOperationCatalog,
  ExternalOperationDefinition,
} from './external-operation.catalog';
import {
  DEFAULT_DNS_LOOKUP,
  DestinationPolicyError,
  resolveAndPinDestination,
  type DnsLookup,
  type PinnedDestination,
} from './destination.resolver';
import {
  RequestPolicyError,
  buildControlledRequestBody,
  canonicalizeJson,
  assertControlledHeaders,
} from './external-transport.policy';
import {
  OutputPolicyError,
  parseUntrustedJson,
  validateProviderOutput,
} from './external-output.guard';
import { ExternalTransportError } from './controlled-https.transport';
import {
  approvalPolicyFor,
  computeExternalOperationIdentity,
} from './external-approval-reconciliation.policy';

/**
 * Phase 2.8F.3 - external effect authorization gateway.
 *
 * This is the single boundary through which a catalogued external operation
 * may reach a provider. It enforces, in order:
 *
 *   1. the global kill switch (default off);
 *   2. a closed operation catalogue lookup (every production entry is blocked);
 *   3. capability + RBAC authorization through an explicit port;
 *   4. request policy (no authority fields, bounded size) from the caller's
 *      untrusted payload;
 *   5. server-resolved, resolve-and-pinned destination (SSRF / rebinding);
 *   6. mandatory credential resolution through the 2.8F.1 resolver;
 *   7. a durable budget hold reserved BEFORE any dispatch (2.8F.2);
 *   8. a durable effect binding committed as `in_flight` before the call;
 *   9. final revalidation of authorization and credential version/fence before
 *      the secret is used;
 *  10. controlled transport (no redirects, pinned lookup, bounded);
 *  11. closed output schema validation with authority-field stripping;
 *  12. fenced terminal completion and budget settlement, with `uncertain` kept
 *      as a contained terminal state (hold retained, never retried here).
 */
const IDENTITY_RE = /^[A-Za-z0-9._:@-]{1,160}$/;
const CORRELATION_RE = /^[A-Za-z0-9._:@-]{1,128}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:@-]{8,160}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUDGET_HOLD_WINDOW_MS = 60_000;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface ExternalEffectGatewayDeps {
  readonly repository: ExternalEffectBindingPort;
  readonly catalog: ExternalOperationCatalog;
  readonly credentials: ExternalEffectCredentialPort;
  readonly budgets: ExternalEffectBudgetPort;
  readonly authorization: ExternalEffectAuthorizationPort;
  readonly transport: ExternalEffectTransport;
  /** Approval precondition; fail-closed when omitted. */
  readonly approvals?: ExternalEffectApprovalPort;
  /**
   * Server-side planner for the exact budget units of one request. When
   * omitted, the static catalogue plan is used (legacy behavior).
   */
  readonly budgetPlanner?: ExternalBudgetPlanner;
  /**
   * Measured-usage meter. When configured, a confirmed result is settled with
   * the provider-reported quantities instead of the full hold; a missing
   * report keeps the affected dimensions uncertain.
   */
  readonly usageMeter?: ExternalEffectUsageMeter;
  /**
   * Bounded projection of a raw provider envelope into the closed output
   * schema. It only selects known fields; the rest of the envelope is dropped
   * before validation. When omitted the raw object is validated.
   */
  readonly responseProjector?: (
    definition: ExternalOperationDefinition,
    raw: Readonly<Record<string, unknown>>,
  ) => Record<string, unknown>;
  readonly dnsLookup?: DnsLookup;
  /**
   * Test seam for the pinned destination resolution. Production never sets it
   * and always uses the SSRF-checking resolver below. It does not widen the
   * production address allowlist.
   */
  readonly resolveDestination?: (
    url: string,
    lookup: DnsLookup,
  ) => Promise<PinnedDestination>;
  readonly externalEffectsEnabled?: () => boolean;
  readonly now?: () => Date;
  readonly newAttemptToken?: () => string;
}

interface ReservationHold {
  readonly reservationId: string;
  readonly unit: string;
  readonly quantity: number;
}

export class ExternalEffectGateway {
  private readonly dnsLookup: DnsLookup;
  private readonly isEnabled: () => boolean;
  private readonly now: () => Date;
  private readonly newAttemptToken: () => string;
  private readonly approvals: ExternalEffectApprovalPort;
  private readonly budgetPlanner: ExternalBudgetPlanner | undefined;
  private readonly usageMeter: ExternalEffectUsageMeter | undefined;
  private readonly responseProjector:
    | ExternalEffectGatewayDeps['responseProjector']
    | undefined;

  constructor(private readonly deps: ExternalEffectGatewayDeps) {
    this.budgetPlanner = deps.budgetPlanner;
    this.usageMeter = deps.usageMeter;
    this.responseProjector = deps.responseProjector;
    this.dnsLookup = deps.dnsLookup ?? DEFAULT_DNS_LOOKUP;
    this.isEnabled = deps.externalEffectsEnabled ?? (() => env.EXTERNAL_EFFECTS_ENABLED);
    this.now = deps.now ?? (() => new Date());
    this.newAttemptToken = deps.newAttemptToken ?? (() => randomUUID());
    this.approvals = deps.approvals ?? DENY_ALL_EXTERNAL_EFFECT_APPROVALS;
  }

  async execute(input: ExecuteExternalEffectInput): Promise<ExternalEffectExecuteResult> {
    // 1. Global kill switch.
    if (!this.isEnabled()) {
      throw new ExternalEffectError('gate_disabled', 'External effects are disabled');
    }
    if (input.signal?.aborted) {
      throw new ExternalEffectError('cancelled', 'The attempt was cancelled before dispatch');
    }

    this.validateInput(input);

    // 2. Closed catalogue lookup. The caller never selects a provider.
    const definition = this.deps.catalog.findByOperation(input.operation);
    if (!definition) {
      throw new ExternalEffectError('operation_unknown', 'Unknown external operation');
    }
    if (definition.availability !== 'enabled') {
      throw new ExternalEffectError('operation_blocked', 'External operation is blocked');
    }
    const destination = definition.destination;
    const outputSchema = definition.outputSchema;
    if (
      definition.transportProfile !== 'https_json' ||
      !destination ||
      !outputSchema ||
      (destination.authScheme === 'api_key_header' &&
        !['x-api-key', 'authorization'].includes((destination.authHeaderName ?? '').toLowerCase()))
    ) {
      throw new ExternalEffectError(
        'transport_unsupported',
        'External operation has no controlled transport configured',
      );
    }

    // 3. Authorization (capability + RBAC + ownership).
    const decision = await this.deps.authorization.authorize({
      tenantId: input.tenantId,
      principal: input.principal,
      operation: definition,
      correlationId: input.correlationId,
    });
    if (!decision.authorized) {
      throw new ExternalEffectError('unauthorized', 'External operation is not authorized', {
        reason: decision.reason ?? 'denied',
      });
    }

    // 4. Request policy from the untrusted payload.
    let body: string;
    try {
      ({ body } = buildControlledRequestBody(input.payload, destination, {
        ...(definition.maxPayloadDepth === undefined
          ? {}
          : { maxDepth: definition.maxPayloadDepth }),
      }));
    } catch (error) {
      if (error instanceof RequestPolicyError) {
        throw new ExternalEffectError('request_rejected', error.message, { reason: error.code });
      }
      throw error;
    }

    // 5. Server-resolved destination, pinned before spending anything.
    let pinned: PinnedDestination;
    try {
      pinned = await (this.deps.resolveDestination ?? resolveAndPinDestination)(
        destination.url,
        this.dnsLookup,
      );
    } catch (error) {
      if (error instanceof DestinationPolicyError) {
        throw new ExternalEffectError('destination_blocked', error.message, {
          reason: error.code,
        });
      }
      throw error;
    }

    // 6. Identity: idempotency key, attempt token and request hash.
    const attemptToken = this.newAttemptToken();
    const idempotencyKey = this.deriveIdempotencyKey(definition, input, attemptToken);
    const requestHash = sha256(
      canonicalizeJson({
        providerId: definition.providerId,
        operation: definition.operation,
        method: destination.method,
        url: destination.url,
        body: destination.method === 'GET' ? null : body,
      }),
    );
    const operationIdentity = computeExternalOperationIdentity({
      tenantId: input.tenantId,
      effectKind: input.effect.kind,
      effectId: input.effect.id,
      providerId: definition.providerId,
      operation: definition.operation,
      providerPolicyVersion: this.approvalPolicyVersionFor(definition),
      payload: input.payload,
    });

    // 7. Human approval precondition, before spending anything. The approval
    // is consumed later inside the dispatch transaction; this check only
    // proves the exact approved input is still valid.
    const approvalId = await this.requireApproval(
      input,
      definition,
      operationIdentity.requestHash,
      operationIdentity.inputDigest,
    );

    // 8. Mandatory credential resolution (intent snapshot).
    const intentLease = await this.resolveCredentialOrThrow(input, definition, destination, false);
    try {
      this.assertLeaseMatches(intentLease.metadata, definition);

      // 9. Durable budget hold BEFORE dispatch.
      const deadlineAt =
        input.deadlineAt instanceof Date && input.deadlineAt.getTime() > this.now().getTime()
          ? new Date(
              Math.min(
                input.deadlineAt.getTime(),
                this.now().getTime() + BUDGET_HOLD_WINDOW_MS,
              ),
            )
          : new Date(this.now().getTime() + BUDGET_HOLD_WINDOW_MS);
      const reserved = await this.reserveBudgetOrThrow(
        input,
        definition,
        idempotencyKey,
        requestHash,
        deadlineAt,
        Buffer.byteLength(body, 'utf8'),
      );
      const holds = reserved.holds;

      // 10. Durable effect binding committed as in_flight before the call.
      const opened = await this.openDispatchOrThrow(
        input,
        definition,
        pinned,
        intentLease.metadata,
        {
          attemptToken,
          attemptOrdinal: input.attemptOrdinal,
          idempotencyKey,
          requestHash,
          body,
          holds,
          ...(approvalId
            ? {
                approvalId,
                approvalRequestHash: operationIdentity.requestHash,
                approvalInputDigest: operationIdentity.inputDigest,
              }
            : {}),
        },
      );

      if (opened.kind === 'existing') {
        intentLease.dispose();
        // A replay with a different attempt ordinal may have reserved a new
        // hold before the identity conflict was detected. It is released here
        // because the provider call it would authorize never happens.
        if (!reserved.replayed) {
          await this.releaseBudgetBestEffort(input, holds, 'replayed_effect_not_dispatched');
        }
        return this.replayResult(opened.record, input, definition, requestHash);
      }

      if (input.onDispatched) {
        try {
          await input.onDispatched(opened.bindingId);
        } catch {
          // The durable intent exists, but the caller's receipt could not be
          // persisted. Do not invoke the provider.
          return this.finishWithoutCall(input, opened.bindingId, attemptToken, holds, {
            status: 'failed',
            errorCode: 'attempt_receipt_failed',
          });
        }
      }

      // 11. Final revalidation immediately before use: authorization and the
      // exact active credential version.
      const reDecision = await this.deps.authorization.authorize({
        tenantId: input.tenantId,
        principal: input.principal,
        operation: definition,
        correlationId: input.correlationId,
      });
      if (!reDecision.authorized) {
        intentLease.dispose();
        return this.finishWithoutCall(input, opened.bindingId, attemptToken, holds, {
          status: 'failed',
          errorCode: 'authorization_revoked',
        });
      }

      const liveLease = await this.resolveCredentialForRevalidation(
        input,
        definition,
        destination,
      );
      if (
        !liveLease ||
        liveLease.metadata.referenceId !== intentLease.metadata.referenceId ||
        liveLease.metadata.version !== intentLease.metadata.version
      ) {
        liveLease?.dispose();
        intentLease.dispose();
        return this.finishWithoutCall(input, opened.bindingId, attemptToken, holds, {
          status: 'failed',
          errorCode: 'credential_revoked',
        });
      }
      intentLease.dispose();

      // 12. Controlled transport with the single credential use.
      let response: Awaited<ReturnType<ExternalEffectTransport['send']>> | undefined;
      let transportError: unknown;
      try {
        response = await liveLease.use((secret) => {
          const headers: Record<string, string> = {
            'content-type': 'application/json',
            accept: 'application/json',
          };
          if (destination.authScheme === 'bearer') {
            headers.authorization = `Bearer ${secret}`;
          } else {
            headers[(destination.authHeaderName ?? 'x-api-key').toLowerCase()] = secret;
          }
          assertControlledHeaders(headers);
          const request: ExternalTransportRequest = {
            method: destination.method,
            url: destination.url,
            hostname: pinned.hostname,
            port: pinned.port,
            pinnedAddress: pinned.pinnedAddress,
            headers,
            body: destination.method === 'GET' ? undefined : body,
            timeoutMs: destination.timeoutMs,
            maxResponseBytes: destination.maxResponseBytes,
            ...(input.signal ? { signal: input.signal } : {}),
          };
          return this.deps.transport.send(request);
        });
      } catch (error) {
        transportError = error;
      } finally {
        liveLease.dispose();
      }

      // 13. Classify the outcome and settle under the attempt fence.
      if (transportError instanceof RequestPolicyError) {
        // A credential header failed the closed header policy: nothing was sent.
        return this.finishWithOutcome(
          input,
          opened.bindingId,
          attemptToken,
          holds,
          'failed',
          'credential_header_rejected',
          { transportRejected: true },
        );
      }
      if (!response) {
        return this.finishWithOutcome(
          input,
          opened.bindingId,
          attemptToken,
          holds,
          'uncertain',
          transportErrorCode(transportError),
          { transportRejected: true },
          this.usageMeter ? 'unknown' : undefined,
        );
      }

      const status = response.status;
      if (status < 200 || status >= 300) {
        if (status === 408 || status === 429 || status >= 500) {
          return this.finishWithOutcome(
            input,
            opened.bindingId,
            attemptToken,
            holds,
            'uncertain',
            `http_${status}`,
            { httpStatus: status, responseBytes: response.bytes },
            this.usageMeter ? 'unknown' : undefined,
          );
        }
        return this.finishWithOutcome(
          input,
          opened.bindingId,
          attemptToken,
          holds,
          'failed',
          `http_${status}`,
          { httpStatus: status, responseBytes: response.bytes },
        );
      }

      let parsed: Record<string, unknown> | undefined;
      let validated: ReturnType<typeof validateProviderOutput>;
      let measured: ExternalEffectUsageResult = undefined;
      try {
        parsed = parseUntrustedJson(response.body);
        // The meter reads the RAW envelope: usage evidence survives a
        // semantically rejected result. Breakdown subtotals are recorded, not
        // added to the totals.
        measured = this.measureUsage(definition, response, undefined);
        const projected = this.responseProjector
          ? this.responseProjector(definition, parsed)
          : parsed;
        validated = validateProviderOutput(projected, outputSchema);
      } catch (error) {
        const reason = error instanceof OutputPolicyError ? error.code : 'invalid_response';
        measured ??= this.measureUsage(definition, response, parsed);
        return this.finishWithOutcome(
          input,
          opened.bindingId,
          attemptToken,
          holds,
          'uncertain',
          reason,
          { httpStatus: status, responseBytes: response.bytes },
          measured,
        );
      }

      const resultHash = sha256(canonicalizeJson(validated.value));
      const completed = await this.deps.repository.completeInFlight({
        tenantId: input.tenantId,
        bindingId: opened.bindingId,
        attemptToken,
        status: 'confirmed',
        resultHash,
        httpStatus: status,
        responseBytes: response.bytes,
        actor: input.principal.id,
        detail: {
          strippedAuthorityFields: validated.strippedAuthorityFields,
          responseBytes: response.bytes,
          ...(response.requestId ? { providerRequestId: response.requestId } : {}),
          ...(measured && measured !== 'unknown' ? { measuredUsage: measured } : {}),
        },
      });
      if (!completed.applied) {
        throw new ExternalEffectError(
          'fencing_rejected',
          'Attempt token is stale; the effect outcome was not recorded',
          { bindingId: opened.bindingId },
        );
      }
      await this.settleBudget(input, holds, 'settled', 'effect_confirmed', measured);
      return {
        status: 'confirmed',
        bindingId: opened.bindingId,
        replayed: false,
        output: validated.value,
        strippedAuthorityFields: validated.strippedAuthorityFields,
        ...(measured && measured !== 'unknown' ? { usage: measured } : {}),
        ...(response.requestId ? { providerRequestId: response.requestId } : {}),
      };
    } finally {
      intentLease.dispose();
    }
  }

  private approvalPolicyVersionFor(definition: ExternalOperationDefinition): number {
    return approvalPolicyFor(definition.providerId, definition.operation)?.providerPolicyVersion ?? 1;
  }

  /**
   * Requires and pre-validates the approval of the exact operation. The
   * approval never replaces authorization: every other control still runs.
   */
  private async requireApproval(
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    requestHash: string,
    inputDigest: string,
  ): Promise<string | undefined> {
    if (!definition.requiresHumanApproval) return undefined;
    if (!input.approvalId) {
      throw new ExternalEffectError(
        'approval_required',
        'This external operation requires a human approval',
      );
    }
    const decision = await this.approvals.validateForExecution({
      tenantId: input.tenantId,
      approvalId: input.approvalId,
      effectKind: input.effect.kind,
      effectId: input.effect.id,
      providerId: definition.providerId,
      operation: definition.operation,
      requestHash,
      inputDigest,
      principalKind: input.principal.kind,
      principalId: input.principal.id,
    });
    if (!decision.valid) {
      throw new ExternalEffectError('approval_rejected', 'The approval is not usable', {
        reason: decision.reason ?? 'denied',
      });
    }
    return input.approvalId;
  }

  private validateInput(input: ExecuteExternalEffectInput): void {
    if (!input.tenantId || !input.effect.id || !IDENTITY_RE.test(input.effect.id)) {
      throw new ExternalEffectError(
        'invalid_request',
        'A valid tenant and effect identity are required',
      );
    }
    // A structured extraction effect is a UUID job id; the durable binding
    // additionally proves tenant ownership with a composite foreign key.
    if (input.effect.kind === 'structured_extraction_job' && !UUID_RE.test(input.effect.id)) {
      throw new ExternalEffectError(
        'invalid_request',
        'A structured extraction effect id must be a UUID',
      );
    }
    if (!Number.isSafeInteger(input.attemptOrdinal) || input.attemptOrdinal < 1) {
      throw new ExternalEffectError('invalid_request', 'attemptOrdinal must be a positive integer');
    }
    if (!CORRELATION_RE.test(input.correlationId)) {
      throw new ExternalEffectError('invalid_request', 'A bounded correlationId is required');
    }
    if (!input.principal?.id || !IDENTITY_RE.test(input.principal.id)) {
      throw new ExternalEffectError('invalid_request', 'A valid principal is required');
    }
    if (
      input.credentialOwner.scope !== 'platform' &&
      input.credentialOwner.tenantId !== input.tenantId
    ) {
      throw new ExternalEffectError('invalid_request', 'Credential owner must belong to the tenant');
    }
    if (input.approvalId !== undefined && !UUID_RE.test(input.approvalId)) {
      throw new ExternalEffectError('invalid_request', 'approvalId must be a UUID');
    }
    if (
      input.deadlineAt !== undefined &&
      (!(input.deadlineAt instanceof Date) || Number.isNaN(input.deadlineAt.getTime()))
    ) {
      throw new ExternalEffectError('invalid_request', 'deadlineAt must be a valid date');
    }
    if (
      input.payload === null ||
      typeof input.payload !== 'object' ||
      Array.isArray(input.payload)
    ) {
      throw new ExternalEffectError('invalid_request', 'Payload must be an object');
    }
  }

  private deriveIdempotencyKey(
    definition: ExternalOperationDefinition,
    input: ExecuteExternalEffectInput,
    attemptToken: string,
  ): string {
    switch (definition.idempotencyMode) {
      case 'provider_key': {
        const key = input.explicitIdempotencyKey;
        if (!key || !IDEMPOTENCY_KEY_RE.test(key)) {
          throw new ExternalEffectError(
            'invalid_request',
            'provider_key operations require a bounded stable idempotency key',
          );
        }
        return key;
      }
      case 'provider_natural':
      case 'provider_status_query':
        return sha256(`${input.effect.kind}:${input.effect.id}:${input.attemptOrdinal}`);
      case 'none':
        return `attempt:${attemptToken}`;
      default:
        throw new ExternalEffectError('operation_blocked', 'Unsupported idempotency declaration');
    }
  }

  private async resolveCredentialOrThrow(
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    destination: NonNullable<ExternalOperationDefinition['destination']>,
    bypassCache: boolean,
  ) {
    try {
      return await this.deps.credentials.resolve({
        operation: definition.credentialOperation,
        owner: input.credentialOwner,
        principal: input.principal,
        correlationId: input.correlationId,
        bypassCache,
        deadlineMs: destination.timeoutMs,
      });
    } catch (error) {
      if (error instanceof CredentialResolutionError) {
        throw new ExternalEffectError('credential_unavailable', 'Credential could not be resolved', {
          reason: error.reason,
        });
      }
      throw error;
    }
  }

  private async resolveCredentialForRevalidation(
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    destination: NonNullable<ExternalOperationDefinition['destination']>,
  ) {
    let lease: Awaited<ReturnType<ExternalEffectCredentialPort['resolve']>>;
    try {
      lease = await this.deps.credentials.resolve({
        operation: definition.credentialOperation,
        owner: input.credentialOwner,
        principal: input.principal,
        correlationId: input.correlationId,
        bypassCache: true,
        deadlineMs: destination.timeoutMs,
      });
    } catch (error) {
      if (error instanceof CredentialResolutionError) return null;
      throw error;
    }
    try {
      this.assertLeaseMatches(lease.metadata, definition);
    } catch (error) {
      lease.dispose();
      throw error;
    }
    return lease;
  }

  private assertLeaseMatches(
    metadata: { providerId: string; purpose: string; version: number; referenceId: string },
    definition: ExternalOperationDefinition,
  ): void {
    if (
      metadata.providerId !== definition.providerId ||
      metadata.purpose !== definition.purpose ||
      !metadata.referenceId ||
      !Number.isInteger(metadata.version) ||
      metadata.version < 1
    ) {
      throw new ExternalEffectError(
        'credential_unavailable',
        'Resolved credential does not match the catalogued operation',
      );
    }
  }

  /**
   * Exact units for the request that will be sent. A planner may not invent a
   * unit the operation does not declare, and every quantity is a positive
   * safe integer (input/output token holds are estimates, never measurements).
   */
  private planBudget(
    definition: ExternalOperationDefinition,
    payload: Readonly<Record<string, unknown>>,
    requestBytes: number,
  ): readonly { readonly unit: import('../budgets/resource-budget.catalog').ResourceBudgetUnit; readonly quantity: number }[] {
    const declared = new Set(definition.budget.map((plan) => plan.unit));
    const plan = this.budgetPlanner
      ? this.budgetPlanner({ definition, payload, requestBytes })
      : definition.budget;
    if (plan.length === 0) {
      throw new ExternalEffectError('budget_denied', 'The budget plan is empty');
    }
    const seen = new Set<string>();
    for (const entry of plan) {
      if (!declared.has(entry.unit) || seen.has(entry.unit)) {
        throw new ExternalEffectError(
          'budget_denied',
          'The budget plan contains an undeclared or duplicate unit',
        );
      }
      if (!Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) {
        throw new ExternalEffectError('budget_denied', 'The budget plan quantity is invalid');
      }
      seen.add(entry.unit);
    }
    return plan;
  }

  private async reserveBudgetOrThrow(
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    idempotencyKey: string,
    requestHash: string,
    deadlineAt: Date,
    requestBytes: number,
  ): Promise<{ readonly holds: readonly ReservationHold[]; readonly replayed: boolean }> {
    const planned = this.planBudget(definition, input.payload, requestBytes);
    try {
      const reserved = await this.deps.budgets.reserve({
        tenantId: input.tenantId,
        providerId: definition.providerId,
        operation: definition.budgetOperation,
        logicalRequestId: idempotencyKey,
        attemptOrdinal: input.attemptOrdinal,
        requestHash,
        deadlineAt,
        units: planned.map((plan) => ({ unit: plan.unit, quantity: plan.quantity })),
        actor: input.principal.id,
        correlationId: input.correlationId,
        evidence: {
          externalOperation: definition.operation,
          evidenceKind: 'external_effect_intent',
        },
      });
      if (reserved.reservationIds.length !== planned.length) {
        throw new ExternalEffectError('budget_denied', 'Incomplete budget hold');
      }
      return {
        holds: planned.map((plan, index) => ({
          reservationId: reserved.reservationIds[index]!,
          unit: plan.unit,
          quantity: plan.quantity,
        })),
        replayed: reserved.replayed,
      };
    } catch (error) {
      if (error instanceof ResourceBudgetError) {
        if (error.code === 'incompatible_replay') {
          throw new ExternalEffectError(
            'incompatible_replay',
            'A budget hold exists for this identity with different request evidence',
            { reason: error.code },
          );
        }
        throw new ExternalEffectError('budget_denied', 'Resource budget denied the operation', {
          reason: error.code,
        });
      }
      throw error;
    }
  }

  private async openDispatchOrThrow(
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    pinned: PinnedDestination,
    credential: { referenceId: string; version: number },
    identity: {
      attemptToken: string;
      attemptOrdinal: number;
      idempotencyKey: string;
      requestHash: string;
      body: string;
      holds: readonly ReservationHold[];
      approvalId?: string;
      approvalRequestHash?: string;
      approvalInputDigest?: string;
    },
  ): Promise<
    | { readonly kind: 'dispatched'; readonly bindingId: string }
    | { readonly kind: 'existing'; readonly record: OpenBindingRecord }
  > {
    const destination = definition.destination!;
    const snapshot = {
      providerId: definition.providerId,
      operation: definition.operation,
      purpose: definition.purpose,
      credentialOperation: definition.credentialOperation,
      budgetOperation: definition.budgetOperation,
      transportProfile: definition.transportProfile,
      method: destination.method,
      url: destination.url,
      hostname: pinned.hostname,
      port: pinned.port,
      pinnedAddress: pinned.pinnedAddress,
      resolvedAddresses: [...pinned.addresses],
      authScheme: destination.authScheme,
      maxRequestBytes: destination.maxRequestBytes,
      maxResponseBytes: destination.maxResponseBytes,
      timeoutMs: destination.timeoutMs,
      idempotencyMode: definition.idempotencyMode,
      requestBytes: Buffer.byteLength(identity.body, 'utf8'),
      requiresHumanApproval: definition.requiresHumanApproval,
    };
    try {
      return await this.deps.repository.openDispatch({
        tenantId: input.tenantId,
        effectKind: input.effect.kind,
        effectId: input.effect.id,
        providerId: definition.providerId,
        operation: definition.operation,
        credentialReferenceId: credential.referenceId,
        credentialVersion: credential.version,
        attemptToken: identity.attemptToken,
        attemptOrdinal: identity.attemptOrdinal,
        idempotencyMode: definition.idempotencyMode,
        idempotencyKey: identity.idempotencyKey,
        requestHash: identity.requestHash,
        intentSnapshot: snapshot,
        principalKind: input.principal.kind,
        principalId: input.principal.id,
        correlationId: input.correlationId,
        actor: input.principal.id,
        reservations: identity.holds.map((hold) => ({
          reservationId: hold.reservationId,
          unit: hold.unit,
        })),
        ...(identity.approvalId
          ? {
              approvalId: identity.approvalId,
              approvalRequestHash: identity.approvalRequestHash,
              approvalInputDigest: identity.approvalInputDigest,
            }
          : {}),
      });
    } catch (error) {
      await this.releaseBudgetBestEffort(input, identity.holds, 'dispatch_not_committed');
      throw mapBindingError(error);
    }
  }

  private replayResult(
    record: OpenBindingRecord,
    input: ExecuteExternalEffectInput,
    definition: ExternalOperationDefinition,
    requestHash: string,
  ): ExternalEffectExecuteResult {
    const compatible =
      record.tenantId === input.tenantId &&
      record.effectKind === input.effect.kind &&
      record.effectId === input.effect.id &&
      record.providerId === definition.providerId &&
      record.operation === definition.operation &&
      record.attemptOrdinal === input.attemptOrdinal &&
      record.idempotencyMode === definition.idempotencyMode &&
      record.requestHash === requestHash;
    if (!compatible) {
      throw new ExternalEffectError(
        'incompatible_replay',
        'An effect binding exists for this idempotency identity with different evidence',
        { bindingId: record.bindingId },
      );
    }
    switch (record.status) {
      case 'confirmed':
        return {
          status: 'confirmed',
          bindingId: record.bindingId,
          replayed: true,
          strippedAuthorityFields: false,
        };
      case 'in_flight':
        throw new ExternalEffectError(
          'in_flight_conflict',
          'An attempt for this effect is already in flight',
          { bindingId: record.bindingId },
        );
      case 'uncertain':
        return {
          status: 'uncertain',
          bindingId: record.bindingId,
          replayed: true,
          errorCode: record.errorCode ?? 'uncertain',
        };
      case 'failed':
        return {
          status: 'failed',
          bindingId: record.bindingId,
          replayed: true,
          errorCode: record.errorCode ?? 'failed',
        };
      case 'denied':
        throw new ExternalEffectError('idempotency_conflict', 'This effect identity was denied', {
          bindingId: record.bindingId,
        });
      case 'authorized':
        throw new ExternalEffectError(
          'idempotency_conflict',
          'Effect binding has not been dispatched',
          { bindingId: record.bindingId },
        );
    }
  }

  /** Fenced failure path when no provider call was made. */
  private async finishWithoutCall(
    input: ExecuteExternalEffectInput,
    bindingId: string,
    attemptToken: string,
    holds: readonly ReservationHold[],
    outcome: { readonly status: 'failed'; readonly errorCode: string },
  ): Promise<ExternalEffectExecuteResult> {
    const completed = await this.deps.repository.completeInFlight({
      tenantId: input.tenantId,
      bindingId,
      attemptToken,
      status: outcome.status,
      errorCode: outcome.errorCode,
      actor: input.principal.id,
    });
    if (!completed.applied) {
      throw new ExternalEffectError('fencing_rejected', 'Attempt token is stale', { bindingId });
    }
    await this.settleBudget(input, holds, 'released', outcome.errorCode);
    return {
      status: outcome.status,
      bindingId,
      replayed: false,
      errorCode: outcome.errorCode,
    };
  }

  private async finishWithOutcome(
    input: ExecuteExternalEffectInput,
    bindingId: string,
    attemptToken: string,
    holds: readonly ReservationHold[],
    status: 'failed' | 'uncertain',
    errorCode: string,
    detail: Readonly<Record<string, unknown>>,
    measured?: ExternalEffectUsageResult,
  ): Promise<ExternalEffectExecuteResult> {
    const completed = await this.deps.repository.completeInFlight({
      tenantId: input.tenantId,
      bindingId,
      attemptToken,
      status,
      errorCode,
      actor: input.principal.id,
      detail,
    });
    if (!completed.applied) {
      throw new ExternalEffectError('fencing_rejected', 'Attempt token is stale', { bindingId });
    }
    await this.settleBudget(
      input,
      holds,
      status === 'uncertain' ? 'uncertain' : 'released',
      errorCode,
      measured,
    );
    return { status, bindingId, replayed: false, errorCode };
  }

  /**
   * Settles the reservations of one attempt. With a meter, only reported
   * dimensions are settled as consumed; unreported dimensions stay uncertain
   * and keep their hold. With `settleBatch`, every decision commits in one
   * transaction. Without a meter the historical hold-based behavior is kept.
   */
  private async settleBudget(
    input: ExecuteExternalEffectInput,
    holds: readonly ReservationHold[],
    outcome: 'settled' | 'released' | 'uncertain',
    reason: string,
    measured?: ExternalEffectUsageResult,
  ): Promise<void> {
    const entries: Array<{
      reservationId: string;
      outcome: 'settled' | 'released' | 'uncertain';
      confirmedQuantity?: number;
      reason: string;
      evidence: Record<string, unknown>;
    }> = [];

    if (measured === undefined) {
      const evidence =
        outcome === 'settled'
          ? { source: 'provider_reported' }
          : outcome === 'released'
            ? { kind: 'not_invoked', reference: reason }
            : { kind: reason === 'timeout' ? 'timeout' : 'unknown' };
      for (const hold of holds) {
        entries.push({
          reservationId: hold.reservationId,
          outcome,
          ...(outcome === 'settled'
            ? { confirmedQuantity: hold.quantity }
            : {}),
          reason,
          evidence,
        });
      }
    } else if (measured === 'unknown') {
      for (const hold of holds) {
        entries.push({
          reservationId: hold.reservationId,
          outcome: 'uncertain',
          reason: `${reason}_usage_unknown`,
          evidence: { kind: 'unknown' },
        });
      }
    } else {
      for (const hold of holds) {
        const quantity = measuredQuantity(measured, hold.unit);
        if (quantity === undefined) {
          entries.push({
            reservationId: hold.reservationId,
            outcome: 'uncertain',
            reason: `${reason}_usage_missing`,
            evidence: { kind: 'unknown' },
          });
        } else {
          entries.push({
            reservationId: hold.reservationId,
            outcome: 'settled',
            confirmedQuantity: quantity,
            reason,
            evidence: { source: 'provider_reported' },
          });
        }
      }
    }

    try {
      if (this.deps.budgets.settleBatch) {
        await this.deps.budgets.settleBatch({
          tenantId: input.tenantId,
          actor: input.principal.id,
          entries,
        });
        return;
      }
      for (const entry of entries) {
        await this.deps.budgets.settle({
          tenantId: input.tenantId,
          reservationId: entry.reservationId,
          outcome: entry.outcome,
          ...(entry.confirmedQuantity === undefined
            ? {}
            : { confirmedQuantity: entry.confirmedQuantity }),
          actor: input.principal.id,
          reason: entry.reason,
          evidence: entry.evidence,
        });
      }
    } catch (error) {
      if (error instanceof ResourceBudgetError) {
        throw new ExternalEffectError('settlement_failed', 'Budget settlement failed', {
          reason: error.code,
        });
      }
      throw error;
    }
  }

  private measureUsage(
    definition: ExternalOperationDefinition,
    response: ExternalTransportResponse,
    output: Readonly<Record<string, unknown>> | undefined,
  ): ExternalEffectUsageResult {
    if (!this.usageMeter) return undefined;
    try {
      return this.usageMeter({ definition, response, output });
    } catch {
      // A meter failure is missing evidence, never a release.
      return 'unknown';
    }
  }

  private async releaseBudgetBestEffort(
    input: ExecuteExternalEffectInput,
    holds: readonly ReservationHold[],
    reason: string,
  ): Promise<void> {
    for (const hold of holds) {
      try {
        await this.deps.budgets.settle({
          tenantId: input.tenantId,
          reservationId: hold.reservationId,
          outcome: 'released',
          actor: input.principal.id,
          reason,
          evidence: { kind: 'not_invoked', reference: reason },
        });
      } catch {
        // The hold stays durable; the dispatch did not happen.
      }
    }
  }
}

function measuredQuantity(usage: ExternalEffectUsage, unit: string): number | undefined {
  switch (unit) {
    case 'input_tokens':
      return usage.inputTokens;
    case 'output_tokens':
      return usage.outputTokens;
    case 'requests':
      return usage.requests;
    default:
      return undefined;
  }
}

function transportErrorCode(error: unknown): string {
  if (error instanceof ExternalTransportError) return error.code;
  if (error instanceof RequestPolicyError) return error.code;
  return 'transport_error';
}

function mapBindingError(error: unknown): unknown {
  if (error instanceof ExternalEffectError) return error;
  const message = error instanceof Error ? error.message : '';
  if (
    /does not belong to tenant|is not owned by tenant|does not match provider\/purpose/.test(message)
  ) {
    return new ExternalEffectError(
      'effect_not_owned',
      'Effect, credential or budget does not belong to the tenant',
    );
  }
  if (/external_effect|external effect|budget reservation|effect binding/i.test(message)) {
    return new ExternalEffectError(
      'idempotency_conflict',
      'Effect binding integrity constraint rejected the dispatch',
      { reason: 'integrity_violation' },
    );
  }
  return error;
}
