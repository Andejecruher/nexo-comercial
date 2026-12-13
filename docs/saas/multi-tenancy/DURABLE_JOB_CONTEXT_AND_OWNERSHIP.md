# Durable Job Context and Ownership

Phase 2.7B.2 / 2.7B.5. Scope: a common, validated execution context for
asynchronous work, rebuilt from persisted rows, plus the ownership rules for
bulk actions and exports. No tenant is enabled and no private bulk or export
operation is enabled by this document or its code.

## 1. Problem

Before 2.7B, a worker could act on a job using only a payload (tenant id, actor,
conversation id) and a global permission. Different transports reached
different checks: Cloud Tasks applied inbound parking, internal polling did not
(SI-02); `ConversationBulkJob` persisted only `actorId` (SI-01); `ExportJob` had
no explicit authorization class (SI-12).

The invariant for this phase:

> Every asynchronous job has a verifiable origin, an unambiguous owner and a
> reconstructible authorization, regardless of the mechanism that dispatched it.

## 2. The contract

`backend/src/services/jobs/durable-job-context.ts`

`DurableJobContext` is a discriminated union frozen at construction and branded
with a private `Symbol`. The brand proves the object came from a factory in that
module. It does **not** grant authority: consumers still revalidate domain
permissions, capabilities, resource state and membership.

Common fields: `jobId`, `jobType`, `correlationId`, `authorizedAt`, optional
`resourceId`, and an owner field per variant.

| Kind | Owner | Purpose | Commercial authority |
|---|---|---|---|
| `user` | `ownerTenantId` (required) + `actorUserId` + `membershipId` | work initiated by a person in a tenant | none by itself; domain scope decides |
| `provider` | verified line tenant (`null` only for a legacy line) + `communicationLineId` + external identity | webhook-originated work | none by itself; line + capability decide |
| `infrastructure` | `null` | closed catalog of internal operations | explicitly no commercial powers |
| `historical` | `null` + explicit `scope: 'platform_historical'` | legacy platform data | only historical rows |

Rules enforced by the module:

- Runtime validation with strict Zod schemas (unknown keys rejected).
- No historical default: `parseDurableJobContext({ jobId })` throws.
- No optional tenant used as authorization.
- No construction by casting JSON: `assertDurableJobContext` requires the
  factory brand; `parseDurableJobContext` revalidates untrusted input.
- The brand is non-enumerable, so spreads and JSON serialization cannot carry
  it into a copy.
- Infrastructure operations are a closed list: `claim_job`, `recover_lease`,
  `publish_event`, `retention`, `reconcile`. `send_whatsapp` or any commercial
  operation is rejected at construction.
- The future `ai` context is reserved conceptually and **not implemented**.

`ai` is deliberately absent until Phase 2.8 can provide a verifiable tenant-aware
AI context. There is no fallback from `ai` to `infrastructure` or `historical`.

## 3. Authoritative reconstruction

A resolver must start from a persisted job identifier and persisted relations:

1. Read the durable row (never the message payload).
2. Identify its class (bulk job, export job, inbox event, ...).
3. Resolve the owner from the row and its verified parent (line, tenant,
   membership).
4. Verify associated resources (conversation, communication line, tenant).
5. Resolve the actor only when the row class has one.
6. Verify the job state.
7. Revalidate current authorization (user active, membership active, tenant
   active, permission, capability, resource ownership, resource state, global
   gate).
8. Build the context through a factory.
9. Hand it to the domain boundary.

Redundant broker metadata (`tenantId`, `actorUserId`, `membershipId`, scope or
permissions in a payload) is never trusted. It is either checked for agreement
with the durable row or ignored.

## 4. Authorization is not one thing

These are distinct and are not equivalent:

- **create** a job (HTTP boundary, session, scope, permission);
- **claim** it (worker lease);
- **produce the effect** (domain scope + current revalidation);
- **recover** it (lease expiry + revalidation);
- **read its results** (owner + scope + permission).

Relevant current checks: tenant active, membership active, user active,
permission slug, tenant capability, resource tenant/line ownership, resource
state, global gate (`TENANT_OUTBOUND_MESSAGING_ENABLED`). Campaign revalidation
(`CampaignExecutionGuard`) and outbound messaging
(`TenantOutboundMessagingService`) keep their domain-specific rules; a generic
resolver does not centralize them.

## 5. Revocation policy (SI-03, bounded)

`requireActiveSession` checks the refresh session bound to `sid` on the HTTP
boundaries that create or authorize private durable work (bulk enqueue/status,
export create/list/status/download-token). It does not implement a distributed
invalidation bus.

Distinctions kept explicit:

| Condition | New work | Already accepted durable job |
|---|---|---|
| Session revoked / logout | refused at the producer | not cancelled automatically in 2.7B |
| Access token expired | refused (401) | unaffected |
| User suspended | refused when revalidated | contained by revalidation before effect |
| Membership suspended | refused when revalidated | contained by revalidation before effect |
| Tenant suspended | refused / parked | parked (inbox), blocked (bulk/export) |

A durable job authorized earlier may still exist after revocation. Whether it
may produce an effect is decided by revalidation at execution, not by the fact
that it was once accepted. Instant revocation of an external side effect already
in flight is **not** promised. The transversal session review remains 2.7E.

## 6. Dispatchers and payloads

Existing dispatchers (Cloud Tasks for campaign, export, inbox, batch, outbox,
realtime) only carry `{ id }` or `{ phone, generation }`. The worker HTTP
handlers validate them with strict Zod schemas (`.strict()`), so extra fields are
rejected and acknowledged as `invalid_payload` instead of being retried. IAM/OIDC
authenticates the caller; it does not authorize a domain effect. The worker
re-reads the durable row and derives ownership from it.

## 7. Claims, leases and fencing

Preserved from previous phases: `FOR UPDATE SKIP LOCKED`, unique claim tokens,
lease expiry with the database clock, fencing tokens in the outbox, uncertain
result handling and per-consumer idempotency.

A durable context is not a lease: it never authorizes a write with an expired
token, never changes the owner during recovery, and never replaces
consumer-specific fencing. In the inbox batch claim, live leases are no longer
eligible for a second claim: a row in `processing` is only reclaimable when its
lease is null or expired.

## 8. Ownership matrix (summary)

| Entity | Class | Durable owner | Consumer | State |
|---|---|---|---|---|
| `InboxEvent` | provider/historical queue | `tenantId` + `communicationLineId` (persisted) | inbox processor | boundary added, SI-02 corrected |
| `OutboxEvent` | durable outbound intent | `tenantId` + message/conversation/line/actor | outbox processor | already fenced; unchanged |
| `RealtimeOutboxEvent` | projection/relay | tenant-related event row | realtime relay | unchanged |
| `Notification` | projection | `recipientUserId` + tenant/ticket | projector | unchanged |
| `CampaignExecution` / `CampaignRecipient` | user job + intents | tenant, campaign, actor, line | campaign worker | unchanged |
| `ConversationBulkJob` / `Item` | user/historical job | explicit `tenantId` or explicit historical | bulk worker | ownership added; private blocked |
| `ExportJob` | platform-admin job | `authorizationKind` + `requestedByUserId` + scope snapshot | export worker | classified; private absent |
| `TemplateStatusEvent` | provider event | WABA/template ownership | template sync | unchanged |
| `BatchWindow` / `Claim` | coordination | phone + generation + claim token | inbox batch | lease check tightened |
| `RateLimitCounter` | coordination | scope + bucket key + window | rate limiter | unchanged; pruning is P-006 |
| `RefreshSession` | session record | user + device + jti | auth/session boundary | used by `requireActiveSession` |
| `WebhookEventLog` | audit/historical record | external id | webhook | not an executable job |

## 9. Risks and dependencies

- PostgreSQL is the coordination authority (ADR-003) but contention, latency
  and fairness are still unvalidated (2.7C).
- Private bulk execution needs per-item authorization (2.7F); AI bot operations
  need a verifiable AI context (2.8).
- Distributed session invalidation is 2.7E.
- Fairness and distributed rate limiting are not implemented.
- Legacy bulk routes remain global-actor + historical only; they are contained,
  not migrated to tenants.
- Legacy export rows with `authorization_kind IS NULL` are unclassified and
  contained: they are not executed and their files are not served by the
  classified paths.
