# Campaign security matrix and test plan (Phase 2.6A)

Status: audit and design only. No tenant enabled, no real send, no production
account. Evidence references are to the repository at the audit baseline.

Status vocabulary: **CONFIRMED** (reproduced from code), **POTENTIAL** (plausible,
not reproduced), **CONTROL** (existing control verified or documented),
**BLOCKED** (cannot be verified here), **OPEN** (no control yet).

## 1. Threat model

| ID | Threat | Preconditions | Impact | Existing control | Status | Evidence | Owner phase |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CM-01 | Cross-tenant campaign read by UUID | Any global campaign-view user; or a future tenant user on the legacy route | Full campaign, recipient phones and statuses of another company | None | **CONFIRMED** | `campaign.service.ts` `detail`, `list` | 2.6C |
| CM-02 | Cross-tenant campaign creation against a foreign line | Caller knows a line UUID (listable) | Sends using another company's WhatsApp credentials | `assertOwnership` only proves template↔WABA | **CONFIRMED** | `campaign.service.ts` `create`; `template-management.service.ts` `config` | 2.6C/D |
| CM-03 | Cross-tenant audience | Caller knows citizen UUIDs | Copies another company's contact data and messages them | Consent filter only | **CONFIRMED** | `campaign.service.ts` citizen branch | 2.6C |
| CM-04 | Cross-tenant media reuse / public media | Campaign create + template view; dual-tenant uploader | Public file; Tenant A media used in Tenant B | `createdBy`/`lineId` check only | **CONFIRMED** | `campaign-media.service.ts` `upload` | 2.6D |
| CM-05 | Campaign send after tenant suspension / capability disabled / actor revocation | A queued campaign | Unauthorized external send; resource abuse | None | **CONFIRMED** | `campaign-worker.service.ts`; no gate/capability/membership check | 2.6F |
| CM-06 | Stale credential or deactivated line used | Line cache TTL not expired | Send with rotated/disabled credentials | Resolver checks `isActive` on cached value only | **CONFIRMED** | `campaign-worker.service.ts` `send` without `bypassCache` | 2.6D/F |
| CM-07 | Delivery status applied to another company | Campaign phone snapshot inconsistent with line | Wrong recipient status; message status confusion | Phone number id + phone/callback match | **POTENTIAL** | `campaign-status.service.ts` `ingest` | 2.6G |
| CM-08 | Worker job tampered to another campaign | Ability to enqueue or edit task payload | Sends for an arbitrary campaign | Cloud Tasks authentication; id only | **POTENTIAL** | `worker-app.ts` `/tasks/process-campaign` | 2.6F |
| CM-09 | Duplicate sends after interruption | Crash after Meta accepted, before persistence | Duplicate WhatsApp message | `sending` state + 120 s stale → `uncertain`; never requeued | **CONTROL (partial)** | `campaign-worker.service.ts` `processBatch` | 2.6F |
| CM-10 | Uncertain outcome automatically resent | Retry logic | Duplicate external send | `uncertain` is terminal for automatic work | **CONTROL** | worker and tests | 2.6F |
| CM-11 | Idempotency key collision across tenants | Dual-tenant user reuses a key | Returns another tenant's campaign metadata | Unique per creator only | **CONFIRMED** | `campaign.service.ts`; schema `@@unique([createdBy, idempotencyKey])` | 2.6B/C |
| CM-12 | Template operations on a foreign WABA | `plantillas.view` or `conversaciones.update` | Read/create/edit/delete templates with another company's token | None | **CONFIRMED** | `templates.routes.ts`; `template-management.service.ts` `lines`, `config` | 2.6D |
| CM-13 | Template status stream cross-company | Caller knows a line UUID | Template names/ids/statuses disclosed | WABA from line | **CONFIRMED** | `/templates/stream`; `template-status.service.ts` `since` | 2.6D/G |
| CM-14 | Statistics leak through counts/exports | Campaign view | Comparative disclosure; no export exists | None | **CONFIRMED (counts)** | `campaign.service.ts` `detail` | 2.6G |
| CM-15 | Realtime leak to platform admin or another tenant | Historical projection; subscription | Message/conversation content disclosure | Realtime owner from conversation; messaging room permission | **POTENTIAL** | `campaign-message.service.ts`; realtime gateway | 2.6G |
| CM-16 | Resource exhaustion by one tenant | Many campaigns/lines | Shared worker/DB degradation | Per-line rate limit only | **CONFIRMED** | `campaign-worker.service.ts` `start`; `PostgresRateLimiter` | 2.6F |
| CM-17 | Opt-out bypass | CSV audience or consent withdrawal | Message to a contact who opted out | None | **CONFIRMED (missing mechanism)** | `campaign-contract.ts`; no exclusion model | 2.6F |
| CM-18 | Capability bypass by a client flag | Tenant route | Enables a module without server authority | None today (no tenant route) | **OPEN** | `tenant-capability.catalog.ts` has no campaigns | 2.6E |
| CM-19 | Verified tenant context widened by a permission claim | Request body/query | Cross-tenant filter | Tenant context is server-derived in existing modules | **CONTROL (pattern)** | `tenant-context.middleware.ts` | 2.6E |
| CM-20 | Platform admin receives tenant campaign data | Global campaign route | Privacy violation | None for campaigns | **CONFIRMED** | `campaigns.routes.ts` global | 2.6C/E |
| CM-21 | Attachment owner reassigned or cleared | Direct DB write or future route | Historical/tenant confusion | Attachment trigger (messaging) only; none for campaign attachments | **CONFIRMED** | migration 51; migration 70 | 2.6B |
| CM-22 | WABA shared across tenants | Provider account sharing | Template cross-visibility | None | **POTENTIAL** | no WABA-tenant model | 2.6D |
| CM-23 | Public media URL accessed without authentication | Knowledge of URL | File disclosure | Bucket public by policy | **CONFIRMED (design)** | `campaign-media.service.ts` | 2.6D |
| CM-24 | Delivery accepted confused with delivered | UI/metrics | False delivery claims | Separate status fields; test asserts acceptance ≠ delivery | **CONTROL** | `campaigns.test.ts` | 2.6G |
| CM-25 | Historical campaign assigned to the first tenant | Backfill | Data disclosure | No backfill exists | **OPEN (not executed)** | this audit | later |

## 2. Confirmed defect register

The detailed register with severity, evidence and correction is in
[CAMPAIGN_DOMAIN_AUDIT.md §24](CAMPAIGN_DOMAIN_AUDIT.md#24-confirmed-defects)
(`C-01` … `C-17`). Summary:

| Severity | Count | IDs |
| --- | --- | --- |
| High | 6 | C-01 … C-06 |
| Medium | 10 | C-07 … C-16 |
| Low | 1 | C-17 |

No Critical defect was confirmed: no unauthenticated cross-tenant write was
reproduced, and the webhook is HMAC-verified per line.

## 3. Test matrix

### 3.1 Actors and fixtures

| Fixture | Purpose |
| --- | --- |
| Tenant A / Tenant B | Isolation pair |
| Owner A, Owner B | No automatic operational permissions |
| Dual user (member of A and B) | Cross-tenant reuse and active-tenant switching |
| Read user A | `campaigns.read` only |
| Manage user A | `campaigns.manage` |
| Execute user A | `campaigns.execute` + outbound chain |
| User without membership | Denied |
| Suspended membership | Denied despite a valid JWT |
| Suspended tenant | Denied |
| Capability disabled | Denied even with permission |
| Global platform admin | Cannot widen tenant scope; no campaign data |
| Historical campaign (tenant NULL) | Invisible to tenant A/B |
| Contact A / Contact B | Same phone allowed across tenants |
| Line A / Line B | Independent credentials and phone number ids |
| Template A / Template B | Independent WABAs |
| Fake storage | Records keys and enforces namespace |
| Fake WhatsApp provider | Records payload/line; never calls Meta |
| Two concurrent workers | Claim/lease/fence |
| Attachment A (unbound) | Cross-tenant reuse attempt |

### 3.2 Cases

Legend: **PG** real PostgreSQL required, **U** unit, **H** HTTP with a real
disposable database, **E** emulator/fake external service.

| # | Case | Expected | Kind | Phase |
| --- | --- | --- | --- | --- |
| T-01 | Tenant A lists campaigns | Only A rows | H+PG | 2.6C |
| T-02 | Tenant A reads B campaign UUID | 404, no existence leak | H+PG | 2.6C |
| T-03 | Tenant A creates with line B | 404/403 | H+PG | 2.6C |
| T-04 | Tenant A audience includes citizen B | 400/403; no phone copied | H+PG | 2.6C |
| T-05 | Same phone in citizen A and B | Both can exist; each campaign sees its own | PG | 2.6B/C |
| T-06 | Campaign A references line B by FK | Rejected by PostgreSQL | PG | 2.6B |
| T-07 | Campaign tenant cleared/reassigned | Rejected by trigger | PG | 2.6B |
| T-08 | Recipient references citizen of another tenant | Rejected | PG | 2.6B |
| T-09 | Attachment A claimed by campaign B | Rejected | PG | 2.6B |
| T-10 | Attachment tenant reassigned | Rejected | PG | 2.6B |
| T-11 | ManagedTemplate A attached to tenant B | Rejected | PG | 2.6B/D |
| T-12 | Dual user reuses an idempotency key in B | Separate campaign or conflict, never A's campaign | PG | 2.6B/C |
| T-13 | Dual user reuses media A in B | Denied | H+PG+E | 2.6D |
| T-14 | Template operation on line B as A | Denied | H+PG | 2.6D |
| T-15 | Template stream for B as A | Denied | H+PG | 2.6D |
| T-16 | Media upload namespace | Tenant-prefixed private key; signed URL only | U+E | 2.6D |
| T-17 | Owner without permissions | Denied on every campaign route | H+PG | 2.6E |
| T-18 | Read user tries create/execute | Denied | H+PG | 2.6E |
| T-19 | Manage user tries execute | Denied unless execute permission | H+PG | 2.6E |
| T-20 | Capability disabled | Denied despite permissions | H+PG | 2.6E |
| T-21 | Suspended membership/tenant | Denied | H+PG | 2.6E |
| T-22 | Body/query `tenantId` filter | Ignored or narrowed; never widens | H+PG | 2.6E |
| T-23 | Outbound global gate false | No provider call | U+PG+E | 2.6F |
| T-24 | Worker processes campaign after capability off | Parked, no send | U+PG+E | 2.6F |
| T-25 | Worker processes after membership/actor revoked | No send | U+PG+E | 2.6F |
| T-26 | Line deactivated after campaign queued | No send | U+PG+E | 2.6F |
| T-27 | Credential rotated | New credential used (cache bypass) | U+PG | 2.6F |
| T-28 | Two workers claim one recipient | One provider call | PG+E | 2.6F |
| T-29 | Crash after provider acceptance | No automatic resend; uncertain/manual | PG+E | 2.6F |
| T-30 | Throttling | Bounded retry with backoff | U+PG | 2.6F |
| T-31 | Cancel pending campaign | Stops pending, not accepted sends | H+PG+E | 2.6F |
| T-32 | Webhook status for line A vs campaign B | No update | PG | 2.6G |
| T-33 | Out-of-order statuses | No regression; read stays terminal | PG | 2.6G |
| T-34 | Delivery vs accepted | Distinct fields; no false delivered | PG | 2.6G |
| T-35 | Statistics scoped | No cross-tenant aggregates | H+PG | 2.6G |
| T-36 | Realtime campaign event | Only the authorized tenant room | U+PG | 2.6G |
| T-37 | Subscribe to another tenant's campaign room | Denied | U+PG | 2.6G |
| T-38 | Historical campaign | Not visible to A/B; platform-historical only | PG | 2.6C |
| T-39 | Unauthenticated request | 401 | H | all |
| T-40 | Missing/invalid tenant header | 400, fail closed | H | 2.6E |

### 3.3 Environment requirements

- **Real PostgreSQL:** every constraint, trigger, composite FK, unique index,
  claim/lease, concurrent worker and webhook-status case (T-05 … T-12, T-28,
  T-29, T-32 … T-34, T-38).
- **HTTP with a disposable database:** route authorization and negative matrix
  (T-01 … T-04, T-13 … T-15, T-17 … T-22, T-31, T-35, T-39, T-40).
- **Fake/emulator:** WhatsApp provider (`fetch` fake), GCS storage fake,
  Pub/Sub emulator for distributed realtime. No real Meta call.
- **Unit only:** payload building, variable validation, state transitions, scope
  constructors.

## 4. Acceptance states

| State | Result for Phase 2.6A |
| --- | --- |
| A. Audit | Complete |
| B. Implementation | Not started |
| C. PostgreSQL verification | Only legacy campaign tests run (4 passed); tenant matrix pending |
| D. Independent security review | **Blocked**: no independent reviewer |
| E. Commercial authorization | **Blocked**: no tenant enabled, rollout unmet |

Campaigns must remain disabled for tenants. `TENANT_OUTBOUND_MESSAGING_ENABLED`
remains `false`.

## 5. Phase 2.6B verification update

Status vocabulary is unchanged. The physical ownership controls were verified
by `campaign-tenant-integrity.postgres.test.ts` (27 tests) and
`campaign-tenant-upgrade.postgres.test.ts` (3 tests).

| Threat | 2.6B result |
| --- | --- |
| CM-01 / CM-20 | **Contained** on the legacy route: list/count/detail are historical-only. 2.6C added the scoped repository/service boundary; tenant HTTP remains 2.6E. |
| CM-02 / CM-12 | **Contained**: legacy create/template operations refuse a tenant-owned line. |
| CM-03 | **Contained**: legacy citizen audience filters `tenant_id IS NULL`. |
| CM-04 / CM-23 | **Contained**: no tenant media is uploaded; public bucket unchanged. Private media is 2.6D. |
| CM-05 / CM-06 | **Contained**: worker returns `noop` for tenant-owned campaigns before resolving credentials or sending. |
| CM-07 | **Contained**: status webhook matches historical campaigns only. |
| CM-11 | **Resolved in 2.6C**: migration 79 replaced the global index with tenant + historical partial indexes after adapting every consumer. |
| CM-13 | **Contained**: stream is historical-only and denies a WABA shared with a tenant line. |
| CM-15 | **Contained**: message projection returns for tenant-owned campaigns. |
| CM-21 | **Controlled**: attachment owner/line/template/campaign are immutable and agreed. |
| CM-22 | **Documented policy**: a WABA shared across tenants cannot be privately owned; the template registry rejects it. |
| CM-25 | **Open (not executed)**: no backfill; diagnostic is read-only. |

Test-matrix cases now verified: T-05, T-06, T-07, T-08, T-09, T-10, T-11 (owner
agreement), T-38 (historical invisibility on legacy reads), plus worker, media,
webhook and message-projection containment. T-12 remains blocked by the global
idempotency index. HTTP tenant cases T-01…T-04, T-13…T-22 remain for later
checkpoints.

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
- The 2.6E HTTP matrices cover the negative chain, two tenants, a dual user, capability-off, Owner-without-permission, platform admin without membership, foreign UUID 404, idempotency/concurrency, media ownership and blocked execution.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

The execute row is now wired: `tenant.campaigns.execute` + `tenant.messaging.send` + campaigns/messaging_outbound capabilities + global gate + ownership + eligibility. Manage still grants no execution.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G evidence: campaign delivery correlation and monotonic transitions (campaign-delivery.postgres.test.ts), execution HTTP matrix and results authorization (tenant-campaigns-http.postgres.test.ts), campaign room separation (websocket-gateway-campaign-rooms.test.ts).


## Phase 2.6H update

Final acceptance for the campaign domain. No tenant enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

- Dedicated pre-send revalidation window test added (barrier + second PostgreSQL
  connection). The guard now also re-reads the global gate, the `campaigns` and
  `messaging_outbound` capabilities, and requires `messaging_media` for media
  before and after the upload window.
- Evidence totals: 1941 unit, 564 PostgreSQL, 13 + 2 distributed realtime, 673
  frontend tests; typecheck/lint/build pass.
- Remaining OPEN/BLOCKED: global fairness and distributed limits, immediate
  distributed revocation, operational opt-out registration, administrative
  reconciliation, revoked-execution recovery, private template SSE (kept
  blocked), independent review.
- Verdicts: functional APPROVED WITH CONDITIONS; technical APPROVED WITH
  CONDITIONS; 2.7 continuation APPROVED WITH CONDITIONS; commercial
  authorization BLOCKED BY INSUFFICIENT EVIDENCE.

Authoritative record: [CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md](CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md).

## Phase 2.7D update (C-14)

| Control | Status | Evidence |
| --- | --- | --- |
| Per-tenant in-flight cap for campaign intents | Implemented | Distributed semaphore, tenant dimension |
| Fair selection between tenants | Implemented for private outbound | Durable cursor selector |
| No campaign monopoly over customer-care messaging | Bounded by shared tenant/line slots; no strict class priority | 2.7D shared-budget test |
| Preparation cannot silently exceed queue depth | Implemented, resumable | Admission in `persistIntent` |
| Post-slot revocation/opt-out revalidation | Implemented | `revalidateAfterAdmission` |

C-14 is addressed within the private outbound path; it is not a universal
fairness guarantee for historical campaign consumers.
