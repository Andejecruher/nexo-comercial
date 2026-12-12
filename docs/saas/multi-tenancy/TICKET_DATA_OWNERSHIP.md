# Ticket data ownership (Phase 2.5B)

Status: **implemented and verified in disposable PostgreSQL** for data
ownership, referential integrity and legacy containment. 2.5C added scoped
repositories/services and 2.5D added the tenant HTTP boundary, ticket RBAC and
the `tickets` capability. No tenant is enabled, and no real-data backfill was
executed.

## Effective model

| Model | Owner column | Notes |
| --- | --- | --- |
| `Ticket` | `tenant_id UUID NULL` | Explicit. NULL is the historical partition, never a fallback. Immutable once set. |
| `Notification` | `tenant_id UUID NULL` | Explicit for the private feed projection. Immutable once set. |
| `TicketMessage` | none | Ownership is derived from `Ticket`; the database enforces ticket/message/conversation agreement with a trigger. |
| `Message.ticket_id` | `messages.tenant_id` (existing) | The link must match the ticket owner and cannot be cleared on an owned message. |
| `Conversation.active_ticket_id` | `conversations.conversation_tenant_id` (existing) | The active ticket must belong to that conversation and tenant. |
| `Ticket.department_slug` | `tickets.tenant_id` | Composite FK to `departments(department_tenant_id, slug)`. |
| `Ticket.assigned_user_id` | `tickets.tenant_id` + `tenant_memberships` | Assignee must be an active member at write time. |

### Why Ticket has an explicit owner

`Ticket` is addressable by UUID through HTTP, AI tools, workers and analytics.
Deriving ownership only through a join is not a boundary when the row can be
fetched directly. `TicketMessage` is different: it has no independent
lifecycle and is always loaded through a ticket, so a redundant column was
rejected in favour of a trigger.

## PostgreSQL constraints

Added by migration `00000000000074_ticket_tenant_ownership` (additive):

| Object | Type | Behaviour |
| --- | --- | --- |
| `tickets_tenant_id_fkey` | FK | `tickets.tenant_id → tenants(id)` `ON DELETE RESTRICT` |
| `notifications_tenant_id_fkey` | FK | `notifications.tenant_id → tenants(id)` `ON DELETE RESTRICT` |
| `tickets_tenant_conversation_fkey` | composite FK, `NOT VALID` | Ticket and conversation share tenant; `ON DELETE CASCADE` |
| `tickets_tenant_citizen_fkey` | composite FK, `NOT VALID` | Ticket and citizen share tenant; `ON DELETE CASCADE` |
| `tickets_tenant_department_fkey` | composite FK, `NOT VALID` | Department belongs to the ticket tenant; `ON DELETE RESTRICT` |
| `messages_tenant_ticket_fkey` | composite FK, `NOT VALID` | Message and ticket share tenant; `ON DELETE RESTRICT` |
| `notifications_tenant_ticket_fkey` | composite FK, `NOT VALID` | Notification and ticket share tenant; `ON DELETE RESTRICT` |
| `uq_tickets_tenant_id_id` | unique | Composite reference support |
| `uq_tickets_tenant_folio` | unique | Folio uniqueness per tenant |
| `uq_tickets_historical_folio` | partial unique | Folio uniqueness for historical rows |
| Tenant-leading indexes | btree | Status/assignee/department/citizen/conversation feeds |

`MATCH SIMPLE` skips a composite FK when any referencing column is NULL. The
triggers below close that gap; a NULL tenant is never accepted when a parent is
private.

## Triggers

| Trigger | Table | Guarantee |
| --- | --- | --- |
| `tickets_tenant_owner_immutable` | `tickets` | Owner cannot be cleared or reassigned (reuses the 2.4C function). |
| `notifications_tenant_owner_immutable` | `notifications` | Same for notifications. |
| `tickets_owner_links_immutable` | `tickets` | Conversation/citizen links cannot change once owned. |
| `tickets_owner_consistent` | `tickets` | Owner equals both parents; contact equals conversation contact; historical ticket cannot reference private parents. |
| `tickets_assignee_membership_consistent` | `tickets` | Assignee has an active membership in the ticket tenant. |
| `ticket_messages_owner_consistent` | `ticket_messages` | Ticket/message tenant and conversation agree; no private/historical mix. |
| `messages_ticket_owner_consistent` | `messages` | Message/ticket tenant agree; owned message cannot lose its ticket link. |
| `conversations_active_ticket_consistent` | `conversations` | Active ticket belongs to that conversation and tenant; historical conversation cannot activate a private ticket. |
| `notifications_ticket_owner_consistent` | `notifications` | Notification tenant matches the ticket tenant; no private ticket without owner. |

The assignee trigger validates writes. A membership suspended **after** an
assignment does not delete the historical assignment; the future tenant service
(2.5C/2.5E) must revalidate the membership when the assignment is used. This is
a documented residual, not an ownership change.

## Folios

- The global `uq_tickets_folio` was replaced by `uq_tickets_tenant_folio` plus
  `uq_tickets_historical_folio` (partial `WHERE tenant_id IS NULL`).
- Two tenants may use the same folio. Inside one tenant it stays unique.
- Historical folios remain unique and unchanged.
- `TicketService` now checks collisions with `(folio, tenantId)` and retries.
- A folio is never an authorization identifier. The generation algorithm is
  unchanged; tenant-aware generation hardening remains for 2.5C.

## Notifications

`Notification` now has a tenant owner and a composite FK to the ticket. The
durable realtime envelope derives the owner from the conversation row
(`RealtimeNotifier`) and the projector persists it. The platform feed
(`GET /api/v1/admin/notifications`) is restricted to `tenant_id IS NULL`; a
private notification is not delivered globally. Full tenant-aware delivery
belongs to 2.5F.

## Historical compatibility

- `tenant_id` stays nullable and all new integrity objects are `NOT VALID`
  where they reference historical rows.
- Triggers are scoped to ownership columns, so ordinary updates of a
  historical row keep working.
- `pnpm tickets:ownership-report` is read-only and classifies rows as
  consistent, unambiguous, ambiguous, partial, historical or cross-linked.
  `--apply` is rejected.
- `VALIDATE CONSTRAINT` and `NOT NULL` require an authorized regularization
  decision after that report. No ownership is inferred from folio, phone,
  email or assignee.

## Legacy containment

Until 2.5C, every existing ticket consumer is treated as historical:

- Ticket list, detail and per-conversation history return only rows whose
  ticket, conversation and citizen have no owner.
- `assignTicket`, `closeTicket`, `updateStatus` and by-id reads reject owned
  tickets (`TICKET_TENANT_SCOPE_REQUIRED`).
- The legacy ticket-message view returns 404 for an owned ticket.
- The total cache key includes the partition (`historical` today).
- Analytics counts only historical tickets.
- The notification feed shows only historical notifications.
- AI tools and the bulk worker inherit the mutation guard; they cannot act on
  an owned ticket without a tenant scope.

## Verification

| Check | Result |
| --- | --- |
| Fresh migration from empty database | PASS (full PG suite) |
| Upgrade from 73 with legacy fixtures | `ticket-tenant-upgrade.postgres.test.ts` 3/3 |
| Ticket integrity suite | `ticket-tenant-integrity.postgres.test.ts` 32/32 |
| Legacy containment unit suite | `ticket-ownership-containment.test.ts` 6/6 |
| Full PostgreSQL suite on a disposable DB | 27/27 suites, 290 passed, 1 skipped |
| Backend unit suite | 187 suites passed + 1 skipped, 1866 passed, 2 skipped |

## Residual risks

- Existing inconsistent rows are preserved by `NOT VALID`; they are reported,
  not repaired.
- The assignee is checked at write time; membership suspension afterwards is
  handled in 2.5E.
- Notifications already stored with a NULL owner and a private ticket reference
  are not distinguishable in the legacy feed without a backfill.
- No independent security review is available; this is a non-independent
  verification.
- `tickets` capability and tenant ticket routes do not exist yet (2.5D).

## Phase 2.5C update

`TicketRepositoryScope` and mandatory scoping are now implemented
([TICKET_SCOPED_REPOSITORIES.md](TICKET_SCOPED_REPOSITORIES.md)):

- `TicketRepository` and `TicketService` require a runtime-validated scope.
- The legacy 2.5B containment was replaced by explicit historical scopes at
  every legacy construction site, not by an implicit fallback.
- Inbound ingestion and the message service build a verified tenant scope from
  the persisted conversation/line owner; other consumers stay historical or
  blocked.
- Cache partitions and invalidation are tenant-bound.
- `attachMessageToTicket` writes both association mechanisms in one shared
  transaction.
- Migration 75 adds the `notifications.ticket_id` relation so an inconsistent
  historical notification cannot expose a private ticket.
- New PostgreSQL suite `ticket-scoped-repository` (16 tests covering the 23
  required cases); full suite 28/28, 307 passed, 1 skipped.

Remaining for 2.5D: tenant ticket HTTP router, `tenant.tickets.read` /
`tenant.tickets.manage`, and the `tickets` capability (disabled by default).

## Phase 2.5F: notification recipient

`notifications.recipient_user_id` is an explicit delivery address, distinct
from `tenant_id` (owner) and `assigned_user_id` (resource snapshot). It is
nullable: a row without a recipient is retained history delivered to no feed.
The recipient must be an active member of the owner tenant at write time (DB
trigger), and is revalidated against membership/user/permission when the feed is
read. `read_at` is per delivered row and can only be set through the recipient
and owner predicates.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Ownership constraints were re-verified; no new migration was required in 2.5G.
