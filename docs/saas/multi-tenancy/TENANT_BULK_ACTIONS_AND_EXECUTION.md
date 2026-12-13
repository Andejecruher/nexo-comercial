# Tenant Bulk Actions and Execution (SI-01)

Phase 2.7F. Tenant-owned bulk jobs now execute through the domain services that own
each effect, with per-item reauthorization. No tenant is commercially enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`; the capability and gate are
checked per item.

## 1. Ownership

| Object | Owner | Enforced by |
|---|---|---|
| `ConversationBulkJob` | `tenant_id` + `membership_id` or explicit historical `NULL` | FK to `tenants`, composite FK to `tenant_memberships(tenant_id,id)`, owner trigger (migration 83) |
| `ConversationBulkItem` | derived from its job | item trigger: `conversation.tenant_id = job.tenant_id`, immutable `jobId`/`conversationId`, `RESTRICT` parent FK |

The owner is never inferred from `actorId`: a dual user has independent jobs in
each company. The migration-83 trigger rejects a membership whose `user_id` does
not match the job actor, both on insert and on update (the owner columns are
immutable). Migration 87 only changes idempotency partitioning:

- tenant partition: unique `(tenant_id, actorId, requestKey) WHERE tenant_id IS NOT NULL`
- historical partition: unique `(actorId, requestKey) WHERE tenant_id IS NULL`

## 2. Scope

`ConversationBulkRepositoryScope` (`backend/src/repositories/bulk-scope.ts`) is a
branded, frozen, runtime-validated object with no default and no optional tenant:

- `tenant(context, read|execute)` — requires `tenant.workspace.read` plus a domain
  permission (`tenant.messaging.read`/`tenant.messaging.send` or
  `tenant.tickets.read`/`tenant.tickets.manage`).
- `verified-tenant(tenantId, operation, access)` — issued by the worker after
  re-reading persisted authority; never from request input.
- `platform-historical(operation, access)` — legacy partition only (`tenant_id IS NULL`).
- `infrastructure(operation)` — claim/lease maintenance; cannot read payloads or results.

A bulk scope grants nothing in messaging, tickets, campaigns, templates or CRM:
those services still require their own domain scope.

## 3. Authorization

Two layers, both required:

1. **Operation authorization** at creation and again per item: the specific
   domain permission AND the module capability (`messaging_outbound` for sends,
   `tickets` for closes). Sends additionally require the global
   `TenantOutboundMessagingGate`.
2. **Item authorization**: ownership of the conversation, active user, active
   membership, active tenant, current permissions, capability, and the domain
   service's own rules (line ownership/configuration, outbox admission,
   ticket FSM).

The initial job authorization is never treated as permanent. A job context, a
brand or an idempotency key is not an authorization.

## 4. Operations

| Operation | Tenant status |
|---|---|
| `send_message` | executable; produces a message + Outbox intent through `TenantOutboundMessagingService` |
| `close_tickets` | executable; uses `TicketService` with a verified tenant ticket scope |
| `activate_bot` | blocked (Phase 2.8) |
| `deactivate_bot` | blocked (Phase 2.8) |

Bot operations are rejected at creation (409 `BULK_OPERATION_BLOCKED`) and, if a
row were tampered into existence, blocked at execution.

## 5. send_message

- Reuses `TenantOutboundMessagingService`; the bulk worker never calls the
  provider and never creates an Outbox row directly.
- Idempotency key `bulk-<itemId>`, scoped by tenant (`tenant:<tenantId>:bulk-<itemId>`),
  unique across `messages` and `outbox_events` partitions.
- The service checks conversation ownership, line ownership/activity/configuration,
  phone, permission, capability, gate, and outbox admission in one transaction.
- Result states remain the messaging states: an Outbox row means *intent accepted*,
  not delivered. Bulk stores `{messageId, outboxEventId}` as evidence of intent,
  never a delivery claim.
- Retries replay the same key: no second message, no second Outbox event.
- `uncertain` results are never resent automatically.

## 6. close_tickets

- Uses `TicketService.getActiveTicketByConversation` and `closeTicket` with
  `verifiedTenantTicketScope(tenantId, 'bulk.close_tickets', 'write')`.
- No `updateMany` over tickets. FSM validation, `activeTicketId` clearing,
  notifications/events and atomicity stay inside the ticket service.
- A second execution finds no active ticket and records
  `{closed:false, reason:'no_active_ticket'}` instead of closing twice.
- A ticket owned by another tenant is invisible to the scope.

## 7. Worker, claim and fencing

- One scheduler (`BulkActionWorker`) drives both consumers: the historical
  consumer and the tenant consumer. There is no second general scheduler.
- Claim: `UPDATE ... FROM ... WHERE tenant_id IS NOT NULL AND status='pending'
  ORDER BY job.createdAt, item.id FOR UPDATE SKIP LOCKED RETURNING id, claimedAt`.
  Only one replica can own a lease.
- Lease: `claimedAt`; abandoned leases expire to `uncertain` after 5 minutes.
- Fencing: terminal writes are conditional on
  `(id, status='running', claimedAt=leaseStart, job.tenantId=scopeTenant)`.
  A late writer whose lease was reassigned gets 0 rows and cannot claim success.
- No transaction is held open during the external/domain effect.
- Deferrals (outbox saturation, rate limit) return the item to `pending`; after
  the bounded attempt budget it becomes `deferred`. Deferrals never consume the
  provider-error budget.

## 8. Partial results

| Status | Meaning |
|---|---|
| `pending` | not claimed yet |
| `running` | leased |
| `succeeded` | domain effect persisted (Outbox intent or ticket state) |
| `failed` | domain error (4xx) |
| `blocked` | authorization, ownership or capability refusal; no effect |
| `deferred` | capacity refusal after bounded retries; no effect |
| `uncertain` | external result unknown / lease lost; never replayed automatically |

A finished worker does not make a job successful: counts are processing states,
and `uncertain` stays visible.

## 9. HTTP

`/api/v1/tenant/bulk` (create, list), `/api/v1/tenant/bulk/:jobId` (detail),
`/api/v1/tenant/bulk/:jobId/items` (results). Chain:
JWT → active session → `TenantContext` → domain permission → service →
operation permission + capability → per-item revalidation → domain service.
`X-Tenant-ID` is context, never authorization. Listings are scoped to the
authenticated actor and tenant; foreign UUIDs are opaque 404.

## 10. Bypass of campaigns

Bulk send operates on existing conversations with the same outbound service used
by operational messaging. It does not create audiences, templates, exclusions or
campaign executions, and it is not a substitute for `CampaignExecution` when a
commercial purpose requires campaign guarantees (consent, exclusions,
eligibility). No claim about Meta policy compliance is made beyond what the
existing services enforce.

## 11. Contention and legacy containment

- Historical jobs (`tenant_id IS NULL`) are claimed only by the historical
  consumer, which re-checks that the conversation is still historical.
- Tenant jobs are claimed only by the tenant consumer.
- Legacy `/conversations/bulk-action` routes keep their historical owner and
  cannot enqueue private conversations.
- A tenant job never falls back to the historical worker.

## 12. Evidence

- `backend/src/__tests__/postgres/tenant-bulk-actions.postgres.test.ts` (10):
  owner-scoped idempotency and per-tenant key, foreign conversation rejection,
  scoped listing/detail, single Outbox intent, gate disabled → blocked,
  membership revocation → blocked and no resurrection, bot rejection, ticket FSM
  close without touching a foreign ticket, abandoned lease → uncertain,
  historical containment, SQL actor/membership rejection.
- `backend/src/__tests__/unit/bulk-scope.test.ts`: forged/JSON scope rejection,
  permission matrix, tenant filter merged last, historical/infrastructure limits.
- `backend/src/__tests__/postgres/bulk-actions.postgres.test.js` (7, historical):
  pre-existing containment still passes.

## 13. Residual risks

- Tenant bulk has no per-tenant fairness beyond the shared claim order; a large
  job can occupy the claim window until the chunk is consumed.
- `close_tickets` depends on ticket FSM behavior under concurrent individual
  closes; the ticket domain's locking is reused but 2.7F adds no new coordination.
- The global gate disabled after claim yields a terminal `blocked` item; a new
  explicit job is required after re-enabling. This is intentional (no automatic
  reactivation of revoked work).
- No realtime progress channel for bulk exists in this checkpoint.

## 14. Dependencies for 2.7G

Administrative recovery/retry of terminal items, general retention of job
payloads/results, cross-tenant operational dashboards, and any private export
surface.

## Phase 2.7G update

- **Attempt identity:** `conversation_bulk_items.attempt_token` (migration 88)
  is a random per-attempt fence written by the claim. Terminal, deferral and
  intent writes require it. `claimedAt` remains observational metadata; it is no
  longer the fence. A pre-upgrade in-flight lease whose token is NULL fails its
  fenced write and becomes `uncertain` on expiry (safe direction).
- **close_tickets identity:** the exact target ticket is persisted in
  `result.intent` before the close. A retry or recovery uses that target and
  never calls `getActiveTicketByConversation` again; a replacement ticket in the
  same conversation stays open.
- **Commercial exclusion:** a tenant-scoped `CampaignExclusion` for the
  destination phone blocks the bulk send (`blocked`, no message, no Outbox).
  Consent semantics are not modeled transversally and remain a product
  decision; no Meta policy compliance is claimed.
- **Fairness residual:** the claim order is `job.createdAt, item.id`, so a
  tenant with many old jobs can occupy the claim window. This is a real
  limitation; a bounded experiment and any correction belong to 2.7H load
  evidence. Outbox fairness does not automatically cover bulk effects.
- **Realtime:** no progress channel is added. The HTTP detail/items endpoints
  are the contract; the absence of realtime is not a vulnerability.
- **Recovery:** administrative replay of `uncertain` remains blocked. See
  `JOB_RECOVERY_AND_RECONCILIATION.md`.

## Phase 2.7H update (bulk fairness)

The residual claim-order limitation above was reproduced and corrected.

- **Experiment:** three tenants with 180/150/50 pending items (the phase brief's
  1800/150/50 scaled 10x), 30 rounds of 5-item claims, disposable PostgreSQL.
- **Before:** tenant A received 150/150 claims; B and C received none.
- **Correction:** the claim now joins the existing durable tenant cursor
  (`tenant_work_scheduler`, the same state used by fair outbound selection) and
  orders candidates by `last_served_at` (least recently served first), then by
  job age and item id. The cursor is upserted in the same statement as the
  claim, so a crash cannot claim without recording service. No parallel
  scheduler, no commercial priority and no new table were introduced.
- **After:** 50/50/50 claims, first service in rounds 1/2/3.
- **Preserved:** ownership scope, per-item reauthorization, attempt-token fence,
  idempotency and lease recovery are unchanged; the full bulk suites (25 tests)
  pass, including the multiprocess claim.
- **Not claimed:** fairness between bulk effect classes within one tenant, or a
  hard maximum wait. The cursor is shared with outbound selection, so a tenant
  cannot be starved by another class monopolizing its turn either.
- **Evidence:** `backend/src/__tests__/postgres/bulk-fairness.postgres.test.ts`,
  `INFRASTRUCTURE_LOAD_TEST_REPORT.md` §3.4.
