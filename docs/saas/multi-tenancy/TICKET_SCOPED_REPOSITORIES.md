# Ticket scoped repositories and services (Phase 2.5C)

Status: **implemented and verified in disposable PostgreSQL**. 2.5D adds the
tenant ticket HTTP boundary, ticket RBAC and the `tickets` capability; see
[TICKET_HTTP_AUTHORIZATION.md](TICKET_HTTP_AUTHORIZATION.md). No tenant is
enabled.

## 1. Scope contract

`backend/src/repositories/ticket-scope.ts` defines
`TicketRepositoryScope`, modelled on `MessagingRepositoryScope`:

| Kind | Origin | Access |
| --- | --- | --- |
| `tenant` | Resolved `TenantContext` | `read` or `write` |
| `verified-tenant` | Trusted server code with a persisted owner | `read` or `write` |
| `platform-historical` | Explicit legacy/platform operation | `read` or `write` |
| `infrastructure` | Routing/identity lookup before a tenant is known | no ticket records |

Rules:

- The scope is mandatory. There is no constructor without it.
- The scope object is branded with a private symbol and frozen.
- Runtime validation rejects plain objects, forged JSON and tampered scopes.
- There is no optional `tenantId` parameter and no implicit historical fallback.
- `withTicketScope` merges the tenant **last**, so caller filters cannot override it.
- A write scope can perform internal reads; a read scope can never write.
- `infrastructure` cannot read or write ticket records.
- A tenant scope proves active workspace membership. Ticket RBAC and the
  `tickets` capability are deliberately not implemented here (2.5D), and no
  tenant ticket route is mounted, so a tenant scope cannot be reached from
  HTTP yet.

## 2. TicketRepository

Constructor: `new TicketRepository(prisma, scope)`.

Every data method calls `requireTicketRead` or `requireTicketWrite` before
touching Prisma. `withScope(scope)` returns a new repository over the same
client. `runInTransaction` keeps the scope for the transaction client.

Adapted methods: `findConversationById`, `findCitizenById`,
`findConversationContact`, `findActiveTicketByConversation`, `createTicket`,
`setConversationActiveTicket`, `setMessageTicketId`, `findTicketMessage`,
`findTicketById`, `findRecentByCitizen`, `createTicketMessage`, `updateTicket`,
`closeActiveByConversation`, `listByConversation`, `listTickets`,
`listTicketsPage`, `countTickets`, `findTicketWithRelations`.

Guarantees:

- Parent lookups are filtered by the scope tenant (or `NULL` for historical).
- Ticket reads/writes always carry the scope tenant in the `where`.
- `createTicket` forces the scope tenant and rejects a requested different owner.
- `createTicketMessage` resolves both the ticket and the message in the scope
  and rejects a message from another conversation before writing.
- `updateTicket` uses `where: { id, tenantId }` and maps a missing row to 404.
- Includes are filtered: a historical ticket whose conversation or citizen is
  private is not returned.
- No global method is reachable from a tenant service.

## 3. TicketService

Constructor: `new TicketService(repositoryOrPrisma, scope, notifier?, prisma?, inExistingTransaction?, correlationId?)`.

- `forScope(scope)` returns a new service for another authorized partition and
  does not mutate the receiver.
- `inTransaction(tx, correlationId)` preserves the scope.
- `createTicket` validates the write scope, derives the owner from persisted
  parents, and requires the derived owner to equal the scope partition.
- Every read/mutation validates its access level and resolves the resource
  through the scoped repository.
- Ownership derivation is not authorization: a Tenant A scope cannot use
  Tenant B parents even if those parents are internally consistent.

## 4. Folios

- Uniqueness: `(tenant_id, folio)` plus a partial historical index.
- Generation is unchanged (`timestamp + line + phone`); no `count + 1` or
  `max + 1`.
- The service pre-checks collisions inside `(folio, tenant)`.
- The unique index is the concurrency authority; `P2002` is bounded to 5
  attempts with a +1 second timestamp. In an existing transaction the ingress
  advisory lock plus whole-transaction retry handles the race.
- A folio is never an authorization identifier.
- PostgreSQL concurrency test: one winner for the same tenant/folio; both
  tenants succeed with the same folio.

## 5. Cache

`ticket-total-cache.ts` keys start with the partition (`tenantId` or
`historical`) and every filter that affects the count. Mutations invalidate only
their own partition. TTL remains 30 seconds. A tenant never reads another
tenant's total, and historical totals are never a fallback.

## 6. Transactions

- `createTicket` creates the ticket and sets `conversation.activeTicketId` in
  one transaction.
- `attachMessageToTicket` writes `TicketMessage` and `messages.ticket_id` in
  one shared transaction when the caller has none; an existing transaction is
  reused.
- Durable close updates the ticket, clears the conversation pointer and writes
  the realtime outbox event in one transaction, all filtered by tenant.
- Ingress already creates the ticket, message and association inside one
  transaction.

## 7. Consumers

| Consumer | File | Previous scope | New scope |
| --- | --- | --- | --- |
| Legacy ticket HTTP | `routes/index.ts`, `tickets.controller.ts` | none | explicit historical (`write`) |
| Conversation ticket history | `routes/conversations.routes.ts` | none | explicit historical |
| Citizen recent tickets | `citizens.controller.ts` | none | explicit historical |
| Conversations transfer/close | `conversations.service.ts` | none | explicit historical |
| Inbound ingestion | `inbound-ingestion.service.ts` | none | per-event verified tenant, or historical when the line has no tenant |
| Message service | `message.service.ts` | none | per-conversation verified tenant, or historical |
| AI runtime/tools | `ai-runtime.factory.ts` | none | explicit historical (tenant-aware AI is blocked) |
| Campaign message sync | `campaign-message.service.ts` | none | explicit historical |
| Bulk worker | `worker.ts` | none | explicit historical; tenant items are not processed |

Blocked consumers: tenant ticket HTTP API, `tickets` capability, tenant
analytics, tenant notification delivery, tenant-aware AI tools and bulk actions.
They remain blocked rather than falling back to a historical scope implicitly.

## 8. Residual risks

- Membership is validated at assignment write time; suspension afterwards is
  revalidated on every tenant request (2.5E), but the historical assignment is
  intentionally preserved.
- Existing inconsistent historical rows are excluded from reads but not
  repaired; no backfill was executed.
- Notification delivery remains platform/historical until 2.5F.
- The orchestrator's get-or-create + attach pair is not one transaction when it
  runs outside ingress (pre-existing TODO).
- No independent security review is available.

## 9. 2.5D status

Tenant ticket HTTP router, `tenant.tickets.read`/`tenant.tickets.manage`
permissions and the `tickets` capability (disabled by default) are implemented.
`ticket-scope.ts` now validates ticket RBAC for tenant scopes (manage implies
read; read never writes).
`tenant-tickets-http.postgres.test.ts` covers the HTTP negative matrix.

## 10. 2.5E additions

`TicketRepository` gained tenant-scoped, narrowly typed methods used only by
assignment/transfer:

- `lockTicketForAssignment(ticketId)` — `SELECT ... FOR UPDATE` inside the
  caller's transaction.
- `findDepartmentAssignmentTarget(slug)` — minimal department projection of the
  authorized tenant (`id, slug, name, isActive, serviceSchedule, tenant.timezone`).
- `findAssigneeAuthorization(userId)` — reuses
  `resolveTenantMemberAuthorization` to rebuild membership status, user state
  and permissions from persisted rows.
- `updateTicketForAssignment(ticketId, data)` — conditional update on
  `status <> 'CLOSED'`.
- `setConversationDepartment(conversationId, slug)` — keeps
  `conversations.assigned_dept` aligned in the same transaction.

All of them call `requireTicketRead`/`requireTicketWrite` first and merge the
tenant scope explicitly. No new scope kind, no optional tenant id and no default
scope were introduced. See
[TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md).

## Phase 2.5F note

The scoped repository is unchanged as an authorization boundary. 2.5F adds the
tenant notification consumer and the combined get-or-create + attach operation,
which keeps the same branded scope and never opens a nested interactive
transaction. See
[TICKET_NOTIFICATIONS_AND_EVENTS.md](TICKET_NOTIFICATIONS_AND_EVENTS.md).

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
No scope widening was found; the media fix reuses the existing branded scopes.
