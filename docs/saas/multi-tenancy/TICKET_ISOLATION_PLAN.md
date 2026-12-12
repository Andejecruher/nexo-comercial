# Ticket isolation plan (Phase 2.5A design)

Status: **2.5A design; 2.5B, 2.5C, 2.5D and 2.5E implemented and verified in
disposable PostgreSQL. 2.5F partially implemented (notifications, ticket
realtime rooms, orchestrator atomicity); distributed revocation, bulk actions and
AI/handover consumers remain pending or blocked. 2.5G remains pending. No tenant
is enabled.**

2.5E implementation: [TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md).
2.5F implementation: [TICKET_NOTIFICATIONS_AND_EVENTS.md](TICKET_NOTIFICATIONS_AND_EVENTS.md).

Companion documents:
- [Ticket domain audit](TICKET_DOMAIN_AUDIT.md)
- [Ticket security matrix](TICKET_SECURITY_MATRIX.md)

## 1. Objective and invariants

A ticket and everything hanging from it must belong to exactly one tenant, and
no tenant may read or mutate another tenant's ticket even with a valid UUID.

Non-negotiable invariants:

1. `tickets.tenant_id` is the persistent owner. Once set it cannot be cleared
   or reassigned.
2. A ticket's conversation, citizen, department, assignee, messages,
   attachments and notifications resolve to the same tenant.
3. An assignee has an **active** `TenantMembership` in the ticket tenant.
4. Transfers (conversation assignment/transfer) never cross tenants.
5. Closed/historical tickets keep their owner forever.
6. Asynchronous events rebuild ownership from persisted rows, never from the
   payload.
7. A missing owner is never treated as "historical by accident". Historical
   means explicitly `tenant_id IS NULL` under an explicit platform scope.
8. A permission never enables a module: capability availability is separate.
9. No optional `tenantId` parameter and no default scope in a repository.

## 2. Ownership model

```mermaid
flowchart TD
  Line[CommunicationLine tenant] --> Conv[Conversation tenant]
  Citizen[Citizen tenant] --> Conv
  Conv --> Ticket[Ticket tenant]
  Citizen --> Ticket
  Ticket --> TM[TicketMessage]
  Message[Message tenant] --> TM
  Ticket --> Notif[Notification tenant]
  Membership[TenantMembership active] --> Assign[Ticket assignee]
  Department[Department tenant] --> Ticket
```

Ownership rules:

- **Creation:** the ticket owner is the conversation owner. The conversation
  owner must equal the citizen owner. If either parent is historical
  (`NULL`), the ticket is historical (`NULL`) and only the explicit platform
  scope can see it.
- **Department:** `tickets.department_slug` must resolve to a `Department` of
  the same tenant (`(tenant_id, slug)` is already unique).
- **Assignee:** `assigned_user_id` must be a user with an active membership in
  the ticket tenant. Suspension after assignment is revalidated on read/write
  of tenant operations; the database trigger covers new writes.
- **Attachments:** reachable only through messages. The message, its
  conversation and the ticket must agree on tenant; the attachment's own
  tenant must agree as well.
- **Transfers:** there is no ticket transfer entity. Conversation transfers
  use `Assignment` (already tenant-scoped) and ticket reassignment mutates
  `assigned_user_id`/`department_slug`. Both must be tenant-validated. No new
  transfer subsystem is introduced in this phase.
- **History:** there is no ticket history table. Closed ticket rows,
  `TicketMessage`, `Notification` and durable `RealtimeOutboxEvent` rows are
  the available history. All of them must preserve the owner. A dedicated
  append-only ticket history table is explicitly **not** part of 2.5; it would
  be a product decision, not an isolation requirement.
- **Async:** `InboxEvent`, `OutboxEvent` and `RealtimeOutboxEvent` already have
  tenant owners. Ticket events derive the tenant from the conversation row in
  `RealtimeNotifier`; the payload is never authoritative.

## 3. Scope strategy

### 3.1 Decision

Create a dedicated **`TicketRepositoryScope`** modelled on
`MessagingRepositoryScope` (branded object, runtime validation, four kinds),
rather than reusing the CRM or messaging scope types.

Why not reuse directly:

- CRM scope has only `read`/`write` and a `tenantId`-only merge; tickets need
  the historical partition and an infrastructure kind.
- Messaging scope is tied to messaging permissions; using it for tickets would
  silently couple ticket authorization to `tenant.messaging.read`.
- A shared generic primitive would require refactoring two already verified
  scopes. That is a regression risk with no security benefit in this phase.

Why not a third authorization system: this is the **same pattern**, same
runtime-validation rules, same "tenant id merged last" contract, and the same
authorization chain. Consolidation into a generic scope helper can be
evaluated later, after ticket isolation is accepted.

### 3.2 Scope kinds

| Kind | Origin | Allowed |
| --- | --- | --- |
| `tenant` | Resolved `TenantContext` + ticket permission | Read/write inside that tenant only |
| `verified-tenant` | Trusted server code with a persisted owner (inbound line, queued event, worker-owned row) | Read/write inside that tenant; never built from request input |
| `platform-historical` | Explicit compatibility operation | Only `tenant_id IS NULL` rows; never a send/write of tenant data |
| `infrastructure` | Routing/identity lookups before a tenant is known | Cannot read or write ticket records |

Access levels: `read` and `write`. A write scope implies read of the same
tenant; the reverse is never true.

### 3.3 Repository contract

- `TicketRepository` constructor **requires** a scope. There is no default.
- Every data method calls `requireTicketRead(scope)` or
  `requireTicketWrite(scope)` before touching Prisma.
- `withTicketScope(scope, where)` merges `tenantId` **last**, so client filters
  can never override it.
- Historical reads use `tenantId: null` explicitly, never as a fallback for a
  missing tenant.
- `TicketService` receives the scope and propagates it to every repository
  instance, including transaction clients (`inTransaction`).
- The in-process total cache key includes the tenant partition
  (`ticket-total-cache.ts` currently does not).

## 4. Authorization

### 4.1 Permissions

Add only what real operations need, in the shared `Permission` catalogue:

| Slug | Module | Grants |
| --- | --- | --- |
| `tenant.tickets.read` | `tenant` | List, detail and ticket messages inside the authorized tenant |
| `tenant.tickets.manage` | `tenant` | Assign, reassign department, change status and close |

`tenant.workspace.read` is required to resolve a context but never grants
ticket access. Existing platform permissions (`tickets.view`, `tickets.create`,
`tickets.update`, `tickets.delete`, `conversaciones.view`) remain platform-only
and are not reused for tenant routes.

### 4.2 Capability

Add `tickets` to the closed `TenantCapabilityKey` catalog and snapshot
(`backend/src/services/tenants/tenant-capability.catalog.ts`), default
**disabled**. Absence of a row means disabled. It is never auto-granted to the
Owner. Enabling it is an explicit audited administrative action.

### 4.3 Chain

```
Authentication (JWT)
  → TenantContext (active user + active membership + tenant status)
  → tenant.tickets.read | tenant.tickets.manage
  → tickets capability (module availability, default deny)
  → controller
  → TicketService(scope)
  → TicketRepository(scope)
```

### 4.4 HTTP surface

New tenant routes under `/api/v1/tenant/tickets`:

| Method | Path | Permission | Capability |
| --- | --- | --- | --- |
| GET | `/` | `tenant.tickets.read` | `tickets` |
| GET | `/:ticketId` | read | `tickets` |
| GET | `/:ticketId/messages` | read | `tickets` |
| PATCH | `/:ticketId` (priority/status) | manage | `tickets` |
| POST | `/:ticketId/assign` | manage | `tickets` |
| POST | `/:ticketId/close` | manage | `tickets` |

Legacy `/api/v1/tickets` and `/api/v1/conversations/:id/tickets` are not a
fallback. They keep the platform guard but must run with
`platform-historical` scope, so tenant-owned tickets return 404/empty exactly
like the legacy attachment route does today. The same rule applies to
`/api/v1/analytics/tickets` (historical only) until a tenant analytics surface
exists.

`/api/v1/admin/notifications` must become tenant-scoped (or be split into a
tenant feed and an explicit historical feed). A global feed of tenant ticket
metadata is not acceptable.

## 5. Migration plan (2.5B)

Expand → migrate → validate → contract. Additive only; no applied migration is
edited. No real-data backfill is executed in this phase.

### 5.1 Schema changes

1. `tickets.tenant_id UUID NULL`
   - FK → `tenants(id)` ON DELETE RESTRICT ON UPDATE NO ACTION.
   - Index `tickets_tenant_id_idx`.
   - Unique `(tenant_id, id)` for composite references.
   - Immutability trigger: once non-null, cannot become null or change.
2. `notifications.tenant_id UUID NULL`
   - FK → `tenants(id)` ON DELETE RESTRICT.
   - Index `(tenant_id, occurred_at, id)`.
   - Immutability trigger.
3. Composite foreign keys (`NOT VALID` to preserve historical rows):
   - `tickets(tenant_id, conversation_id)` → `conversations(conversation_tenant_id, id)` ON DELETE CASCADE.
   - `tickets(tenant_id, citizen_id)` → `citizens(citizen_tenant_id, id)` ON DELETE CASCADE.
   - `messages(tenant_id, ticket_id)` → `tickets(tenant_id, id)` ON DELETE RESTRICT.
   - `notifications(tenant_id, ticket_id)` → `tickets(tenant_id, id)` (or a
     consistency trigger if the FK is kept single-column).
   - `tickets(tenant_id, department_slug)` → `departments(department_tenant_id, slug)` ON DELETE RESTRICT.
4. Consistency triggers for new/updated rows:
   - Ticket: if `tenant_id` is non-null, conversation tenant and citizen
     tenant must both equal it and be non-null; if `tenant_id` is null, no
     tenant is invented.
   - `TicketMessage`: ticket tenant must equal message tenant and the message
     conversation must equal the ticket conversation.
   - `Message.ticket_id`: cannot be cleared while `tenant_id` is non-null.
   - `Conversation.active_ticket_id`: if non-null, ticket tenant must equal
     conversation tenant.
   - `Ticket.assigned_user_id`: active membership required when ticket tenant
     is non-null.
   - `Notification.ticket_id`: tenant must match the ticket tenant.
5. Uniqueness:
   - Drop the global `uq_tickets_folio`.
   - Create `uq_tickets_tenant_folio` on `(tenant_id, folio)`.
   - Create a partial unique `uq_tickets_historical_folio` on `(folio)`
     `WHERE tenant_id IS NULL` (NULL tenant rows do not collide in the
     composite key).
6. Indexes for the scoped list:
   - `(tenant_id, status, updated_at, id)`
   - `(tenant_id, assigned_user_id, updated_at, id)`
   - `(tenant_id, department_slug, updated_at, id)`
   - `(tenant_id, citizen_id)`
   - `(tenant_id, conversation_id, status)`
7. Permission catalogue rows: `tenant.tickets.read`, `tenant.tickets.manage`
   (never attached to the Owner role). Capability enum value `tickets`.

### 5.2 Backfill

A new explicit, idempotent, dry-run-first script
(`backend/scripts/migrations/backfill-ticket-tenant-ownership.ts`):

- Default is dry-run; `--apply` is required to write.
- Only assigns a tenant when `conversations.conversation_tenant_id` and
  `citizens.citizen_tenant_id` are both non-null **and equal**. Never from
  phone, name, folio or department.
- Reports ambiguous rows (parents disagree, both null, one null) and leaves
  them `NULL`.
- Is idempotent (only updates `tenant_id IS NULL` rows), auditable (run id,
  counts, sample ids) and refuses to run on production without explicit
  authorization.
- Does not touch `notifications` rows without an unambiguous conversation.

### 5.3 Historical compatibility

- `tenant_id` stays nullable. Historical rows remain readable only through
  the explicit historical scope.
- All new constraints are `NOT VALID`; PostgreSQL still checks every new or
  updated row.
- Triggers are defined `BEFORE INSERT OR UPDATE OF <ownership columns>` so an
  ordinary status update of a historical row does not revalidate it.
- No historical row is assigned by guesswork.

### 5.4 Drift and tooling risks

- `uq_tickets_one_active_per_conversation` is SQL-only; Prisma cannot express
  it. Every `prisma migrate diff` must be reviewed so it does not try to drop
  it.
- Changing `uq_tickets_folio` requires updating `schema.prisma` in the same
  change as the migration.
- Prisma may not model partial indexes; keep them documented next to the
  migration.
- Composite FKs and triggers are SQL-only. `prisma validate` is not evidence
  that PostgreSQL has them; a disposable PostgreSQL test is.
- Circular relation `conversations.active_ticket_id ↔ tickets.conversation_id`
  requires ordered migration steps (tickets first, then the pointer trigger).

### 5.5 Seeders

- Add the two tenant ticket permissions to the permission seed only if the
  seed is the source of the catalogue; otherwise use a migration like 72.
- Never grant them to the Owner role.
- No ticket demo data with a guessed tenant.

## 6. Asynchronous processing plan

| Producer | Change | Blocked until |
| --- | --- | --- |
| Inbound ingestion | Pass the verified line tenant to `TicketService`; create the ticket with that owner | 2.5B + 2.5C |
| Orchestrator | Load the conversation owner and use a `verified-tenant` scope; historical conversations use the explicit historical scope | 2.5C |
| AI tools | Inherit the execution tenant; resolve `ticketId` inside the scope; never trust a model-provided tenant | 2.5C |
| Conversation close/restart | Already bounded by the messaging scope; add ticket owner assertions | 2.5C |
| Bulk worker | Rebuild the conversation owner per item and require the actor's membership/permission; otherwise leave tenant-owned items blocked | 2.5F |
| Notifications | Project `tenant_id` from the conversation; tenant-scoped feed | 2.5B + 2.5F |
| Realtime | Keep deriving tenant from the conversation row; add ticket-event tests | 2.5F |
| Analytics | Historical-only until a tenant analytics surface exists | 2.5D |
| Outbox | No change; ticket events are not outbound messaging intents | n/a |

No parallel queue or worker is introduced. The existing `InboxEvent`,
`OutboxEvent` and `RealtimeOutboxEvent` are reused.

## 7. Checkpoints

Each checkpoint is independently reviewable and leaves the system in a safe
state. None enables a tenant.

### 2.5B — Data ownership and PostgreSQL integrity

**Result: implemented and verified.** Migration
`00000000000074_ticket_tenant_ownership`; see
[TICKET_DATA_OWNERSHIP.md](TICKET_DATA_OWNERSHIP.md).

Implementation decisions that refine this plan:

- `TicketMessage` did **not** get a `tenant_id`; a trigger enforces
  ticket/message/conversation agreement.
- `messages.ticket_id` keeps its single FK (ON DELETE SET NULL) for historical
  rows and gains a composite FK with `ON DELETE RESTRICT` plus a trigger that
  forbids clearing the link on an owned message.
- `conversations.active_ticket_id` uses a trigger instead of a composite FK,
  because a composite `ON DELETE SET NULL` would also clear the conversation
  tenant. The existing single FK and the tenant-immutability trigger remain.
- Folio uniqueness became `(tenant_id, folio)` plus a partial historical index.
- No `tickets` capability or tenant permission was added; that belongs to 2.5D.
- The backfill is a read-only report (`pnpm tickets:ownership-report`); no
  ownership was assigned.

- **Scope:** schema, one additive migration, backfill script (dry-run), PG
  tests. No service or HTTP change.
- **Dependencies:** 2.5A accepted.
- **Files:** `backend/prisma/schema.prisma`, new migration under
  `backend/prisma/migrations/`, `backend/scripts/migrations/backfill-ticket-tenant-ownership.ts`,
  `backend/src/__tests__/postgres/ticket-tenant-integrity.postgres.test.ts`.
- **Changes:** section 5.1–5.3.
- **Tests:** migrate a disposable PostgreSQL database from the current chain;
  cross-tenant ticket insert rejected; cross-tenant ticket/message rejected;
  tenant cannot be cleared/reassigned; historical rows stay NULL and readable;
  folio uniqueness per tenant; assignee without membership rejected;
  department of another tenant rejected; backfill dry-run reports ambiguity.
- **Acceptance:** no new cross-tenant ticket or ticket-message can be written;
  no historical ownership is invented; all constraints verified in real
  PostgreSQL; no real-data backfill.
- **Risks:** lock time on large tables, cyclic FK ordering, Prisma drift on
  partial indexes.
- **Blockers:** disposable PostgreSQL; authorization for any real backfill.

### 2.5C — Scoped repositories and services

**Result: implemented and verified.** See
[TICKET_SCOPED_REPOSITORIES.md](TICKET_SCOPED_REPOSITORIES.md).

Implementation decisions:

- Dedicated `TicketRepositoryScope` following the messaging pattern; no reuse
  of CRM/messaging permissions and no new authorization system.
- Tenant scope validates active membership/tenant only; ticket RBAC and
  capability are 2.5D and no tenant route is mounted.
- `forScope(scope)` replaces the implicit singleton for multi-tenant producers;
  the receiver is unchanged.
- Legacy consumers receive an explicit historical scope at composition.
- Migration 75 was required for the notification/ticket relation; no other
  schema change was needed.

- **Scope:** `TicketRepositoryScope`, `TicketRepository`, `TicketService`,
  cache key and call-site propagation. No HTTP surface yet.
- **Dependencies:** 2.5B.
- **Files:** `backend/src/repositories/ticket-scope.ts`,
  `backend/src/repositories/ticket.repository.ts`,
  `backend/src/services/tickets/ticket.service.ts`,
  `backend/src/services/tickets/ticket-total-cache.ts`, call sites in ingress,
  orchestrator, message service, AI runner and bulk worker.
- **Changes:** mandatory scope, runtime validation, tenant merged last,
  historical scope explicit, no default. Creation persists the owner.
- **Tests:** unit scope forgery tests; PG two-tenant repository tests
  (list/detail/update/assign/close); historical partition isolation; no scope
  throws.
- **Acceptance:** every ticket repository method is bounded by the scope; a
  forged plain object cannot impersonate a scope; historical scope never sees
  tenant rows; a tenant scope never sees historical rows.
- **Risks:** many call sites; transaction clients must keep the scope;
  behavior change for legacy consumers.
- **Blockers:** 2.5B.

### 2.5D — HTTP authorization and capabilities

**Result: implemented and verified.** Tenant router
`/api/v1/tenant/tickets`, ticket RBAC, `tickets` capability (default deny),
migration `00000000000076`, HTTP matrix and internal producer containment. See
[TICKET_HTTP_AUTHORIZATION.md](TICKET_HTTP_AUTHORIZATION.md). Assignment,
transfer, reopen and physical deletion are explicitly blocked; tenant
notifications, analytics, AI and bulk actions remain 2.5F. No tenant is enabled.

- **Scope:** tenant ticket router, permissions, `tickets` capability, legacy
  route narrowing, notification/analytics read scoping.
- **Dependencies:** 2.5C.
- **Files:** `backend/src/routes/tenant-ticket.routes.ts`,
  `backend/src/controllers/tenant-ticket.controller.ts`,
  `backend/src/middlewares/tenant-context.middleware.ts` (reuse),
  `backend/src/services/tenants/tenant-capability.catalog.ts`,
  `backend/src/routes/tickets.routes.ts`,
  `backend/src/routes/notifications.routes.ts`,
  `backend/src/routes/analytics.routes.ts`.
- **Changes:** section 4.
- **Tests:** full HTTP matrix (see security matrix): two tenants, dual user,
  owner without permission, no membership, suspended membership, suspended
  tenant, capability disabled.
- **Acceptance:** every tenant route denies the other tenant with 403/404;
  legacy routes never return tenant-owned tickets; no Owner auto-grant; no
  capability enabled by default.
- **Risks:** legacy client breakage; capability activation mistakes.
- **Blockers:** 2.5C; independent security review for enablement.

### 2.5E — Assignments, departments and scheduling

- **Scope:** assignee membership, department ownership, status/close
  semantics, transfer validation. No new history subsystem.
- **Dependencies:** 2.5D.
- **Files:** `TicketService`, `TicketRepository`, `DepartmentRepository`,
  `Assignment`/conversation transfer path, tests.
- **Changes:** assignment requires active membership; department must belong
  to the tenant (service + DB); status transitions keep tenant; close clears
  the conversation pointer only for the same tenant; conversation transfer
  keeps the existing tenant scope.
- **Tests:** assign a user from tenant B (rejected); assign a suspended
  member (rejected); department from tenant B (rejected); transfer does not
  move a ticket; closed ticket keeps owner.
- **Acceptance:** no assignment or transfer crosses tenants; no
  `ON DELETE SET NULL` turns a private resource into historical.
- **Risks:** membership revoked after assignment; resolver must revalidate.
- **Blockers:** 2.5D.

### 2.5F — Notifications and async processing

**Result: partially implemented and verified.** Notifications, ticket realtime
rooms and orchestrator atomicity are implemented; distributed revocation, bulk
actions and AI/handover consumers are not. See
[TICKET_NOTIFICATIONS_AND_EVENTS.md](TICKET_NOTIFICATIONS_AND_EVENTS.md).

- **Scope:** ingress/orchestrator/AI tool context propagation, bulk worker,
  notification projector/feed, realtime ticket events, analytics partition.
- **Dependencies:** 2.5C (and 2.5B for notification ownership).
- **Files:** `inbound-ingestion.service.ts`, `message-orchestrator.service.ts`,
  `ai/runners/internal-tool.runner.ts`, `ai/tools/*ticket*`,
  `bulk-action-worker.service.ts`, `notification-projector.service.ts`,
  `notifications.controller.ts`, `realtime-notifier.service.ts`,
  `ticket-event.builder.ts`, `analytics.service.ts`.
- **Changes:** section 6.
- **Tests:** inbound creates an owned ticket; orchestrator uses the owner;
  AI tool cannot close another tenant's ticket; bulk worker blocks or
  reauthorizes tenant items; notification projection carries tenant; realtime
  event tenant matches conversation; concurrent events do not mix tenants.
- **Acceptance:** every async ticket producer persists or reconstructs a
  verified owner; no worker processes a tenant ticket without context.
- **Risks:** queue retries and concurrent events; AI tool input.
- **Blockers:** 2.5D.

### 2.5G — Security verification and acceptance

- **Scope:** full negative matrix, concurrency, realtime, documentation and
  acceptance report. No enablement.
- **Dependencies:** 2.5B–2.5F.
- **Files:** security matrix, acceptance report, tests, docs.
- **Changes:** none functional; fixes only reproduced defects.
- **Tests:** the complete matrix in `TICKET_SECURITY_MATRIX.md`, including
  two tenants, dual user, suspended membership/tenant, capability disabled,
  historical admin, workers and concurrent events.
- **Acceptance:** all critical/high threats closed or explicitly blocked;
  PostgreSQL evidence; no claim of independent review if unavailable; no
  tenant enabled.
- **Risks:** independent reviewer unavailable; residual 60-second realtime
  revalidation window; membership suspended after assignment.
- **Blockers:** independent security approval before commercial enablement.

## 8. Implementation recommendation

Implement 2.5B first and stop. It is the only checkpoint that can make
cross-tenant ticket rows impossible at the database level, and every later
checkpoint depends on that guarantee. Do not enable the `tickets` capability
for any tenant until 2.5G is accepted and an independent security review is
available.

The recommended order is strictly sequential: 2.5B → 2.5C → 2.5D → 2.5E →
2.5F → 2.5G. Parallelizing 2.5C with 2.5B would produce repository code that
cannot be verified against real constraints.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
All checkpoints 2.5B-2.5G are closed for technical acceptance; 2.5G added media authorization and structured-schedule verification.
