# Ticket assignment, transfer and membership lifecycle (Phase 2.5E)

Status: **implemented and verified** on a disposable, fully migrated PostgreSQL
database and through the real Express application. This is a technical
checkpoint, **not** a commercial approval: no tenant has the `tickets`
capability enabled and nothing was deployed.

Companion documents:
- [Ticket domain audit](TICKET_DOMAIN_AUDIT.md)
- [Ticket isolation plan](TICKET_ISOLATION_PLAN.md)
- [Ticket security matrix](TICKET_SECURITY_MATRIX.md)
- [Ticket HTTP authorization](TICKET_HTTP_AUTHORIZATION.md)

## 1. Validation gate (disposable PostgreSQL)

The recurring failures came from suites connecting to the shared development
database, which was behind the Prisma schema. They were environmental in origin
but were **not** dismissed as such: each one now runs against a freshly migrated
throwaway database.

`backend/src/__tests__/setup/postgres-global-setup.js` creates a uniquely named
database, runs `prisma migrate deploy`, exports its URL through
`NEXO_POSTGRES_URL_FILE` and `DATABASE_URL`, and
`postgres-global-teardown.js` drops only that database. The host must be local;
production is rejected.

- Before: 21/29 suites, 309 passed, 37 failed, 1 skipped.
- After: **29/29 suites, 369 passed, 1 skipped, 0 failed**.

## 2. Eligibility policy

A tenant-scoped assignment (new or reassignment) verifies, in order:

1. Authenticated actor with a resolved `TenantContext`.
2. Active membership of the actor and supported tenant status.
3. `tickets` capability enabled (HTTP boundary and internal producers).
4. `tenant.tickets.manage` for writes; `tenant.tickets.read` or
   `tenant.tickets.manage` for reads (manage implies read).
5. Ticket exists inside the authorized tenant partition (foreign UUID → 404).
6. Ticket is not `CLOSED`.
7. Target user exists, is active and has an **active** `TenantMembership` in
   the ticket tenant.
8. When a department is provided: it belongs to the ticket tenant, is active
   and is inside its service schedule.

Each dimension is distinct:

| Dimension | Source | Does not replace |
| --- | --- | --- |
| Global identity | `users.id` | tenant membership |
| Tenant membership | `tenant_memberships` | permissions |
| Operational permission | tenant role grants | capability |
| Department membership | `departments (tenant_id, slug)` | user membership |
| Availability | `Department.serviceSchedule` / intervals / exceptions | any authorization |

There is no direct user↔department relation in the schema. Departmental
eligibility is therefore the department's tenant ownership and state; a
membership is never treated as proof of department membership, and no new
relation was invented.

No permission is granted to the assignee automatically. Being assignable does
not grant ticket, CRM or messaging access: the assignee still needs their own
active context and permissions to operate the ticket.

## 3. Assignment and reassignment

`TicketService.assignTicket` accepts `userId` (string, `null` to unassign) and
`departmentSlug`, at least one. It runs in one transaction:

1. `SELECT ... FOR UPDATE` on the ticket row (serializes assign/transfer).
2. Scoped existence check and FSM guard (`CLOSED` is terminal).
3. Target eligibility and department validation.
4. Conditional update `WHERE id AND tenant_id AND status <> 'CLOSED'`, so an
   assignment racing a close cannot resurrect a closed ticket.
5. Conversation `assigned_dept` aligned when the department changes.

Errors are controlled and specific:
`TICKET_ASSIGNEE_NOT_MEMBER`, `TICKET_ASSIGNEE_USER_INACTIVE`,
`TICKET_ASSIGNEE_MEMBERSHIP_INACTIVE`, `DEPARTMENT_NOT_FOUND`,
`DEPARTMENT_INACTIVE`, `DEPARTMENT_OUTSIDE_HOURS`, `TICKET_CLOSED`.

`tenantId`, the actor and ticket ownership are never taken from the body.
Historical (`tenant_id IS NULL`) tickets keep their previous legacy behavior
because there is no tenant to validate against.

## 4. Transfers between departments

`TicketService.transferTicket` moves a ticket to another department of the same
tenant. Source and destination are implicitly the ticket/department tenants:
the ticket is resolved through the authorized scope and the department through
`tenant_id = scope tenant`.

- Destination must exist in the tenant, be active and be open.
- Ticket and conversation keep their owner; `tickets.department_slug` and
  `conversations.assigned_dept` are updated in the same transaction.
- Invalid transfers perform no partial write: the ticket update precedes the
  conversation update, and both share the transaction.
- A concurrent close makes the conditional ticket update fail, so the
  conversation is not modified.

**Policy when the current assignee is no longer eligible:** the transfer is
**rejected** with `TICKET_CURRENT_ASSIGNEE_INELIGIBLE`. The assignment is kept
for traceability; the actor must explicitly reassign or unassign first. Nothing
is cleared silently and no automatic reassignment is performed. This differs
deliberately from the legacy conversation handoff (which releases ownership),
because a ticket transfer is a management operation, not a handoff.

## 5. Membership suspension and revocation

- Authorization is rebuilt from PostgreSQL on every request. A suspended
  membership or inactive user loses operational access immediately, even with
  a valid JWT.
- Appearing as `assignedUserId` is **never** an authorization source. The scoped
  repository does not grant access by assignment.
- New assignments to suspended/inactive users are rejected.
- Existing assignments are preserved (the database trigger only validates new
  writes). The detail projection returns a derived
  `assigneeEligibility: { eligible, reason }`, computed from the current state;
  no column or FSM state was added.
- The ticket can always be reassigned by another authorized manager.
- Department transfer with an ineligible assignee is rejected (section 4).

## 6. Departments and schedules

- Department state used for eligibility comes from the ticket tenant partition
  (`Department.tenantId = scope tenant`), through a minimal projection
  (`id, slug, name, isActive, serviceSchedule, tenant.timezone`). It does not
  require `tenant.crm.read` and exposes no CRM data.
- `DepartmentSchedule`, `DepartmentScheduleInterval`, `DepartmentScheduleException`
  and `DepartmentExceptionInterval` remain the CRM-owned source of truth. The
  ticket module evaluates the same `serviceSchedule` projection with the
  existing `parseServiceSchedule` / `isOpenAt` helpers.
- Timezone: the schedule timezone, else the tenant timezone, else
  `America/Mexico_City` (existing default).
- The schedule is a **restriction for department transfer/assignment**,
  matching the existing conversation-transfer rule. It is informational for
  assigning a user without a department. No new scheduling system was created.
- Manual assignment, transfer and the existing automatic selection all read
  the same tenant-scoped department data.

## 7. PostgreSQL constraints

Migration 74's `tickets_assignee_membership_consistent` trigger validates that a
tenant-owned ticket's assignee has an **active** membership at write time. It is
ownership integrity, not a permanent eligibility guarantee: memberships may be
suspended later and the historical assignment is intentionally preserved.

The existing composite FKs (`tickets_tenant_department_fkey`) guarantee that a
ticket's department belongs to its tenant. No new migration was required for
2.5E; no column, model or trigger was added.

## 8. Concurrency

- Assign/transfer lock the ticket row (`FOR UPDATE`) inside the transaction.
- The assignment update is conditional on `status <> 'CLOSED'`.
- Two concurrent assignments serialize; the last one wins but the row stays
  consistent.
- Two concurrent transfers serialize, so ticket and conversation can never end
  up with different departments.
- Assignment racing a close respects the FSM (assignment either commits before
  the close or fails with `TICKET_CLOSED`).
- Row locking was preferred over an optimistic version column because the
  operations are short, single-row and already transactional.

## 9. HTTP contract

| Method | Path | Permission | Capability |
| --- | --- | --- | --- |
| POST | `/api/v1/tenant/tickets/:ticketId/assign` | `tenant.tickets.manage` | `tickets` |
| POST | `/api/v1/tenant/tickets/:ticketId/transfer` | `tenant.tickets.manage` | `tickets` |

Bodies are validated with Zod (`userId` UUID or `null`, `departmentSlug`).
Foreign ticket UUIDs return an opaque 404. Reopen and DELETE remain blocked.

## 10. Module boundaries

`tenant.tickets.read`/`manage` project only ticket fields and the ticket's own
messages. They do not grant CRM or messaging access. The messages endpoint is
reached only after ticket ownership is verified and uses a server-derived
verified messaging scope; the media projection is the existing one. A user with
ticket-only permissions is still denied by the tenant messaging router
(verified in the HTTP matrix).

## 11. Notifications and indirect consumers

Assignment and transfer emit no notification in 2.5E (the tenant-aware
notification delivery belongs to 2.5F). No private notification is published to
`platform:admin`, historical rooms or global channels. The durable
`Notification.tenantId` ownership is unchanged. Historical AI tools, bulk
workers and other non-isolated consumers still use historical scopes and cannot
see or mutate private tickets.

## 12. Evidence

- HTTP matrix: `backend/src/__tests__/postgres/tenant-tickets-http.postgres.test.ts`
  (62 tests; cases 41–63 cover 2.5E).
- PostgreSQL integrity: `ticket-tenant-integrity.postgres.test.ts`,
  `ticket-scoped-repository.postgres.test.ts`.
- Unit scope/containment: `backend/src/__tests__/tickets/ticket-ownership-containment.test.ts`.
- Full PostgreSQL run: 29/29 suites, 369 passed, 1 skipped.
- Frontend client: `frontend/lib/shared/tenant-tickets-api.ts`
  (`assignTenantTicket`, `transferTenantTicket`, eligibility type).

## 13. Dependencies for Phase 2.5F

- Tenant-aware notification creation/delivery for assignment and transfer.
- Distributed revocation and worker revalidation.
- Bulk-action worker tenant context.
- Tenant-aware AI tools.
- A commercial enablement decision (capability + permission grants per tenant).

## Phase 2.5F: assignment events

Assignment, transfer and status changes now persist a durable realtime event in
the same transaction as the ticket mutation. The notification projector
addresses the event to the persisted assignee only after revalidating active
membership, active user and `tenant.tickets.read|manage`. A reassigned ticket
therefore stops delivering to the previous assignee. See
[TICKET_NOTIFICATIONS_AND_EVENTS.md](TICKET_NOTIFICATIONS_AND_EVENTS.md).

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Assignment now evaluates the authoritative structured schedule and its exceptions instead of the legacy JSON mirror.
