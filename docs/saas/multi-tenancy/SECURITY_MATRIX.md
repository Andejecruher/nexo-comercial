# Security matrix — messaging and outbound isolation

Status vocabulary: **IV** implemented and verified, **IWV** implemented without
verification, **PI** partially implemented, **P** pending, **B** blocked.

This matrix covers Phases 2.4B–2.4G. It is not a Phase 2 completion statement.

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
| 4F-24 | Campaigns/tickets/media/realtime for tenants | Media worker and realtime now have their own checkpoints; campaigns/tickets remain blocked | `MEDIA_ISOLATION.md`, `REALTIME_ISOLATION.md` | PI |
| 4G-1 | Receipt for line A mutates a message of line B | Line resolved from the webhook, message lookup scoped to tenant and line ownership check | `phase24g-ownership` (1), `message.repository.bind-provider-id` | IV |
| 4G-2 | Receipt from an unknown/inactive line falls back to a default tenant | No default; the receipt has no effect and is retried/quarantined | `delivery-status-recovery` | IV |
| 4G-3 | Late failure degrades a read message | `read` is terminal-positive in the rank rule | `message.repository.bind-provider-id` | IV |
| 4G-4 | Recovered lease resends a possibly accepted message | Durable send-attempt fence written before the provider call; recovery quarantines as uncertain | `outbox-processor.service`, migration 69 | IV |
| 4G-5 | Realtime event is reassigned to another tenant | Owner derived from the conversation row; immutability + consistency trigger | `phase24g-ownership` (3,4) | IV |
| 4G-6 | Relay publishes a payload whose tenant disagrees with the row | Row is authoritative; mismatch is dead-lettered | `realtime-outbox-relay` | IV |
| 4G-7 | Tenant event broadcast to every socket | Tenant room routing for durable events and notifications | `websocket-gateway.service` | IV |
| 4G-8 | User subscribes to another tenant's conversation | Membership + tenant status + `tenant.messaging.read` checked per subscription | `socket-subscribe-auth` | IV |
| 4G-9 | Revoked membership keeps receiving events | 60-second revalidation; documented residual window | `REALTIME_ISOLATION.md` | PI |
| 4G-10 | Media worker processes another tenant's file | Message/conversation/line tenant consistency before download | `message-media-recovery` | IV |
| 4G-11 | Unbound Attachment is reused across tenants | Not closed: no Attachment tenant column yet | `MEDIA_ISOLATION.md` residual risk | P |
| 4G-12 | Deactivated line keeps using cached credentials | `bypassCache` on HMAC, tenant send and media download; alias-wide invalidation | `communication-line-cache` unit tests | IV |
| 4G-13 | Signed URL stays valid after revocation | Documented: 15 minute expiry, no revocation guarantee | `STORAGE_ISOLATION.md` | IV (documented) |
| 4G-14 | Per-tenant module enablement | Not implemented; strategy documented for the rollout checkpoint | `ROLLOUT_PLAN.md` | P |
| 4G-15 | Frontend tenant switch leaks cached events | Not implemented; contract documented and operation stays blocked | `REALTIME_ISOLATION.md` | B |

| 4H-1 | Global admin receives tenant private events | Tenant events/notifications only in the authorized tenant room; platform room only for historical/platform events | `websocket-gateway.service` tests | IV |
| 4H-2 | Tenant room granted by membership alone | Room requires `tenant.messaging.read`, active user and tenant | `websocket-gateway.service` tests | IV |
| 4H-3 | Open socket survives session revocation | Access token `sid`; heartbeat validates session, expiry, user | `websocket-gateway.service` tests | IV |
| 4H-4 | Unbound attachment reused across tenants | `attachments.tenant_id` FK/trigger/immutability + tenant-aware bind | `messaging-child-integrity` (4 new) | IV |
| 4H-5 | Legacy attachment route serves tenant files | Tenant-owned attachments return 404 on legacy routes | typecheck; HTTP test pending | PI |
| 4H-6 | Legacy bridge broadcasts to the namespace | Platform room + authorized conversation room only | `websocket-gateway.service` tests | IV |
| 4H-7 | Lost-lease worker overwrites result | Success/failure updates conditional on the attempt token | `outbox-processor.service` | IV |
| 4H-8 | Distributed Pub/Sub fan-out/duplication/retry | Not executed: emulator unavailable | `TESTING.md` blocked commands | B |
| 4H-9 | Frontend switch leaks stale events | No safe switch UI; contract documented; operation disabled | `REALTIME_ISOLATION.md` | B |
| 4H-10 | Per-tenant enablement bypass | Strategy in ADR-002; persistence deferred | `ADR-002-tenant-capability-enablement.md` | P |
| 4H-11 | Independent security review | No independent reviewer available | `INDEPENDENT_SECURITY_REVIEW.md` | B |
| 4H-12 | Media worker two-worker concurrency | Ownership checks verified; dedicated PostgreSQL suite pending | `MEDIA_ISOLATION.md` | P |

## Non-negotiable invariants

- A tenant column alone is not authorization.
- A permission alone is not module availability.
- A payload is never an authorization source.
- A missing owner is never "historical by accident".
- Passing tests are not an independent security approval.

## Phase 2.4I capability rows

| # | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 4I-1 | A tenant enables itself (Owner or client flag) | `SUPER_ADMIN`-only audited admin endpoints; capability never read from the client | `tenant-capabilities` HTTP boundary | IV |
| 4I-2 | New capability silently enabled | Closed catalog; absence = disabled; migration inserts no rows | `tenant-capabilities` default deny | IV |
| 4I-3 | Global kill switch bypassed by tenant row | Global gate ANDed in the resolver and checked first | `tenant-capabilities` global gate | IV |
| 4I-4 | Capability substitutes for RBAC | Separate fields; RBAC still required | `capability-authorization` matrix, context test | IV |
| 4I-5 | Cross-tenant capability leakage | Unique `(tenant, capability)`; per-tenant reads | `tenant-capabilities` independence | IV |
| 4I-6 | Unaudited capability change | Audit row in the same transaction with previous/new state | `tenant-capabilities` audit | IV |
| 4I-7 | Disabled outbound still sends | Worker parks the intent before any provider call | unit + `tenant-outbound` | IV |
| 4I-8 | Disabled media still processes | Claim released back to pending | unit | IV |
| 4I-9 | Disabled realtime still subscribes | Subscription requires the capability; missing resolver denies | `socket-subscribe-auth` | IV |
| 4I-10 | Foreign attachment downloaded | Tenant + message + namespace checks, opaque 404 | tenant messaging router | IWV |
| 4I-11 | Lost-lease worker overwrites winner | Token-fenced writes | `outbox-fencing` | IV |

## Phase 2.4J acceptance rows

| # | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 4J-1 | Inbound capability disabled still creates contacts/messages/AI | Ingestion parks the durable event; inbox consumer refuses to run; resume is idempotent | `inbound-capability` (4) | IV |
| 4J-2 | Disabled media capability still processes/downloads | Claim released to `pending`, no provider/storage call | `media-worker-capability` | IV |
| 4J-3 | Two media workers process the same attachment | Atomic conditional claim | `media-worker-capability` | IV |
| 4J-4 | Rotated credential still served from cache | `bypassCache` on sensitive operations; alias invalidation | `communication-line-cache` (5) | IV |
| 4J-5 | Tenant-owned attachment served by legacy route | Legacy routes return 404 before storage | `message-media-access` | IV |
| 4J-6 | Foreign attachment/namespace downloaded in tenant route | Tenant + message + namespace checks, opaque 404 | `tenant-messaging-http` attachment matrix | IV |
| 4J-7 | Late tenant response contaminates another workspace | Generation + tenant-id guard | frontend provider tests | IV |
| 4J-8 | Multi-instance realtime fan-out broken | Pub/Sub adapter integration | fanout (2) + ingress (13) | IV |

## Phase 2.3.2 tenant CRM rows

| Surface | Context | Permission | Capability | Resource scope | Evidence |
| --- | --- | --- | --- | --- | --- |
| Contacts list/get/profile | TenantContext | `tenant.crm.read` | `crm` | `CrmRepositoryScope` (tenant) | PostgreSQL HTTP suite |
| Contacts create/update/bulk-tags/tag assign-remove | TenantContext | `tenant.crm.write` | `crm` | `CrmRepositoryScope` (tenant) | PostgreSQL HTTP suite |
| Contact delete | TenantContext | `tenant.crm.write` | `crm` | n/a | Blocked: `409 CRM_DELETE_BLOCKED_DEPENDENCY` |
| Tags list/create/update/delete | TenantContext | `tenant.crm.read` / `write` | `crm` | `CrmRepositoryScope` (tenant) | PostgreSQL HTTP suite |
| Departments/schedules/exceptions | TenantContext | `tenant.crm.read` / `write` | `crm` | `CrmRepositoryScope` (tenant) | PostgreSQL HTTP suite |
| Neighborhood catalog | TenantContext | `tenant.crm.read` | `crm` | Global catalog, read-only | PostgreSQL HTTP suite |
| Legacy CRM routes | Platform session | global `ciudadanos.*`, `etiquetas.*`, `departamentos.*`, `barrios.*` | n/a | Historical unassigned rows | Route audit |

`X-Tenant-ID` is never an authorization, `tenant.workspace.read` never grants
CRM, Owner roles receive no CRM permission automatically, and a `crm` capability
never substitutes for RBAC.

## Phase 2.5B ticket data ownership

Status vocabulary as above. This section covers ownership and containment only;
scoped ticket read/write is 2.5C/2.5D.

| # | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 25B-1 | Ticket bridges conversation and citizen of different tenants | Composite FKs + owner-consistency trigger | `ticket-tenant-integrity` | IV |
| 25B-2 | Ticket references a department of another tenant | Composite FK to `(department_tenant_id, slug)` | `ticket-tenant-integrity` | IV |
| 25B-3 | Ticket assigned to a non-member or suspended member | Active-membership trigger at write time | `ticket-tenant-integrity` | IV |
| 25B-4 | TicketMessage links two tenants | Trigger on ticket/message/conversation agreement | `ticket-tenant-integrity` | IV |
| 25B-5 | Owned message loses its ticket link | Composite FK RESTRICT + clearing guard | `ticket-tenant-integrity` | IV |
| 25B-6 | Conversation activates another tenant's ticket | Same-tenant/same-conversation trigger | `ticket-tenant-integrity` | IV |
| 25B-7 | Notification references another tenant's ticket | Composite FK + consistency trigger | `ticket-tenant-integrity` | IV |
| 25B-8 | Owner is cleared or reassigned to become historical | Immutability trigger (reused 2.4C function) | `ticket-tenant-integrity` | IV |
| 25B-9 | Tenant deletion turns tickets into historical rows | `ON DELETE RESTRICT` | `ticket-tenant-integrity` | IV |
| 25B-10 | Folio collides across tenants or duplicates inside one | Per-tenant unique + partial historical unique | `ticket-tenant-integrity`, concurrency case | IV |
| 25B-11 | Legacy ticket routes expose owned tickets | Historical-only reads and mutation guards | `ticket-ownership-containment`, repository PG case | IV |
| 25B-12 | Upgrade changes legacy data | Real 73→74 upgrade with raw fixtures | `ticket-tenant-upgrade` | IV |
| 25B-13 | Scoped tenant ticket read/write | `TicketRepositoryScope` | none | P (2.5C) |
| 25B-14 | Tenant ticket HTTP API and capability | Tenant router + `tickets` capability | none | P (2.5D) |
| 25B-15 | Assignee membership suspended after assignment | Revalidation on use | none | P (2.5E) |
| 25B-16 | Independent security review | External reviewer | unavailable | B |

## Phase 2.5C ticket scoped repositories

| # | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 25C-1 | Repository called without context | Scope is a required constructor argument | unit + typecheck | IV |
| 25C-2 | Forged or tampered scope | Private brand, frozen object, runtime validation | `ticket-ownership-containment` | IV |
| 25C-3 | Read scope writes | `requireTicketWrite` before every mutation | unit tests | IV |
| 25C-4 | Infrastructure scope reads tickets | `requireScoped` rejects it | unit tests | IV |
| 25C-5 | Caller filter overrides tenant | Tenant merged last | unit + PG case 08 | IV |
| 25C-6 | Foreign UUID or folio grants access | Every read/write carries the scope tenant | PG cases 03–05 | IV |
| 25C-7 | Cross-tenant creation with foreign parents | Scoped parent reads + derived-owner equality | PG case 09 | IV |
| 25C-8 | Cross-tenant update/close/assign | Scoped `where` + 404 | PG cases 10–12 | IV |
| 25C-9 | TicketMessage / Message.ticketId cross-link | Scoped pre-checks + DB triggers | PG cases 13–14 | IV |
| 25C-10 | activeTicketId cross-tenant | Scoped conversation update + DB trigger | PG case 15 | IV |
| 25C-11 | Concurrent active ticket duplication | Partial unique + get-or-create recovery | PG case 16 | IV |
| 25C-12 | Concurrent folio duplication | Per-tenant unique + bounded retry | PG case 17 | IV |
| 25C-13 | Partial association after failure | Shared transaction for both mechanisms | PG case 18 | IV |
| 25C-14 | Historical scope recovers private data | Scope partition + parent filters | PG cases 19–20 | IV |
| 25C-15 | Inconsistent historical notification leaks | Migration 75 relation + feed predicate | PG case 21, upgrade suite | IV |
| 25C-16 | Legacy consumer silently gets historical default | Explicit scope at each construction site | code inventory | IV |
| 25C-17 | Tenant ticket HTTP authorization | Router + permissions + capability | none | P (2.5D) |
| 25C-18 | Assignee revalidation after suspension | Revalidate on use | none | P (2.5E) |
| 25C-19 | Tenant-aware AI/worker | Verified context in each producer | none | P (2.5F) |
| 25C-20 | Independent review | External reviewer | unavailable | B |
