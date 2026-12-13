# Campaign isolation plan (Phase 2.6)

Status: design only. No implementation, migration or backfill was performed.
The audit evidence is in [CAMPAIGN_DOMAIN_AUDIT.md](CAMPAIGN_DOMAIN_AUDIT.md).
The threat matrix is in
[CAMPAIGN_SECURITY_MATRIX.md](CAMPAIGN_SECURITY_MATRIX.md).

## 1. Principles

1. A campaign belongs to exactly one tenant. The tenant is derived from the
   authorized context at creation and from persisted rows at execution/ingest.
2. A campaign, its line, its template/WABA, its media and its recipient contacts
   must agree on the same tenant. A UUID is never authorization.
3. Historical rows with no verified owner stay `tenant_id = NULL` and are
   reachable only through an explicit platform-historical scope.
4. Marketing capability availability is not authorization. The RBAC
   permission, the tenant capability, the tenant status, the membership, the
   line state and the server-side outbound gate are independent checks.
5. Reuse existing mechanisms: `TenantContext`, branded repository scopes,
   `TenantCapability`, `OutboxEvent`, attempt fencing, bounded retries and
   `uncertain` quarantine. A parallel mechanism needs an explicit justification.
6. No tenant is enabled by this plan. `TENANT_OUTBOUND_MESSAGING_ENABLED` stays
   `false` until every checkpoint and the independent review are complete.
7. Preserve commercial WhatsApp campaigns; do not reintroduce electoral modules.

## 2. Target ownership model

```
Tenant 1 ──< Campaign >── 1 CommunicationLine (same tenant)
   │            │
   │            ├──< CampaignRecipient >── 0..1 Citizen (same tenant or historical)
   │            │        └── 0..1 provider message (wamid) ── Message (same tenant)
   │            └── 0..1 CampaignAttachment (same tenant, claimed)
   │
   └──< ManagedTemplate (WABA belongs to tenant)
             └──< TemplateStatusEvent (derived)
```

- `campaigns.tenant_id`: nullable for history, immutable afterwards, FK
  `RESTRICT`.
- `campaign_attachments.tenant_id`: nullable for history, immutable, FK
  `RESTRICT`, composite agreement with line and (when claimed) campaign.
- `managed_templates.tenant_id`: nullable for history, immutable; provider
  `template_id` remains the PK.
- `template_status_events.tenant_id`: nullable for history; derived from the
  verified WABA/line.
- `campaign_recipients`: no independent tenant column is required if composite
  FKs/triggers can enforce agreement with the campaign and the citizen. If the
  worker needs tenant-leading claims, a derived `tenant_id` column can be added
  with the same immutability rule.
- Provider identifiers stay globally unique external identities.

## 3. Checkpoints

### 2.6B — Campaign data ownership and PostgreSQL integrity

- **Objective:** give the campaign domain an explicit or safely derived owner
  and database-enforced agreement, without backfill.
- **Dependencies:** 2.6A audit; existing Tenant and CommunicationLine tables.
- **Files affected:** `backend/prisma/schema.prisma`, a new additive migration,
  a read-only diagnostic script, `TICKET`-style ownership docs.
- **Changes:**
  - `campaigns.tenant_id` (nullable) + FK + `(tenant_id, id)` unique + tenant
    indexes + immutability/consistency trigger with the line.
  - `campaign_attachments.tenant_id` + FKs to creator/line + composite
    `(tenant_id, line_id)` to lines and `(tenant_id, campaign_id)` to campaigns.
  - `managed_templates.tenant_id` and `template_status_events.tenant_id` with
    WABA/line agreement (or a documented derived-read alternative).
  - Trigger: recipient citizen tenant agrees with campaign tenant when both are
    non-null; historical rows may keep null citizen ownership.
  - Tenant-scoped idempotency unique index (expand, keep the old one until
    contract).
  - No data change for existing rows; a read-only ownership report groups
    unambiguous and ambiguous rows.
- **Migrations:** one additive migration; no backfill; no edit of applied ones.
- **Risks:** composite FK cycles (campaign ↔ attachment), legacy rows with
  dangling `line_id`/`created_by`, WABA shared by tenants.
- **Tests:** real PostgreSQL: cross-tenant FK rejection, tenant clear/reassign
  rejection, line/campaign/citizen mismatch rejection, historical null stays
  invisible, idempotency key separation.
- **Acceptance:** `prisma validate`; migration from empty and as an upgrade;
  integrity suite green; no tenant row assigned.
- **Blockers:** ownership of historical rows cannot be proven; keep them null.
- **Containment before continuing:** campaigns remain legacy/platform-only and
  disabled for tenants.

### 2.6C — Scoped repositories, services and audiences

- **Objective:** every campaign read/write requires an authorized scope; the
  audience is selected only from the same tenant.
- **Dependencies:** 2.6B.
- **Files affected:** new `campaign-scope.ts`, `campaign.repository.ts`,
  `campaign.service.ts`, `campaign-contract.ts`, `campaigns.routes.ts`, new
  tenant campaign router/controller, audience helpers.
- **Changes:**
  - Branded, runtime-validated scopes: tenant, platform-historical,
    infrastructure. No optional tenant id and no default.
  - Scoped campaign and recipient access. `list`/`detail` no longer global.
  - Citizen audience uses the scoped CRM repository; every id must belong to the
    campaign tenant. CSV stays supported but is explicitly the tenant's own list.
  - Attachment lookup scoped by tenant, line and template.
  - Tenant-scoped idempotency behavior.
- **Migrations:** none expected (schema in 2.6B).
- **Risks:** breaking the legacy admin UX; dual-tenant users; large CSV.
- **Tests:** unit scope contract; real PostgreSQL two-tenant audience,
  cross-tenant citizen rejection, UUID 404 without existence leak.
- **Acceptance:** no campaign query without a scope; no global fallback;
  historical scope never returns tenant rows.
- **Blockers:** none.
- **Containment:** legacy routes stay platform-historical; tenant routes require
  context and capability.

### 2.6D — Templates, media and communication lines

- **Objective:** bind lines, WABAs, templates and media to the tenant.
- **Dependencies:** 2.6B, 2.6C; Attachment ownership from 2.4H.
- **Files affected:** `template-management.service.ts`, `templates.routes.ts`,
  `campaign-media.service.ts`, `whatsapp-line-config.resolver.ts`,
  `communication-line-cache.service.ts`, `message.service.ts` (unbound
  attachment lookup), storage provider.
- **Changes:**
  - Line selection requires tenant ownership; `lines()` filters by tenant.
  - WABA is mapped to tenant through owned lines; template registry is
    tenant-owned; provider identity stays unique.
  - Template status stream derives its WABA from an authorized line.
  - Campaign media moves to the private tenant namespace with signed URLs,
    tenant-prefixed keys and owned rows (reuse Attachment guarantees).
  - Resolver exposes tenant (or a new ownership-check method) and security send
    paths use `bypassCache`.
  - Unbound Attachment reuse is fixed by requiring tenant agreement; the client
    cannot choose the owner line.
- **Migrations:** if 2.6B did not add every column, add only additive ones.
- **Risks:** real public objects exist; moving them needs a verifiable plan.
  Do not move or delete real files now.
- **Tests:** fake storage; line/WABA/template agreement; cross-tenant reuse;
  deactivated line/rotated credential.
- **Acceptance:** no template or media operation against a foreign line; no
  public URL for tenant media.
- **Blockers:** real bucket migration authorization.

### 2.6E — HTTP authorization and capabilities

- **Objective:** tenant-aware routes with minimal RBAC and capabilities.
- **Dependencies:** 2.6C, 2.6D.
- **Files affected:** tenant campaign router/controller, capability catalog and
  enum migration, permission seed/migration, OpenAPI, frontend API client.
- **Changes:**
  - `/api/v1/tenant/campaigns` with JWT → TenantContext → permission →
    capability → scoped controller.
  - Add `campaigns` capability (and decide `templates` separately).
  - Candidate permissions: `tenant.campaigns.read`, `manage`, `execute`,
    `tenant.templates.read/manage`. Never auto-grant to Owner.
  - Legacy `/api/v1/campaigns` stays platform-historical and cannot see tenant
    rows.
- **Migrations:** capability enum + permission catalogue rows only.
- **Risks:** permission sprawl; template capability affects conversational use.
- **Tests:** HTTP negative matrix for two tenants, dual user, no membership,
  suspended membership/tenant, capability off, missing permission, Owner with
  none, platform admin.
- **Acceptance:** every route denies without the full chain; OpenAPI updated.
- **Blockers:** capability naming decision.

### 2.6F — Scheduling, workers and safe campaign execution

- **Objective:** tenant-correct, idempotent, bounded execution.
- **Dependencies:** 2.6E; Outbox and attempt-fence guarantees from 2.4F/2.4G.
- **Files affected:** `campaign-worker.service.ts`, `campaign-message.service.ts`,
  `campaign-status.service.ts`, task dispatcher, worker app, reconciler,
  outbox integration, state-machine migration if pause/cancel is required.
- **Changes:**
  - Worker rebuilds tenant from campaign + line rows, never from payload.
  - Enforce global outbound gate, `campaigns` capability, `messaging_outbound`
    capability (for external sends), tenant/membership status, line active,
    actor/permission revalidation.
  - Represent each send intent in `OutboxEvent` (or add a documented attempt
    token + fence to the campaign recipient) so the provider call has a durable
    pre-call fence, correlation and uncertain quarantine.
  - Stable intent identity `(tenant, campaign, recipient)`; no auto-resend of
    uncertain outcomes.
  - Add pause/resume/cancel only if the product requires them; cancellation
    stops pending work, never accepted sends.
  - Per-tenant concurrency and fair scheduling; configurable technical limits,
    no commercial quota.
- **Migrations:** attempt token/outbox linkage; optional lifecycle states.
- **Risks:** large refactor; duplicate sends; lost status; stuck leases.
- **Tests:** two concurrent workers, crash windows, revocation mid-flight,
  capability disabled, tenant suspended, line disabled, retry, cancel,
  uncertain reconciliation.
- **Acceptance:** no send without the full authorization chain; no automatic
  resend after an unknown outcome; exactly-once external is not claimed.
- **Blockers:** none technical; Outbox reuse must be confirmed.

### 2.6G — Delivery status, analytics and realtime

- **Objective:** statuses and metrics stay inside the owning tenant.
- **Dependencies:** 2.6F.
- **Files affected:** `campaign-status.service.ts`, `campaign-message.service.ts`,
  `delivery-status.service.ts` (coordination), realtime gateway/contracts,
  campaign detail service, frontend.
- **Changes:**
  - Webhook resolves line → tenant; campaign joined by line + tenant; recipient
    checked; no cross-company update.
  - Message projection uses tenant scopes and never creates historical rows for
    tenant campaigns.
  - Campaign statistics scoped; no global aggregates.
  - Campaign realtime room `tenant:{id}:campaigns` gated by campaign read, or no
    campaign room if not justified. Never reuse ticket/messaging rooms
    automatically. Never emit private data to `platform:admin`.
  - Reconciliation compares wamid/status with provider truth; uncertain stays
    manual.
- **Migrations:** optional status mapping table/index; no backfill.
- **Risks:** duplicate status application; realtime leak; stale counts.
- **Tests:** webhook from line A cannot touch B; out-of-order statuses; two
  tenants; dual user; realtime subscription denial.
- **Acceptance:** no cross-company status or metric; documented revocation
  window.

### 2.6H — Security verification and final acceptance

- **Objective:** prove the matrix, document residuals and seek independent
  review.
- **Dependencies:** all previous checkpoints.
- **Files affected:** test suites, this document set, acceptance report.
- **Changes:** no product behavior except corrections for reproduced defects.
- **Tests:** full negative matrix, concurrency, regression, disposable
  PostgreSQL, fake provider/storage, Pub/Sub emulator where available.
- **Acceptance:** technical acceptance with residual risks. Independent security
  acceptance remains blocked if no reviewer is available; commercial
  authorization remains blocked.
- **Blockers:** independent reviewer; no tenant enablement.

## 4. Sequencing and containment

```
2.6B ─► 2.6C ─► 2.6D ─► 2.6E ─► 2.6F ─► 2.6G ─► 2.6H
```

- Do not start a checkpoint while its predecessor has an open cross-tenant
  integrity failure.
- Campaigns stay disabled for tenants after every checkpoint until 2.6H and
  rollout authorization.
- The legacy platform path may keep operating for historical rows only; it must
  never read tenant rows.
- No checkpoint may enable a tenant or change `TENANT_OUTBOUND_MESSAGING_ENABLED`.

## 5. Proposed migrations (not created)

| Checkpoint | Migration (additive only) | Purpose |
| --- | --- | --- |
| 2.6B | `campaign_tenant_ownership` | campaign/attachment/template/status tenant columns, FKs, unique keys, triggers, indexes |
| 2.6E | `campaign_capability_and_permissions` | capability enum value + permission catalogue rows |
| 2.6F | `campaign_execution_fence` | attempt token/outbox link; optional lifecycle states |

No migration was created in this audit. Existing migrations must not be edited.
Historical backfill needs a separate authorized checkpoint with dry-run,
idempotency, audit and explicit mappings.

## 6. Acceptance criteria for Phase 2.6

1. Every campaign read/write has a mandatory scope and a tenant-derived filter.
2. PostgreSQL rejects cross-tenant campaign/line/template/media/contact
   references.
3. Every HTTP route enforces context, permission, capability and ownership.
4. Every worker rebuilds a tenant context from persisted rows and revalidates
   availability, capability and line state before the provider call.
5. No automatic resend after an unknown external outcome.
6. Delivery status and analytics cannot cross tenants or reach the platform
   room.
7. Legacy rows stay historical unless ownership is proven.
8. No tenant is enabled and no real send is performed by the verification.

## 7. Open decisions

- Capability shape: resolved in 2.6E as two independent capabilities,
  `campaigns` and `templates`; template use for messaging keeps its own
  capability and is not coupled to campaigns.
- Whether to represent campaign sends in `OutboxEvent` or extend the campaign
  recipient with an attempt fence.
- Whether pause/resume/cancel are product requirements (they do not exist
  today).
- How to map a WABA to a tenant when a line is shared or a WABA has multiple
  lines.
- Whether campaign recipients need a derived tenant column for worker indexes.

## 8. Phase 2.6B implementation status

2.6B and 2.6C are technically implemented. See
[CAMPAIGN_DATA_OWNERSHIP.md](CAMPAIGN_DATA_OWNERSHIP.md) and
[CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md).

| 2.6B item | Status |
| --- | --- |
| `campaigns.tenant_id` + FK + `(tenant_id,id)` + tenant indexes | Implemented and verified |
| Campaign/line/phone consistency and immutability | Implemented and verified |
| `campaign_attachments.tenant_id` + creator/line/composite FKs | Implemented and verified |
| `managed_templates.tenant_id` + WABA policy | Implemented and verified |
| `template_status_events.tenant_id` + registry agreement | Implemented and verified |
| Recipient Citizen/wamid agreement | Implemented and verified |
| Tenant idempotency index | Implemented; 2.6C migration 79 replaced the global index with tenant + historical partial indexes |
| No data change for existing rows | Verified by upgrade test |
| Read-only ownership report | `backend/scripts/diagnostics/campaign-ownership-audit.sql` |
| Two-tenant PostgreSQL tests | 27 integrity/containment tests + 3 upgrade tests |
| Campaigns disabled for tenants | Still disabled; no capability/permission |

2.6C delivered scoped repositories, services and audiences. Open for the next
checkpoints: private media, line/WABA-aware template operations and unbound
Attachment reuse (2.6D); tenant HTTP authorization (2.6E); Outbox execution
(2.6F); webhook/status/realtime (2.6G).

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
- Checkpoint 2.6E is complete: capability/permission catalogue, tenant routers, OpenAPI and frontend clients.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

The execution authorization and per-recipient outbox intents close the "tenant-aware execution" item; delivery results, analytics and realtime remain for 2.6G.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).
