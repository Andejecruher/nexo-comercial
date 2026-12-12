# Ticket HTTP authorization and tenant capabilities (Phase 2.5D/2.5E)

Status: **implemented and verified in disposable PostgreSQL** for the tenant
ticket HTTP boundary, ticket RBAC, the `tickets` capability, internal producer
containment and (2.5E) assignment, transfer and membership revalidation. This is
**not** a commercial enablement: no tenant has the `tickets` capability enabled,
and the Owner never receives ticket permissions automatically.

2.5E policy and evidence: [TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md).

## 1. Permissions

| Slug | Grants | Never grants |
| --- | --- | --- |
| `tenant.tickets.read` | List, detail and messages of an owned ticket | Create, status change, close, assignment, transfer, CRM or messaging |
| `tenant.tickets.manage` | Create, status transition, close, assign/reassign/unassign and transfer (and reads of the same tenant) | CRM or messaging permission, capability |

Both are catalogue rows (`permissions`), included in
`TENANT_ASSIGNABLE_PERMISSION_SLUGS` and in the core seed. They are **not**
attached to the Owner role or to platform roles. `tenant.workspace.read` is
required to resolve a context but never authorizes tickets.

## 2. Capability

`tickets` is part of the closed `TenantCapabilityKey` catalog and of the safe
snapshot (`capabilities.tickets`, always present, default `false`). Absence of a
row means disabled; there is no automatic grant. It is enabled only through the
existing audited `SUPER_ADMIN` capability endpoint. No global environment gate
was added: ADR-002 reserves global gates for external operational dependencies
and tickets has none in this phase.

Capability and RBAC are independent:

```
JWT → TenantContext → tickets capability → tenant.tickets.* → controller
    → TicketService(scope) → TicketRepository(scope)
```

## 3. Implemented routes

Base: `/api/v1/tenant/tickets`. `X-Tenant-ID` is a context request only.

| Method | Path | Permission | Capability | Scope |
| --- | --- | --- | --- | --- |
| GET | `/` | `tenant.tickets.read` | `tickets` | tenant read |
| GET | `/:ticketId` | read | `tickets` | tenant read |
| GET | `/:ticketId/messages` | read | `tickets` | tenant read (ticket verified first) |
| POST | `/` | `tenant.tickets.manage` | `tickets` | tenant write |
| PATCH | `/:ticketId/status` | manage | `tickets` | tenant write |
| POST | `/:ticketId/close` | manage | `tickets` | tenant write |
| POST | `/:ticketId/assign` | manage | `tickets` | tenant write |
| POST | `/:ticketId/transfer` | manage | `tickets` | tenant write |

Every handler builds its own service from the resolved `TenantContext`;
read handlers never reuse a write service. Filters, search, sorting,
pagination, `citizenId`, `departmentSlug`, `assignedUserId` and `status` only
narrow the authorized partition.

## 4. Blocked operations

These routes answer `409 TICKET_OPERATION_BLOCKED` and perform no write:

| Method | Path | Reason |
| --- | --- | --- |
| POST | `/:ticketId/reopen` | The FSM has no regressions |
| DELETE | `/:ticketId` | No physical deletion; traceability must be preserved |

Tenant analytics, tenant notification delivery, bulk actions and tenant-aware AI
tools remain blocked (2.5F). The legacy notification and analytics surfaces stay
historical-only. Assignment during creation is not exposed.

## 5. Request validation and DTOs

Zod validates UUID path/query ids, enums, pagination bounds (page ≤ 500, limit
≤ 50 for lists, ≤ 100 for messages), search/department length and closable
fields. Unknown body fields are stripped: `tenantId`, `assignedUserId`, owner,
actor and audit fields can never influence authorization or be mass-assigned.

Responses are built from scoped queries only. The ticket DTO exposes ticket,
conversation, citizen and department context already owned by the tenant; it
does not expose `tenantId`, credentials, tokens, storage keys or another
tenant's ids. Foreign resources share an opaque `404 TICKET_NOT_FOUND`.

## 6. Creation and state changes

- Creation resolves conversation and citizen inside the write scope, derives
  the owner from persisted parents, requires it to equal the scope partition,
  validates the department in the tenant, preserves the one-active-ticket rule
  and generates the folio with the existing tenant-scoped concurrency logic.
- Status changes reuse the FSM (`OPEN → IN_PROGRESS → RESOLVED → CLOSED`).
  Invalid transitions are `409 INVALID_TICKET_TRANSITION`.
- Close uses `closeActiveTicketByRef`, rejects an already closed ticket and
  clears `conversations.active_ticket_id` for the same tenant.
- A duplicate active ticket is `409 TICKET_ALREADY_ACTIVE`.

## 7. Internal producers

| Producer | Effect after 2.5D |
| --- | --- |
| Inbound ingestion | Creates the message with its tenant owner; creates/attaches a ticket only when the tenant `tickets` capability is enabled. With it disabled, no ticket, no assignee, no ticket event, and the inbound message/webhook still succeeds. |
| MessageService (legacy/template path) | Skips ticket creation for a tenant-owned conversation when the capability is disabled; historical rows keep the explicit historical scope. |
| Orchestrator, AI tools, bulk worker, campaigns | Still run under explicit historical scopes; tenant-owned tickets are unreachable and remain blocked (2.5F). |
| Notification projector | Unchanged; tenant-aware delivery remains 2.5F. |

A missing capability service is treated as disabled for tenant-owned producers
(default deny). Historical (`tenant_id IS NULL`) rows are not a tenant module and
keep their explicit historical behavior; they are never used as a fallback for a
tenant.

## 8. Migration and tests

Migration `00000000000076_ticket_capability_and_permissions` adds the enum value
and the two permission catalogue rows only. It creates no capability row and no
grant.

Evidence:

- `tenant-tickets-http.postgres.test.ts` (39 tests): auth/context, capability,
  RBAC independence, tenant reads, repeated folios, counts/cache partition,
  nested relations, creation with foreign parents, body manipulation, foreign
  update/close, FSM, blocked operations, legacy containment and inbound with
  tickets disabled.
- `ticket-ownership-containment.test.ts`: scope RBAC (read never writes, manage
  implies read, workspace permission does not authorize).
- `tenant-capability-catalog.test.ts`: closed catalog and default-deny snapshot.
- Full unit suite, isolated PostgreSQL suites, fresh migration, seed idempotency
  and upgrade regression pass. The shared local database is stale and eight
  pre-existing shared-DB suites fail on missing columns; they are not run
  against an updated shared database because that is explicitly out of scope.

## 9. Limitations and 2.5F dependencies

- Assignment, transfer and assignee suspension are implemented in 2.5E; notification delivery and distributed revocation remain for 2.5F.
- The get-or-create + attach pair outside ingress is still not one transaction;
  the new HTTP endpoints do not depend on it.
- Tenant notification delivery, realtime ticket events, analytics and AI/bulk
  processing remain 2.5F.
- No independent security review is available (2.5G).
- No tenant is enabled; this document is not a commercial approval.

## Phase 2.5F notification boundary and cross-domain policy

### Tenant notification routes

`/api/v1/tenant/notifications` is mounted with the same chain as tickets:
JWT → TenantContext → `tickets` capability → `tenant.tickets.read|manage`.
The feed additionally requires `recipient_user_id = authenticated user`,
`tenant_id = selected workspace`, and a ticket that still belongs to the tenant
and is assigned to that user. Counts and read operations use the same predicate.
A foreign id is an opaque 404. This boundary is ticket-only.

### Effective contract of `GET /api/v1/tenant/tickets/:ticketId/messages`

Current behavior: a user holding only `tenant.tickets.read` (or manage) and the
`tickets` capability can read the message bodies associated with a ticket they
own, **even without `tenant.messaging.read` and without the messaging
capability**. The route resolves the ticket inside the ticket scope first, then
uses a server-derived `verifiedTenantMessagingScope` for the same tenant; no
request value can name another tenant.

This is recorded as an explicit product decision: the ticket conversation is
part of the ticket record, and the projection is limited to messages linked to
that owned ticket. It does not grant the messaging realtime room, the messaging
inbox, outbound send, or arbitrary conversation access. `verified-tenant` is not
used to widen the user's permissions: it is a server-side scope for the single
resource already authorized by the ticket domain.

Residual risk to decide in 2.5G: the same projection signs media URLs for those
messages, which touches the multimedia domain. If ticket-only access to media
is not desired, the projection must be narrowed (text-only) or require
`tenant.messaging.read` plus the messaging media capability. No such change was
made in 2.5F.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The messages route now withholds signed media URLs unless messaging read and messaging_media are both authorized (67 HTTP ticket tests).
