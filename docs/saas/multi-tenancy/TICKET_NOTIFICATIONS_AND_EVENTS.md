# Ticket notifications, realtime domains and async processing (Phase 2.5F)

Status: **2.5F implemented in part and verified in disposable PostgreSQL.**
No tenant is enabled. The `tickets` capability stays default-deny.

Baselines before this checkpoint (reproduced on `develop`, uncommitted 2.5D/2.5E
worktree): 29 PostgreSQL suites / 369 passed / 1 skipped; 188 unit suites
passed / 1877 passed / 2 skipped.

## 1. What was implemented

| Area | State |
| --- | --- |
| Notification recipient + read marker (migration 77) | Implemented and verified |
| Recipient selection from persisted authorization | Implemented and verified |
| Durable ticket events for assignment, transfer, status | Implemented and verified |
| Tenant-scoped private notification feed | Implemented and verified |
| Unread count, mark-as-read, mark-all-read | Implemented and verified |
| Ticket realtime room separated from messaging | Implemented and verified (unit) |
| Orchestrator get-or-create + attach atomicity | Implemented and verified |
| Distributed push-based revocation | **Not implemented** (60 s heartbeat only) |
| Bulk-action worker ticket adaptation | **Blocked** (see §9) |
| AI tools / handover ticket isolation | **Blocked** (see §10) |
| Pub/Sub emulator distributed tests | **Not run** (see §12) |

## 2. Notification ownership

`Notification` keeps the explicit owner added in migration 74
(`tenant_id`, immutable) and the `ticket_id` relation added in migration 75.
Migration 77 adds:

- `recipient_user_id UUID NULL` → `users(id)` `ON DELETE SET NULL`.
- `read_at TIMESTAMPTZ NULL`.
- Index `(tenant_id, recipient_user_id, read_at, occurred_at)` and
  `(recipient_user_id, read_at)`.
- `enforce_notification_recipient_membership`: on insert/update of
  `recipient_user_id` or `tenant_id`, the recipient must be an active member of
  the owner tenant. It never runs on a `read_at` update, so history is not
  revalidated or deleted.

`tenant_id` remains immutable. A row with no owner is not “historical by
accident”; `historicalNotificationWhere()` still excludes unaddressed rows whose
ticket is private. Existing rows keep `recipient_user_id NULL` and are therefore
delivered to no tenant feed. No backfill was executed.

`assigned_user_id` is a resource snapshot, **not** authorization. The recipient
is a separate, explicit column.

## 3. Producers

Only events that the product already emits were adapted. No new commercial
notification type was invented.

| Type | Producer | Resource | Recipient source |
| --- | --- | --- | --- |
| `ticket.created` | `TicketService.createTicket` | ticket | ticket assignee (usually none) |
| `ticket.assigned` | `TicketService.assignTicket` (new durable event) | ticket | ticket assignee |
| `ticket.updated` | `TicketService.transferTicket`, `TicketService.updateStatus` (new durable event) | ticket | ticket assignee |
| `ticket.closed` | `TicketService.closeTicketDurable`, `updateStatus(CLOSED)` | ticket | ticket assignee |
| `message.received` | ingestion / orchestrator | conversation | conversation assignee |
| `conversation.handover` | handover | conversation | conversation assignee |

`ticket.assigned` and `ticket.updated` are stored in `RealtimeOutboxEvent` in the
same transaction as the ticket mutation. The envelope tenant is derived from the
conversation row by `RealtimeNotifier`; the payload tenant is never trusted.
`ticket.updated` is an `eventType` on the existing `conversation.updated` socket
event, so no socket contract was renamed.

## 4. Recipient selection and delivery revalidation

`NotificationProjector.project()` resolves the recipient from persisted rows
inside the same transaction:

- **Ticket notification**: the ticket must exist, belong to the envelope tenant
  and have a current assignee. That assignee must be an active user with an
  active membership holding `tenant.tickets.read` or `tenant.tickets.manage`.
- **Other tenant notification**: the conversation assignee carried by the event
  must be an active member holding `tenant.messaging.read`.
- **Anything else** (no owner, no candidate, suspended user, inactive
  membership, missing permission): the row is persisted with recipient `NULL`.
  It is retained as evidence but delivered to nobody.

Reassignment stops delivery to the previous assignee because the feed joins the
current ticket assignee on every request. Suspension after projection is caught
by the membership/tenant checks of `TenantContext` and by the feed predicate.

## 5. Tenant feed (HTTP)

Routes under `/api/v1/tenant/notifications`, mounted with
`authMiddleware → resolveTenantContext → tickets capability →
tenant.tickets.read|manage`:

| Method | Path | Effect |
| --- | --- | --- |
| GET | `/` | Cursor page of the recipient's ticket notifications |
| GET | `/unread-count` | Unread count for the recipient |
| POST | `/read-all` | Marks every currently visible row as read |
| POST | `/:notificationId/read` | Marks one owned row (idempotent) |

Every query requires three conditions simultaneously: notification owner =
selected tenant, recipient = authenticated user, and the ticket still belongs to
that tenant and is assigned to that user. The tenant and recipient are never
accepted from the client. A foreign id returns the same opaque 404 as a missing
one. A dual user sees only the workspace selected with `X-Tenant-ID`.

This boundary is deliberately ticket-only. A broader feed that mixes messaging
and CRM notifications is not introduced until those domains have an equally
explicit access policy.

## 6. Realtime rooms

- Messaging room: `tenant:{tenantId}` (unchanged, requires
  `tenant.messaging.read` and `messagingRealtime`).
- Ticket room: `tenant:{tenantId}:tickets` (requires
  `tenant.tickets.read|manage` and the `tickets` capability).
- `platform:admin` never receives tenant-owned ticket events.

Routing is decided per durable event: `eventType` starting with `ticket.`, or an
`admin.notification` whose notification type starts with `ticket.`, goes to the
ticket room only. A ticket member without messaging permission is not
disconnected (the ticket room counts as a workspace), and a messaging member
without ticket permission never joins the ticket room. Both room families are
revalidated by the 60 s authorization heartbeat.

## 7. Revocation and residual windows

Existing protection: session row, user status, membership, tenant status,
permission and capability are re-read every 60 s for open sockets, and on every
subscription and HTTP request.

Not implemented: push-based invalidation of subscriptions when a session,
membership, permission, tenant or capability is revoked. There is no new broker;
the design would reuse the Pub/Sub realtime transport, but it was not wired in
this checkpoint and cannot be claimed as verified. Residual window: **up to 60
seconds** for an already-open socket, bounded also by the access-token expiry.
HTTP requests have no such window.

## 8. Idempotency and recovery

- Notification projection is keyed by the unique `event_id`;
  `createMany({ skipDuplicates: true })` makes redelivery idempotent
  (at-least-once delivery, not exactly-once).
- The durable outbox row and the ticket mutation share a transaction. A rollback
  leaves neither.
- A publish failure after commit is recovered by the outbox relay, not by the
  request path.
- Reassignment creates a new event and a new row; it never rewrites the old one.

## 9. Bulk actions

The generic bulk-action worker is **not adapted**. Inventory shows it is not
bounded by a ticket scope or a verified actor context for ticket items, and a
transversal rewrite is out of scope for 2.5F. Ticket items must stay blocked
until Phase 2.7. No worker is declared adapted merely because it was audited.

## 10. AI tools and handover

AI tools and handover consumers were **not adapted**. They do not yet provide the
full set of execution context, verified tenant, actor/service authorization and
persisted resources required by 2.5F. Their access to private tickets stays
blocked. Phase 2.8 must provide an execution context carrying: tenant id from a
persisted row, actor authorization, capability availability, and a branded
ticket scope resolved server-side. Model-provided tenant or ticket ids are never
authorization.

## 11. Orchestrator atomicity

`getOrCreateActiveTicket + attachMessageToTicket` was called as two independent
operations in `MessageOrchestratorService` (two call sites). The new
`TicketService.getOrCreateActiveTicketAndAttachMessage` runs both in one
transaction, reuses an existing transaction when the caller already has one,
never opens a nested interactive transaction, and preserves idempotency
(active-ticket uniqueness + ticket/message association uniqueness). Inbound
ingress already composed both inside its own transaction and is unchanged.

## 12. Tests executed

- PostgreSQL full suite: **31 suites / 384 passed / 1 skipped** (baseline 29 /
  369 / 1). Two new suites: tenant notification HTTP matrix (11) and durable
  ticket notification production (4).
- Unit full suite: **188 suites passed, 1 skipped / 1886 passed, 2 skipped**
  (baseline 188 / 1877 / 2). New: projector recipient rules (4), ticket event
  builders (3), combined orchestrator operation (2), ticket realtime rooms (5).
- Frontend shared: **59 files / 437 passed** (baseline 58 / 431). New tenant
  notification client suite (6).
- Backend typecheck, test typecheck, lint (0 errors) and build: passed.
- Distributed Pub/Sub tests: **not run**. The emulator environment was not
  available in this workspace; no distributed revocation or cross-instance room
  test is claimed.

## 13. Residual risks

1. A notification delivered before a reassignment stays in the database; it is
   hidden from the old recipient's feed by the current-assignee predicate, but a
   direct database reader can still see it. Feed visibility is not deletion.
2. Realtime rooms are tenant-wide with a 60 s revalidation window; recipient
   filtering of notification content happens in the feed, while ticket events
   carry only ticket metadata to users already authorized for that tenant.
3. Push-based revocation is pending; do not claim immediate revocation.
4. Bulk actions and AI/handover ticket consumers remain blocked.
5. No independent security review was performed in this checkpoint.

## 14. Dependencies

- **2.5G**: negative matrix, concurrency, Pub/Sub emulator, independent review.
- **2.7**: bulk-action worker actor/tenant context.
- **2.8**: AI execution context and tenant-aware tool authorization.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Recipient integrity and feed predicates were re-verified; no recipient reassignment path exists.
