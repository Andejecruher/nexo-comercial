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
| 25C-17 | Tenant ticket HTTP authorization | Router + permissions + capability | `tenant-tickets-http` (39; 62 after 2.5E) | IV |
| 25C-18 | Assignee revalidation after suspension | Revalidate on use; derived eligibility; no access by assignment | `tenant-tickets-http` 52 | IV |
| 25C-18b | Foreign/suspended/disabled assignee | Active membership + active user at write time | `tenant-tickets-http` 43–46 | IV |
| 25C-18c | Cross-tenant department transfer | Department resolved inside the ticket tenant; ticket+conversation in one transaction | `tenant-tickets-http` 48–51, 60 | IV |
| 25C-19 | Tenant-aware AI/worker | Verified context in each producer | none | P (2.5F) |
| 25C-20 | Independent review | External reviewer | unavailable | B |

## Phase 2.5F notification and realtime rows

| ID | Threat | Control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 25F-1 | Notification addressed to an arbitrary user | Recipient resolved from persisted ticket assignee; payload never authoritative | projector unit tests; PG production suite | IV |
| 25F-2 | Recipient without membership | DB trigger + projection revalidation | `tenant-notifications-http` trigger case | IV |
| 25F-3 | User reads another recipient's feed | Recipient predicate on list/count/read/read-all | `tenant-notifications-http` 01, 04–06 | IV |
| 25F-4 | Dual user mixes companies | Context-selected tenant predicate | `tenant-notifications-http` 02 | IV |
| 25F-5 | Reassigned ticket still delivered | Current-assignee join on every request | `tenant-notifications-http` 01 | IV |
| 25F-6 | Foreign UUID discloses existence | Opaque 404, no write | `tenant-notifications-http` 06 | IV |
| 25F-7 | Ticket event leaks into messaging room | Domain room routing | `websocket-gateway-ticket-rooms` | IV (unit) |
| 25F-8 | Messaging member receives ticket payload | Ticket room requires ticket permission + capability | `websocket-gateway-ticket-rooms` | IV (unit) |
| 25F-9 | Global admin receives tenant ticket content | Tenant rooms only; platform room excluded | `websocket-gateway-ticket-rooms` | IV (unit) |
| 25F-10 | Ticket and attach diverge | Single transaction composition | `ticket.service` unit cases | IV |
| 25F-11 | Duplicate event creates duplicate notification | Unique `event_id` + `skipDuplicates` | projector unit | IV |
| 25F-12 | Push-based revocation | None implemented; 60 s heartbeat only | gateway heartbeat | P |
| 25F-13 | Bulk worker processes foreign ticket | Worker not adapted | inventory | B |
| 25F-14 | AI tool closes foreign ticket | Tools blocked | inventory | B |

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Phase 2.5G closes the ticket domain technically; independent security acceptance remains blocked.

## Phase 2.6B update — campaign domain

The commercial WhatsApp campaign tables now have explicit or derived ownership
(see [CAMPAIGN_DATA_OWNERSHIP.md](CAMPAIGN_DATA_OWNERSHIP.md) and
[CAMPAIGN_SECURITY_MATRIX.md](CAMPAIGN_SECURITY_MATRIX.md)).

- PostgreSQL rejects cross-tenant campaign/line/contact/message/attachment/
  template/status combinations and owner reassignment/clearing.
- Legacy campaign and template routes are platform-historical only; a private
  line, contact, attachment or campaign is not reachable through them.
- The campaign worker, poller, reconciler, status webhook and message projection
  fail closed for tenant-owned campaigns.
- No campaign capability or permission exists, no tenant is enabled and
  `TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`.

Residuals: private media, tenant-aware template/line operations (2.6D); tenant
HTTP authorization (2.6E); tenant execution/Outbox (2.6F); tenant
webhook/status/realtime (2.6G). 2.6C replaced the global idempotency index with
tenant + historical partial indexes and added the scoped campaign repository.

## Phase 2.6D update — template, WABA and media isolation

Status: technically implemented and verified. No tenant enabled, no campaign
permission seeded, no real send, no Meta production account, no bucket/ACL
change; `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. 2.6E and 2.6F were not
started.

- `TemplateRepositoryScope` is mandatory, branded and runtime-validated; read
  and write are separated and the historical partition is explicit.
- WABA ownership is concurrency-safe through `waba_ownerships` and an upsert
  (migration 80). Same-tenant lines may share a WABA; another tenant, or a
  historical line, cannot.
- `TemplateManagementService` is scoped; a foreign line/template/WABA is never
  a fallback.
- Tenant template media uses private storage with a tenant namespace and signed
  access. `MessageService.sendTemplate` / `uploadTemplateMedia` resolve
  attachments by explicit tenant owner, not uploader or UUID.
- Private campaigns persist without dispatch; campaign media upload for tenants
  remains blocked until 2.6F.

Details and evidence:
[CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md).


## Phase 2.6E update

Status: implemented and verified technically. No tenant was enabled, no campaign
was executed, no WhatsApp message was sent, no Meta production account was
queried, no bucket or ACL changed and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
Phase 2.6F and 2.6G were not started.

- `campaigns` and `templates` join the closed capability catalog and are disabled
  by default (migration 81 creates no capability row).
- `tenant.campaigns.read|manage|execute` and `tenant.templates.read|manage` are
  catalogue permissions, never automatic grants. `execute` enables no send path.
- The tenant campaign and template HTTP boundaries enforce JWT → TenantContext →
  capability → RBAC → scoped service → scoped repository.
- Private campaign creation persists without dispatch; private media uses the
  private bucket with signed access; the private template stream is blocked.
- Migration 81 also hardens WABA ownership for lines that predate the ownership
  row. The real upgrade path is covered by PostgreSQL tests.
- Campaign and template tenant routes were added with the full negative authorization chain; no execution route exists.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Campaign execution is tenant-scoped, permission-separated, capability/gate-gated and recipient-consent revalidated. It is technically verified, not commercially approved.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

| Boundary | Guarantee | Evidence |
| --- | --- | --- |
| Campaign delivery webhook | wamid + tenant + line correlation only; no phone heuristic | campaign-delivery.postgres.test.ts |
| Campaign results HTTP | tenant scope, opaque 404, no PII, no-store | tenant-campaigns-http.postgres.test.ts |
| Campaign realtime room | campaigns permission + capability; never platform:admin | websocket-gateway-campaign-rooms.test.ts |
| Template status events | server-derived owner; ambiguous rows contained | template status service + existing suites |


## Phase 2.6H update (campaign domain)

Campaign final acceptance completed without enabling any tenant. The pre-send
guard now revalidates the global gate, `campaigns`/`messaging_outbound`
capabilities and `messaging_media` after the external materialization window,
proven by a barrier test with a second PostgreSQL connection. Remaining gaps are
cross-cutting (distributed limits, fairness, revocation, reconciliation) and are
registered for Phase 2.7. Commercial authorization stays blocked pending
independent review and operational opt-out/consent tooling. See
[CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md](CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md).

## Phase 2.7B update

| Finding | Status after 2.7B | Notes |
|---|---|---|
| SI-02 inbox polling bypass | Corrected and verified | 13-test PostgreSQL parity suite |
| SI-01 bulk actions cross-tenant | Contained / partially corrected | private bulk execution blocked until 2.7F |
| SI-12 exports | Contained / partially corrected | global admin export explicit; private export disabled |
| SI-03 session revocation | Addressed in 2.7E | shared HTTP session policy; see `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md` |
| SI-04 outbound limit keying | Open | not in 2.7B scope |

Details: `DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md`, `INBOX_EXECUTION_BOUNDARY.md`, `BULK_AND_EXPORT_OWNERSHIP.md`.

## Phase 2.7C update

SI-04, SI-06 and SI-11 were addressed within the 2.7C scope: shared line/tenant
budgets, rate-limit cleanup, and separated attempt/admission semantics with a
PostgreSQL clock. P-006 (general load evidence) remains open. No commercial
enablement. Details: `DISTRIBUTED_RATE_LIMITING.md`,
`RATE_LIMIT_COUNTER_LIFECYCLE.md`.

## Phase 2.7D controls

| Threat | Control | Evidence |
| --- | --- | --- |
| One tenant monopolizes workers | Durable fair cursor + leased tenant/line/global semaphore | Fairness and semaphore PG suites, 4-process experiments |
| Stale worker frees another worker's slot | Token + holder fenced release/renew | Semaphore PG suite, outbox test 39 |
| Expired lease treated as completed external call | Uncertain sends hold the lease; TTL above provider timeout; quarantine preserved | `DISTRIBUTED_CONCURRENCY_CONTROL.md` §6 |
| Revocation after slot, before send | Post-admission revalidation of persisted authorization | Outbox test 40, campaign guard matrix |
| Queue flooding by one tenant | Atomic per-tenant admission under advisory lock | Admission PG suite, outbound test 41 |
| Parked Inbox event busy-loop | Bounded exponential parking backoff, no retry consumption | Inbox parity tests |
| Coordination outage | Fail closed: no send, no local fallback | Rate/semaphore coordination tests |

Residual: strict external concurrency is not proven; Inbox/realtime fairness
and historical consumers are out of scope; TOCTOU is narrowed, not eliminated.

## Phase 2.7E update

| Control | Evidence | Residual |
| --- | --- | --- |
| HTTP access token tied to a persisted, owned, unrevoked session | `require-active-session.test.ts`; `authorization-invalidation.postgres.test.ts` | Provider call is not transactional |
| No sid-less fallback | same | Old tokens require re-login |
| Internal/provider auth keeps its contract | inventory in `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md` | Deployment IAM is external |
| Durable invalidation intent | rollback/commit test; relay retry test | No PG↔Pub/Sub atomicity |
| Per-instance fan-out | two real processes | Poll interval adds latency |
| Duplicate/delayed/out-of-order safe | consumer tests | Invalid input is discarded |
| WebSocket rooms drop on revocation | `websocket-gateway-invalidation.test.ts` | Heartbeat-bounded after loss |
| Line cache cross-instance | handler + multiprocess docs | 60 s TTL on non-sensitive paths |
| Parked Inbox recovery | allowed/denied/foreign tests | Bounded batch only |
| Shared rate capacity cannot increase from a stale config | `distributed-rate-limiter.postgres.test.ts` | Legitimate increase needs an admin path |

No tenant enabled; no commercial authorization granted.

## Phase 2.7G

| Control | Evidence | Residual |
| --- | --- | --- |
| Bulk attempt identity is a random token, not a timestamp | migration 88; `tenant-bulk-actions.postgres.test.ts`; `bulk-claim.multiprocess.postgres.test.ts` | Rolling deploy: a pre-upgrade in-flight lease fails its fenced write and becomes uncertain |
| close_tickets recovery uses the persisted target | `tenant-bulk-actions.postgres.test.ts` | Uncertain items remain quarantined without an admin policy |
| Export actor revalidated before file and credentials | `export-processor.service.test.ts`; `export.routes.test.ts` | Already-issued signed URLs are not retroactively revoked |
| Signed URL TTL reduced and configurable | default 15 min (`EXPORT_SIGNED_URL_TTL_MS`) | The URL is reusable within its TTL |
| Registered commercial exclusion blocks bulk send | `tenant-bulk-actions.postgres.test.ts` | Consent semantics remain a product decision; no Meta compliance claimed |
| Retention preserves evidence | `retention-maintenance.postgres.test.ts`; `inbox-retention.postgres.test.ts` | Periods need legal approval |
| Orphan cleanup requires reference recheck and generation precondition | `storage-orphan-cleanup.test.ts` | No real-provider adapter wired |
| Observability labels are bounded | `operational-observability.test.ts` | Log-based metrics only |

No tenant enabled; no commercial authorization granted.

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

## Phase 2.8A update — AI domain

Status: design-only audit. No tenant AI execution is enabled; tenant-owned
inbound is blocked before the AI engine. The complete AI matrix is
`AI_SECURITY_MATRIX.md`; the defect evidence is `AI_DOMAIN_AUDIT.md` §31.

| ID | Threat | Control today | Status | Destination |
| --- | --- | --- | --- | --- |
| AID-01 | AI tool trusts model-supplied conversation/ticket/citizen/phone | Topic tool allowlist; historical scopes | High gap | 2.8C |
| AID-02 | AI configuration has no tenant owner | Tenant AI blocked; platform-only admin | High gap | 2.8B |
| AID-03 | Global `ai.*` reads/updates every tenant line and credentials | SUPER_ADMIN-only seed; no tenant enabled | High gap | 2.8B |
| AID-04 | External tool reads arbitrary env credential; SSRF/redirect/size | Literal SSRF check; timeout; optional allowlist | High gap | 2.8F |
| AID-05 | AI reply bypasses the tenant outbound chain | Tenant AI blocked; outbound gate false | Medium (latent High) | 2.8E |
| AID-06 | No AI tenant permission or capability | Platform `ai.*` only | Medium | 2.8B/2.8C |
| AID-07 | No AI execution principal/attempt/budget | Historical evidence only | Medium | 2.8C |
| AID-08 | Prompts/tool payloads persisted without retention/redaction | DB access only | Medium | 2.8G |
| AID-09 | No AI quota, rate limit, semaphore or fairness | Per-run caps | Medium | 2.8F |
| AID-10 | Untrusted media text labelled as system context | Guardrail prompt | Medium | 2.8C |
| AID-11 | `/ai-agents` lists all agents/lines to inbox readers | None | Medium | 2.8B |
| AID-12 | Line resolved by citizen phone; global default | Tenant line guard | Medium | 2.8C |
| AID-13 | Handover accepts arbitrary conversation UUID | Historical repository | Low | 2.8D |
| AID-14 | Tenant AI block dead-letters the inbox event | No AI effect | Low | 2.8C |
| AID-15 | Internal multimodal test surface enabled by default | Role guard + flag | Low | 2.8G |
| AID-16 | Plaintext metadata/tool headers; credential DTOs | Platform-only; encrypted tokens | Medium | 2.8B/2.8F |

No Critical AI defect is confirmed. The absence is not proof of security: no
tenant AI execution exists to exercise the boundary.

---

## Phase 2.8B update (AI configuration)

| Surface | Before | After |
| --- | --- | --- |
| AI configuration rows | No owner | Tenant or historical owner; catalogue only for inert internal tool definitions |
| `/admin/ai` | Global, could edit every tenant line | Historical partition only; tenant lines 404 |
| `/tenant/ai` | Did not exist | Tenant configuration under `TenantContext` + `tenant.ai.configuration.*` |
| Line DTOs | Access token ciphertext, metadata secrets | Metadata only (`configured` flags) |
| Tool DTOs | Header and credential values | Header names and `configured` flag |
| External tool credential | Arbitrary env var | Closed catalogue; unknown reference fails closed |
| External tool destination | Optional allowlist, redirects followed | Mandatory allowlist, HTTPS, no redirects, JSON, 1 MiB cap |

AI execution remains blocked; no capability was added. Full status:
[AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md).

Phase 2.8C adds historical source/line/conversation binding, a narrow execution policy, strict tool validation and revalidation around transactional local effects. Configuration permissions do not authorize execution; private execution and bot actions remain blocked. Evidence and pending controls: [AI_EXECUTION_SECURITY_ACCEPTANCE.md](AI_EXECUTION_SECURITY_ACCEPTANCE.md).

Phase 2.8C.1 adds a default-off `human_initiated` boundary with live delegation and transactional
tenant adapters. `tenant.ai.execution` and `ai_execution` exist catalogue-only and are never
granted; no tenant or bot is enabled. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

Phase 2.8D.2 adds a tenant-owned durable workflow execution boundary. Three
catalogue-only permissions (`tenant.workflows.execution.start|read|cancel`), the
default-off `workflows_execution` capability and the default-off
`TENANT_WORKFLOW_EXECUTION_ENABLED` gate protect it. Claims are fenced by lease
and UUID attempt token; checkpoints are transactional; the worker gains no
commercial authority. No tenant is enabled and no grant exists. Commercial
authorization remains blocked. See
[2.8D.2 acceptance](WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md).

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4

| Control | Result |
| --- | --- |
| Wait tenant ownership | Composite FKs + trigger binding to the execution conversation |
| Event tenant ownership | Trigger validates the conversation owner; composite FK for wait consumption |
| One event, one wait | Partial unique index on `consumed_by_wait_id` |
| No reactivation | Guard triggers on waits and events; terminal rows immutable |
| Resume authority | Original principal revalidated; resume permission catalogue-only |
| Default off | No grant, no capability, no tenant enabled; global gate unchanged |
| Autonomous triggers | Closed catalogue with `conversation.message_received` blocked |

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective checkpoint

- SEC-WF-01 closed: the tenant cursor is partitioned by work class (migration
  97), so classes no longer interfere.
- SEC-WF-02 wired behind default-off gates; not deployed.
- Adversarial matrix: 29 DIRECT / 3 PARTIAL (#9, #11, #18).
- No gate, grant, capability or tenant was enabled.
- Evidence: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint

Read-only audit and design; no control is newly implemented and no gate is
enabled. The conversational/document threat matrix (inbound forgery, wrong
tenant, line impersonation, correlation, foreign ticket, handover bypass,
foreign document, malicious file, SSRF, exposure, prompt injection, invented
extraction, ambiguity, replay, duplicate quotation, uncertain effect,
revocation, deadline, retention, unauthorized autonomy) is in
`AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`. Severity is an assessment, not
proof of vulnerability. Rows #9, #11 and #18 remain PARTIAL with proposed direct
tests; `RB-INV` latency under contention remains unresolved.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 update

Inbound authenticated messages can now produce a durable
`conversation.message_received` candidate, gated off by default, and a bound
wait can resume from it only after authority and human-control revalidation.
Resource binding re-proves InboxEvent → line → message → conversation → citizen.
Migration 98 is data-only. No capability, grant, tenant, bot or autonomous
trigger was enabled, and `TENANT_AWARE_INBOUND_BLOCKED` is preserved.
Adversarial row #11 is DIRECT; #9 is DIRECT as of Phase 2.8E.2
(`conversational-ticket-binding.postgres.test.ts`); #18 remains unchanged
because no real provider is enabled.
Evidence: `AI_PHASE_2.8E.1_ACCEPTANCE.md`,
`AI_INBOUND_WORKFLOW_RESUME_ACCEPTANCE.md`,
`AI_PHASE_2.8E.2_ACCEPTANCE.md`.

Phase 2.8E.3 adds the private document rows in `AI_SECURITY_MATRIX.md` (DOC-01
to DOC-11) and their evidence in `AI_PHASE_2.8E.3_ACCEPTANCE.md`: ownership,
physical composite keys, MIME/hash/size validation, active-content containment,
fencing and DTO privacy are implemented; parser isolation, productive OCR,
retention and AI consumption remain open.

Phase 2.8E.4 adds structured extraction controls EXT-01 to EXT-12 in
`AI_SECURITY_MATRIX.md` and their evidence in `AI_PHASE_2.8E.4_ACCEPTANCE.md`:
provider outputs cannot expand authority, evidence is physically bound to the
job source page, schema versions are pinned, and confirmation never grants
commercial authority. A real AI provider, real-document quality and retention
remain open.

## Phase 2.8E.5 quotation case

Quotation access is tenant-scoped by composite foreign keys and service predicates.
Readiness is deterministic and authority comes from the server context, never from a
document, model output or body. The simulated adapter has no network or credential
access. Uncertain outcomes are terminal and never enable a later effect.


## Phase 2.8E.6 update

No gate, grant, tenant or provider was enabled. Open items: D-REVIEW, D-RET, D-REC, RB-INV, RB-IDENTITY, RB-LIMITS, RB-CAPACITY. See `AI_PHASE_2.8E.6_FINAL_ACCEPTANCE.md`.


## Phase 2.8F.0 update

Documentation only. New boundary designs: credential resolution and owner
scope, workload identity separation, budget reservation and usage ledger,
closed provider catalogue, external effect intent and reconciliation, human
approval linkage, parser/OCR sandbox, and data privacy/egress. The provider
threat matrix has 28 rows. Confirmed gaps: no usage ledger; quotation fairness
(E6-F04); process-cached line credentials without versioning; literal-only SSRF
validation; no uncertain reconciliation. Verdicts: A/G/H APPROVED WITH
EXPLICIT CONDITIONS; B/C/D/E APPROVED AS DESIGN; F BLOCKED BY INSUFFICIENT
EVIDENCE; I BLOCKED BY INSUFFICIENT EVIDENCE. See
`AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md`.

## Phase 2.8F.1 - credential boundary

| Control | State | Evidence |
| --- | --- | --- |
| Explicit owner (`platform`/`tenant`/`line`) | implemented | physical CHECK + composite FK |
| Exact-owner lookup, no fallback | implemented | resolver tests |
| Operation catalogue derives provider/purpose | implemented | resolver tests |
| Authorization separate from infrastructure | implemented port, deny-all default | unit |
| Gates default-off | implemented | code |
| Version lifecycle + terminal revocation | implemented | PostgreSQL trigger + tests |
| Single active version | implemented | partial unique index |
| Append-only lifecycle evidence | implemented | trigger |
| Secret value never in metadata/DTO/audit | implemented | sentinel tests |
| Productive secret backend | **unavailable** (GCP adapter fails closed) | code |
| Per-workload IAM identities | **pending** (`RB-IDENTITY`) | none |
| Independent review | **pending** (`D-REVIEW`) | none |

## Phase 2.8F.2 update

| Control | State | Evidence |
| --- | --- | --- |
| Budget authority in PostgreSQL | implemented | migration 103 + postgres tests |
| Reservation identity and replay | implemented | postgres tests |
| Append-only usage ledger | implemented | trigger + direct SQL rejection |
| Projection verification | implemented (read-only) | tamper test |
| Revocation during secret resolution | **fixed**: version and owner revalidated after the store await | blocking FakeSecretStore test |
| Productive budget limits | **not approved** | no tenant policy, no grant |
| Real provider usage accounting | **pending** | fake/synthetic only |
| Prices or billing | **out of scope** | none |


## Phase 2.8F.3 update

| Control | State | Evidence |
| --- | --- | --- |
| External operation catalogue | implemented, all 11 production operations **blocked**; DML immutable | migration 104 + PostgreSQL tests |
| `external_tools` capability / external permission | default-false / catalogue permission with zero grants | PostgreSQL tests |
| Request/header/output authority guard | implemented | unit tests |
| SSRF address policy and DNS pinning | implemented; all resolved addresses checked, transport uses pinned address | unit + local TLS tests |
| Controlled HTTPS transport | implemented: no redirects, no compression, JSON-only, byte/time bounds, no ambient proxy | local TLS tests |
| Effect binding, budget hold link and evidence | implemented, physical ownership/immutability/one-way lifecycle triggers | PostgreSQL tests |
| Fencing and uncertain containment | implemented at gateway/repository; `uncertain` terminal and hold retained | unit + PostgreSQL tests |
| Network egress deny-by-default | **pending** (infrastructure) | none |
| Production wiring and real provider adapters | **not implemented** | no caller/route/adapter |
| Reconciliation and human approval | **not implemented**; 2.8F.4 | none (`D-REC`) |
| Crash recovery / process-kill proof | **not tested** | none |
| Independent security review | **pending** (`D-REVIEW`) | none |

## Phase 2.8F.5.4.1 update (2026-12-15)
F.5.4.1 threats added: credential-kind confusion, cross-tenant effect binding,
schema/model/request-hash manipulation, budget evasion by replay, usage
under/over-reporting, duplicate settlement, prompt injection, authority-key
injection, timeout/cancellation ambiguity. Controls: persisted-kind check,
composite FKs, closed catalogue, canonical hashes, measured settlement,
atomic batch, no automatic retry. Evidence is local; no real-model or
real-provider claim. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
Asset added: verified field evidence (page id, UTF-16 offsets, quote hash, page
hash) and the provider allowed-field projection digest. Threats added: evidence
from a foreign page or tenant; invented offsets; real quote with wrong value;
provider-declared ambiguity used to force a state; withheld sensitive field
returned; provider model substitution. Controls: tenant-scoped page map,
persisted hash re-verification, offset checking in code units, deterministic
value-support policy, review states instead of winners, closed projection,
model identity check. Residual: substring support is not entailment.
