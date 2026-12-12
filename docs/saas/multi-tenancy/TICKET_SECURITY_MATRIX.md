# Ticket security matrix and test plan (Phase 2.5A)

Status vocabulary: **IV** implemented and verified, **IWV** implemented
without verification, **PI** partially implemented, **P** pending, **B**
blocked.

This matrix is a **plan**, not evidence of completed isolation. The threat
table records the 2.5A baseline; section 1.1 is the 2.5B status update and is
authoritative where it differs. Rows marked `P` or `B` are the expected state
after this audit.

2.5E (assignment, transfer, membership lifecycle) is implemented and verified;
see [TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md). The
matrix rows for assignment/transfer are now IV, while notification delivery and
distributed revocation remain P for 2.5F.

Companion documents:
- [Ticket domain audit](TICKET_DOMAIN_AUDIT.md)
- [Ticket isolation plan](TICKET_ISOLATION_PLAN.md)

## 1. Threat matrix

| ID | Threat | Control (planned) | Evidence today | Status | Phase |
| --- | --- | --- | --- | --- | --- |
| T-01 | Client supplies another tenant id in body/query | Tenant id comes only from `TenantContext`; repository merges it last | None in ticket code | P | 2.5C |
| T-02 | User without membership reads a tenant's tickets | Context resolution requires active membership and tenant status | Tenant-context tests exist for other modules; no ticket route | P | 2.5D |
| T-03 | Suspended membership keeps access through a valid JWT | Membership re-read from PostgreSQL per request | Reuses existing context service | P | 2.5D |
| T-04 | Suspended tenant keeps operating | `TenantContext` requires active tenant status | Reuses existing context service | P | 2.5D |
| T-05 | Owner gets ticket access automatically | No auto-grant; Owner only has `tenant.workspace.read` | Permission seed has no tenant ticket grant | P | 2.5D |
| T-06 | Permission alone enables the module | `tickets` capability default deny | Capability catalog has no `tickets` key | P | 2.5D |
| T-07 | Cross-tenant ticket read by UUID | Scoped repository resolves by `(tenant_id, id)` | `findTicketById` is unscoped | P (confirmed defect) | 2.5C |
| T-08 | Cross-tenant ticket list | Tenant predicate on every list/count | No predicate | P (confirmed defect) | 2.5C |
| T-09 | Cross-tenant ticket mutation (assign/status/close) | Write scope resolves the ticket inside the tenant | Updates by id only | P (confirmed defect) | 2.5C |
| T-10 | Ticket bridges two tenants (conversation A, citizen B) | Composite FKs + consistency trigger | Independent FKs only | P | 2.5B |
| T-11 | TicketMessage bridges two tenants | Trigger (and optional composite FK) | Independent FKs only | P | 2.5B |
| T-12 | Assignee is not a member of the ticket tenant | Active membership check in service + DB trigger | No check | P | 2.5B/2.5E |
| T-13 | Assignee membership suspended after assignment | Revalidate on tenant read/write | No check | P | 2.5E |
| T-14 | Department belongs to another tenant | Composite FK `(tenant_id, department_slug)` | Plain string | P | 2.5B |
| T-15 | Conversation active pointer crosses tenants | Trigger on `active_ticket_id` | Plain FK | P | 2.5B |
| T-16 | Message loses its ticket and becomes untracked history | Composite FK RESTRICT + trigger prevents clearing | `ON DELETE SET NULL` | P | 2.5B |
| T-17 | Ticket tenant is cleared or reassigned to become historical | Immutability trigger | No tenant column | P | 2.5B |
| T-18 | Folio is a cross-tenant existence oracle / collision | Tenant-scoped uniqueness + partial historical uniqueness | Global unique | P | 2.5B |
| T-19 | Ticket count cache mixes tenants | Cache key includes tenant partition | No tenant in key | P | 2.5C |
| T-20 | Global analytics leaks ticket counts/SLA | Historical-only until tenant analytics exists | Global aggregation | P (confirmed defect) | 2.5D |
| T-21 | Global notification feed leaks ticket/contact data | Tenant-owned notification rows + scoped feed | No tenant column | P (confirmed defect) | 2.5B/2.5F |
| T-22 | Bulk worker closes another tenant's ticket | Rebuild owner per item and require actor membership; otherwise block | No tenant context | P (confirmed defect) | 2.5F |
| T-23 | AI tool closes/assigns another tenant's ticket | Inherit execution tenant; scope by id | `TicketService` by id | P (confirmed gap) | 2.5F |
| T-24 | Inbound creates an unowned ticket | Pass the verified line tenant | Tenant known but not passed | P | 2.5F |
| T-25 | Realtime ticket event is routed to the wrong tenant | Owner derived from conversation row; room authorization | Existing notifier derivation | PI | 2.5F |
| T-26 | Attachment of another tenant is served through a ticket | Message/ticket/attachment tenant agreement + media isolation | Media isolation exists; no ticket chain constraint | PI | 2.5B/2.5E |
| T-27 | Historical admin reads tenant data through "historical" scope | Historical scope is `tenant_id IS NULL` only | Legacy route is unscoped today | P | 2.5D |
| T-28 | Concurrent events create duplicate/mixed tickets | Partial unique per conversation; folio uniqueness; transaction | Existing partial unique; no tenant-aware folio | PI | 2.5B |
| T-29 | Mass export of tickets | No ticket export module; keep blocked if added | No export module | B | future |
| T-30 | Independent security review | External reviewer | Unavailable | B | 2.5G |

### 1.1 2.5B status update

| ID | Updated status | Evidence |
| --- | --- | --- |
| T-07, T-08 | PI | Legacy reads are historical-only; tenant-scoped read is 2.5C |
| T-09 | PI | Legacy mutations of owned tickets are blocked; scoped mutation is 2.5C |
| T-10, T-11, T-14, T-15, T-16, T-17, T-18, T-28 | IV | `ticket-tenant-integrity` (32) and `ticket-tenant-upgrade` (3) |
| T-12 | IV | Assignee membership trigger; service revalidation in 2.5E |
| T-13 | PI | Write-time check only; suspension after assignment pending 2.5E |
| T-19 | PI | Cache partition added; tenant scope pending 2.5C |
| T-20 | PI | Analytics is historical-only; tenant analytics pending 2.5D |
| T-21 | PI | Owner persisted and global feed blocked; tenant delivery pending 2.5F |
| T-22, T-23 | PI | Central mutation guard blocks owned tickets; worker/AI tenant context pending 2.5F |
| T-24 | IV | `TicketService` derives the owner from agreeing parents; inbound PG suite passes |
| T-26 | PI | Message/ticket chain constrained; full attachment chain pending |
| T-27 | IV | Legacy repository, analytics and notification feed are historical-only |

The 2.5B guarantees are database-level ownership and containment. They do
not constitute tenant read/write isolation (2.5C/2.5D).

## 2. Test plan matrix

### 2.1 Fixtures (mandatory)

Two tenants **A** and **B**, plus:

- Owner A and Owner B.
- A dual-membership user in A and B.
- A user with no membership.
- A user with suspended membership in A.
- A platform `SUPER_ADMIN` / historical administrator.
- A suspended tenant A variant.
- Historical rows with `tenant_id IS NULL`.
- Conversations, citizens, departments, tickets, messages and attachments in
  both tenants, with at least one deliberately mismatched row for negative
  tests.

### 2.2 Scenarios × layers

Legend: **H** HTTP, **PG** PostgreSQL constraint, **A** authorization,
**C** concurrency, **R** realtime/events.

| # | Scenario | H | PG | A | C | R |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | Tenant A reads its own ticket list/detail | ✓ | ✓ | ✓ | | |
| 02 | Tenant A reads Tenant B ticket by UUID | ✓ | | ✓ | | |
| 03 | Tenant A lists tickets and never sees B | ✓ | ✓ | ✓ | | |
| 04 | Tenant A assigns a user of B | ✓ | ✓ | ✓ | | |
| 05 | Tenant A references a department of B | ✓ | ✓ | ✓ | | |
| 06 | Tenant A messages a ticket of B | ✓ | ✓ | ✓ | | |
| 07 | Dual user operates in A, then B, without cache bleed | ✓ | | ✓ | | |
| 08 | Owner A without ticket permission is denied | ✓ | | ✓ | | |
| 09 | User without membership is denied | ✓ | | ✓ | | |
| 10 | Suspended membership is denied even with a valid JWT | ✓ | | ✓ | | |
| 11 | Suspended tenant is denied | ✓ | | ✓ | | |
| 12 | `tickets` capability disabled denies even with permission | ✓ | | ✓ | | |
| 13 | Historical administrator sees only historical rows | ✓ | ✓ | ✓ | | |
| 14 | Inbound creates a ticket owned by the line tenant | | ✓ | | | ✓ |
| 15 | AI tool cannot close B's ticket from A's context | ✓ | | ✓ | | |
| 16 | Bulk worker does not close B's ticket without B context | | ✓ | ✓ | ✓ | |
| 17 | Two concurrent inbound messages create one active ticket | | ✓ | | ✓ | |
| 18 | Two tenants create the same folio timestamp/line/phone without collision | | ✓ | | ✓ | |
| 19 | Ticket tenant cannot be cleared or reassigned | | ✓ | | | |
| 20 | Message cannot lose its ticket link | | ✓ | | | |
| 21 | TicketMessage cannot link A ticket to B message | | ✓ | | | |
| 22 | Notification is projected with the conversation tenant | | ✓ | ✓ | | ✓ |
| 23 | Realtime `ticket.created/closed` goes only to the tenant room | | | ✓ | | ✓ |
| 24 | Backfill dry-run reports ambiguous rows and writes nothing | | ✓ | | | |
| 25 | Historical rows remain readable through the historical scope only | ✓ | ✓ | ✓ | | |

### 2.3 Detailed expected results

| # | Expected |
| --- | --- |
| 01 | 200 with only the caller tenant's rows |
| 02 | 404 (not 403 with existence disclosure) |
| 03 | Total count equals the tenant's rows; no B folio appears |
| 04 | 400/403 `TICKET_ASSIGNEE_NOT_MEMBER`; no row updated |
| 05 | 400/403 `TICKET_DEPARTMENT_NOT_OWNED`; no row updated |
| 06 | 404; no message of B returned |
| 07 | No cached total or row from the previous tenant |
| 08 | 403 `TENANT_ACCESS_DENIED` |
| 09 | 403 |
| 10 | 403 |
| 11 | 403 |
| 12 | 403 `TENANT_CAPABILITY_DISABLED` |
| 13 | 200 with only `tenant_id IS NULL` rows |
| 14 | `tickets.tenant_id` = line tenant; conversation/citizen agree |
| 15 | Tool returns a scoped not-found/error; no B ticket mutated |
| 16 | Item remains pending/blocked; no B ticket closed |
| 17 | Exactly one active ticket; the partial unique index wins the race |
| 18 | Both rows inserted; folio uniqueness is per tenant |
| 19 | PostgreSQL error `23514` |
| 20 | PostgreSQL error `23503`/`23514` |
| 21 | PostgreSQL error `23514` |
| 22 | `notifications.tenant_id` equals the conversation tenant |
| 23 | Socket in B's room receives nothing from A |
| 24 | Report only; `tenant_id` unchanged |
| 25 | Historical scope returns them; tenant scope returns none |

### 2.4 Concurrency cases

- Two inbound events for the same conversation in parallel: one active ticket,
  the other attaches to the winner (`uq_tickets_one_active_per_conversation`).
- Two tenants with identical timestamp/line/phone: both tickets inserted.
- Ticket close and inbound creation in parallel: the new message either
  attaches to the closing ticket or creates a new one, never to a foreign
  tenant.
- Bulk worker and AI tool closing the same ticket: one transition wins, the
  other gets a conflict, no cross-tenant update.
- Realtime outbox retry: the same event id is idempotent; tenant owner does not
  change.

### 2.5 PostgreSQL evidence required

- Composite FK rejection for ticket/conversation, ticket/citizen,
  message/ticket and ticket/department.
- Trigger rejection for ticket/message/conversation disagreement.
- Immutability of `tickets.tenant_id` and `notifications.tenant_id`.
- Assignee membership trigger.
- Tenant-scoped folio uniqueness plus historical partial uniqueness.
- Historical rows still present and `NULL` after the migration.

## 3. Acceptance criteria

2.5B:
- Every negative PG test above passes on a disposable database.
- No cross-tenant ticket/ticket-message insert succeeds.
- No historical row is assigned without confirmed agreement of both parents.

2.5C:
- No `TicketRepository` method can run without a valid scope.
- A forged scope object is rejected at runtime.
- Tenant scope and historical scope never return each other's rows.

2.5D:
- HTTP matrix 01–13 and 25 pass.
- No Owner auto-grant; `tickets` capability disabled by default.

2.5E:
- HTTP/PG matrix 04, 05, 13 and assignment/membership cases pass.
- No transfer or assignment crosses tenants.

2.5F:
- Matrix 14–18 and 22–23 pass.
- Every async producer persists or reconstructs a verified owner.

2.5G:
- Full matrix passes or is explicitly blocked with a documented reason.
- Independent review status is stated honestly.
- No tenant is enabled.

## 4. Blockers

- **B1:** Independent security reviewer unavailable in this environment.
- **B2:** No authorization to backfill real ticket ownership.
- **B3:** Disposable PostgreSQL is required for every constraint claim.
- **B4:** The bulk-action subsystem has no tenant context; tenant-owned items
  stay blocked until 2.5F.
- **B5:** `tickets` capability must remain disabled until 2.5G is accepted.

## 5. Non-negotiable rules

- A UUID is not authorization.
- A platform permission is not tenant authorization.
- A permission is not module availability.
- A payload is never an ownership source.
- A missing owner is never historical by accident.
- Passing tests are not an independent security approval.

### 1.2 2.5C status update

| ID | Updated status | Evidence |
| --- | --- | --- |
| T-01 | IV for repository/service construction | Branded, frozen, runtime-validated scope; `ticket-ownership-containment` |
| T-02 | PI | Scope requires active membership; HTTP permission gate is 2.5D |
| T-03, T-04 | PI | Membership/tenant state comes from TenantContext; no ticket route yet |
| T-05, T-06 | P | No ticket permission or capability added (2.5D) |
| T-07, T-08, T-09 | IV for the scoped layer | `ticket-scoped-repository` cases 01–13, 22–23 |
| T-19 | IV | Partitioned cache + per-partition invalidation, unit test |
| T-20 | PI | Historical-only analytics; tenant analytics is 2.5D |
| T-21 | IV for feed containment | Migration 75 relation + `historicalNotificationWhere`; upgrade regression |
| T-22, T-23 | PI | Historical scope blocks tenant tickets; tenant-aware worker/AI is 2.5F |
| T-25 | PI | Realtime ownership derivation unchanged; no new ticket room test |
| T-26 | PI | Message/ticket chain constrained; attachment chain is 2.5E |

Scope validation, filter override, UUID/folio cross-tenant access, creation with
foreign parents, message association, active ticket pointer, concurrency,
transaction rollback and historical inconsistency are covered by
`ticket-scoped-repository` (16 tests) plus the unit scope suite.

### 1.3 2.5D status update

| ID | Updated status | Evidence |
| --- | --- | --- |
| T-01 | IV | Tenant id comes from `TenantContext`; filters merge the scope tenant last; body `tenantId` is stripped by validation |
| T-02, T-03, T-04 | IV | `tenant-tickets-http` 01–07 (no membership, suspended membership, suspended tenant, global admin) |
| T-05 | IV | Owner gets only `tenant.workspace.read`; HTTP 10/14 deny; seed query shows 0 ticket grants |
| T-06 | IV | `tickets` capability default deny; HTTP 08/09/15; no capability row in the seed |
| T-07, T-08, T-09 | IV | HTTP 16–18, 24, 31–32; tenant read/write scopes |
| T-20 | PI | Tenant analytics remains blocked (2.5F); legacy analytics is historical-only |
| T-21 | PI | Tenant notification delivery remains 2.5F |
| T-22, T-23 | PI | Historical scope keeps tenant tickets unreachable; tenant-aware worker/AI is 2.5F |
| T-24 | IV | Inbound with `tickets` disabled persists the message and creates no ticket; the owner path is unchanged when enabled |
| T-27 | IV | Legacy ticket HTTP 36–37 returns historical rows only |

Remaining blocked by design: assignment/transfer (2.5E), tenant notifications,
realtime ticket delivery, analytics, AI tools and bulk actions (2.5F), and
independent review (2.5G). No tenant is enabled.

### 1.4 2.5F status update

| ID | Updated status | Evidence |
| --- | --- | --- |
| T-02, T-03 | IV at delivery | `tenant-notifications-http` 07–08: suspended membership/tenant denied by TenantContext |
| T-05, T-06 | IV | Notification boundary requires ticket permission and the `tickets` capability (08–09) |
| T-07, T-08, T-09 | IV | Recipient + owner + current-assignee predicates on every feed query |
| T-10 | IV | Foreign notification UUID returns opaque 404 and is not modified |
| T-11 | IV | Dual user sees only the selected workspace |
| T-20 | PI | Tenant analytics still blocked |
| T-21 | IV for the ticket feed; PI for global | Migration 77 recipient/read state; historical feed unchanged |
| T-22, T-23 | BLOCKED | Bulk actions, AI tools and handover not adapted in 2.5F |
| T-25 | PI | Ticket room separated and unit-verified; distributed Pub/Sub test not run |
| T-26 | PI | Attachment chain unchanged |

Distributed revocation is **not** implemented beyond the existing 60 s
heartbeat revalidation. No tenant is enabled and no independent review was
performed.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The final matrix adds multimedia authorization, recipient integrity, realtime recipient routing and the revocation window.
