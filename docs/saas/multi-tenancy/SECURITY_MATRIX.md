# Security matrix — messaging and outbound isolation

Status vocabulary: **IV** implemented and verified, **IWV** implemented without
verification, **PI** partially implemented, **P** pending, **B** blocked.

This matrix covers Phases 2.4B–2.4F. It is not a Phase 2 completion statement.

| # | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Client supplies another tenant id | Tenant id only from verified context; body/query tenant filters are ignored or narrowed | `tenant-messaging-http` (10), `tenant-context` | IV |
| 2 | User without membership reads a workspace | Context resolution requires active membership and checks tenant status | HTTP matrix 04–07 | IV |
| 3 | Suspended membership keeps access through a valid JWT | Membership is re-read from PostgreSQL per request | HTTP matrix 05 | IV |
| 4 | Owner gets operational access automatically | No automatic grant; Owner only receives `tenant.workspace.read` | HTTP matrix 08, seed query 0 grants | IV |
| 5 | Platform SUPER_ADMIN widens tenant scope | Platform roles are not read by tenant context | HTTP matrix 07 | IV |
| 6 | Repository called without a scope or with a forged scope | Branded runtime-validated scope; no default; no optional tenant id | `messaging-child-integrity`, unit scope tests | IV |
| 7 | Infrastructure scope reads operational data | `requireScoped` rejects infrastructure for record methods | `messaging-child-integrity` | IV |
| 8 | Read permission is used to write | Write requires `tenant.conversations.manage`; send requires `tenant.messaging.send` | unit scope tests, HTTP 20 | IV |
| 9 | Cross-tenant conversation/message/line reference | Composite FKs + consistency triggers | 2.4B/2.4C suites, migration 66/67 | IV |
| 4F-1 | Tenant outbox event references another tenant's rows | Composite FKs + owner-consistency trigger | `tenant-outbound` 15, 16 | IV |
| 4F-2 | Outbox owner is cleared or reassigned to become "historical" | Owner-immutability trigger (migration 67 function reused) | `tenant-outbound` 17 | IV |
| 4F-3 | Outbox links are swapped after creation | Link-immutability trigger | `tenant-outbound` 18 | IV |
| 4F-4 | Deleting a parent orphans a pending intent | `ON DELETE RESTRICT` composite FKs | `tenant-outbound` 19 | IV |
| 4F-5 | Same idempotency key collides across companies | Tenant-scoped key + partial unique indexes | `tenant-outbound` 11, 14 | IV |
| 4F-6 | Duplicate intent from double click/retry/concurrency | Advisory lock + unique indexes + replay check | `tenant-outbound` 9, 12 | IV |
| 4F-7 | Message persisted without its delivery intent | Single transaction; rollback proven with a failing outbox insert | `tenant-outbound` 13 | IV |
| 4F-8 | Worker trusts the job payload for tenant or line | Context rebuilt from persisted columns; payload line is ignored | `tenant-outbound` 21, 21b | IV |
| 4F-9 | Tampered payload redirects the recipient | Recipient compared with the conversation contact | `tenant-outbound` 21 | IV |
| 4F-10 | Missing tenant credentials fall back to a global/historical line | `allowDefault: false`; no fallback in resolver call | `tenant-outbound` 22 | IV |
| 4F-11 | Two workers process the same event | Atomic claim + lease | `tenant-outbound` 27 | IV |
| 4F-12 | Crashed worker leaves an event stuck | Expired lease recovery | `tenant-outbound` 28 | IV |
| 4F-13 | Ambiguous provider result is resent | Terminal `uncertain`, no automatic retry | `tenant-outbound` 29 | IV |
| 4F-14 | Retry changes event ownership | Owner is immutable; retry keeps tenant | `tenant-outbound` 30 | IV |
| 4F-15 | Revoked membership/permission/tenant/line still sends | Worker revalidates all before the provider call | `tenant-outbound` 23–25 | IV |
| 4F-16 | Module availability is bypassed with a client flag | Server-side env gate, default false, no request input | unit gate tests, HTTP 28–29 | IV |
| 4F-17 | Send permission alone enables operation | Availability gate is independent and checked first | HTTP 28–29 | IV |
| 4F-18 | Credentials leak in payload/log/DTO | Payload has only WhatsApp content + line hint; no secret logging | `tenant-outbound` 01 | IV |
| 4F-19 | Historical event recovers tenant resources | Historical scope filters `tenant_id IS NULL`; tenant path never falls back | existing messaging tests, `tenant-outbound` 31 | IV |
| 4F-20 | Exactly-once external delivery is claimed | Not claimed; documented uncertain window | `OUTBOUND_MESSAGING_ISOLATION.md` | IV (documented) |
| 4F-21 | Independent security review | Unavailable in this environment | non-independent review only | B |
| 4F-22 | Historical ownership backfill | No trustworthy ownership source | none | P |
| 4F-23 | AI runtime for tenant inbound | Explicitly blocked | 2.4E docs | B |
| 4F-24 | Campaigns/tickets/media/realtime for tenants | Remain blocked for tenant data | `WORKERS_AND_EVENTS.md` | B |

## Non-negotiable invariants

- A tenant column alone is not authorization.
- A permission alone is not module availability.
- A payload is never an authorization source.
- A missing owner is never "historical by accident".
- Passing tests are not an independent security approval.
