# AI authenticated execution producer — acceptance (Phase 2.8D.1B)

- **Status:** Implemented and contained. No durable consumer exists yet.
- **Date:** 2026-12-13
- **Scope:** `POST /api/v1/tenant/ai/executions`, status, result and cancel for an
  authenticated human actor.
- **Related:** [ADR-006](ADR-006-ai-execution-principal-and-delegation.md),
  [ADR-007](ADR-007-bounded-postgresql-workflow-engine.md),
  [AI execution security acceptance](AI_EXECUTION_SECURITY_ACCEPTANCE.md).

## 1. What the producer is

The producer is a transport adapter and a server-side selection resolver. It is
**not** an authority:

- it never constructs an `AiExecutionScope`;
- it never inserts an `AiRun`;
- it never selects a permission, capability, principal or tool from the request;
- every admission decision is delegated to `AiExecutionAuthorization.start`.

The HTTP payload carries references only: `messageId` and optional
`conversationId` / `agentId`. Tenant and actor come from `TenantContext` and the
verified JWT. The controller schema is `.strict()`, so `tenantId`, `actorId`,
`permissions`, `capabilities`, `scope`, `principal`, `toolName`, credentials or
execution configuration are rejected with `400 VALIDATION_ERROR` rather than
silently stripped.

## 2. Admission sequence

1. Global kill switch `TENANT_PRIVATE_AI_EXECUTION_ENABLED` (default `false`).
2. Tenant `ai_execution` capability.
3. Live delegation: active tenant, active membership, active user and
   `tenant.ai.execution`.
4. **A durable consumer port must exist before any row is created.**
5. Server-side selection inside the tenant: inbound message → conversation →
   citizen, line, agent, topic and prompt.
6. `AiExecutionAuthorization.start` re-derives and re-checks everything,
   including the digest of the agent projection and the real prompt content.
7. Hand-off to the consumer. A failed hand-off terminalizes the admitted
   attempt, so no `running` row is abandoned.

Without a consumer, step 4 returns `503 EXECUTION_CONSUMER_UNAVAILABLE` and the
database is untouched. `202` is returned only when the run was durably accepted
(or replayed from an already admitted execution). This is the admission/execution
separation required by the checkpoint: no `pending` state, no queue, no worker.

## 3. HTTP contract

| Method | Path | Success | Notes |
| --- | --- | --- | --- |
| POST | `/api/v1/tenant/ai/executions` | `202` | `202` only when durably accepted or replayed |
| GET | `/api/v1/tenant/ai/executions/{executionId}` | `200` | Caller-owned runs only |
| GET | `/api/v1/tenant/ai/executions/{executionId}/result` | `200` | Bounded, redacted summary |
| POST | `/api/v1/tenant/ai/executions/{executionId}/cancel` | `202` | Stops further steps; never reverts an effect |

Every route requires the `tenant.ai.execution` permission and an `X-Tenant-ID`
context. The tenant header selects context; it never authorizes.

## 4. Denial taxonomy

`AI_EXECUTION_DENIAL_REASON` is closed and every value has an explicit public
projection. The internal reason is used for logs only and is dropped from the
HTTP body.

| Internal reason | HTTP | Public code |
| --- | --- | --- |
| `gate_disabled`, `capability_disabled` | 403 | `FEATURE_UNAVAILABLE` |
| `permission_missing`, `membership_invalid`, `delegation_invalid` | 403 | `TENANT_ACCESS_DENIED` |
| `session_invalid` | 401 | `SESSION_INVALID` |
| `resource_not_found`, `resource_foreign`, `agent_disabled` | 404 | `NOT_FOUND` (identical body) |
| `idempotency_conflict` | 409 | `IDEMPOTENCY_CONFLICT` |
| `execution_terminal` | 409 | `EXECUTION_TERMINAL` |
| `domain_state_incompatible` | 409 | `EXECUTION_STATE_INCOMPATIBLE` |
| `invalid_request` | 400 | `VALIDATION_ERROR` |
| `consumer_unavailable` | 503 | `EXECUTION_CONSUMER_UNAVAILABLE` |

## 5. DTO allowlist

Nothing spreads a Prisma row. Status, admission, result and cancellation are
explicit projections. The following are never projected: `inputMessage`,
`promptSnapshot`, raw `modelResponse`, `attemptToken`, `leaseUntil`, `deadline`,
`configurationDigest`, `policyIdentity`, tool payloads, provider credentials and
internal error text. Only a terminal run exposes a summary, and only when the
response is plain text: a structured document is withheld because it may embed
tool arguments or provider payloads.

## 6. Evidence

PostgreSQL HTTP suite `ai-execution-producer.postgres.test.ts` (21 tests) covers:
invalid JWT, revoked session, missing membership, suspended tenant/membership,
Owner without the permission, member without the permission, mass assignment,
single admission + dispatch, replay, dual-membership scoping, opaque foreign 404,
foreign agent and mismatched conversation, `503` without consumer and no row,
gate disabled, capability disabled, secret-free status DTO, foreign read/cancel,
cancel-then-terminal, and structured-result withholding.

Unit suites: `ai-execution-denials.test.ts` (18), `ai-execution-dto.test.ts` (13).

## 7. Residuals

- **No durable consumer.** The producer is accepted as an implemented and
  contained boundary with an explicit dependency: Phase 2.8D.2/D.3 must provide
  the consumer and the `pending`/claim lifecycle. Until then the feature is
  unavailable by design.
- No workflow runtime, step worker, trigger, wait or resume exists.
- `TENANT_PRIVATE_AI_EXECUTION_ENABLED` and `TENANT_OUTBOUND_MESSAGING_ENABLED`
  remain `false`; no tenant, capability or permission was enabled or granted.
