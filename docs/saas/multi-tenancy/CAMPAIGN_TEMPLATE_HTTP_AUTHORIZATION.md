# Campaign and template HTTP authorization (Phase 2.6E)

Status: **implemented and verified technically.** No tenant was enabled, no
campaign was executed, no WhatsApp message was sent, no Meta production account
was queried, no bucket or ACL was changed and `TENANT_OUTBOUND_MESSAGING_ENABLED`
stays `false`. Phase 2.6F and 2.6G were not started.

Related: [CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md),
[CAMPAIGN_SECURITY_MATRIX.md](CAMPAIGN_SECURITY_MATRIX.md),
[TENANT_CAPABILITIES.md](TENANT_CAPABILITIES.md),
[SECURITY_MATRIX.md](SECURITY_MATRIX.md), [TESTING.md](TESTING.md),
[ADR-001](ADR-001-tenant-rbac-boundary.md), [ADR-002](ADR-002-tenant-capability-enablement.md).

## 1. Capabilities

`campaigns` and `templates` join the closed `TenantCapabilityKey` catalog
(migration `00000000000081_campaign_template_capabilities_and_permissions`).
Both are **disabled by default**: absence of a row means disabled, the migration
creates no row, and enabling remains an explicit audited `SUPER_ADMIN` action
through `TenantCapabilityService` (`tenant.capability.enable` audit entry).

This separates four concerns that are not interchangeable:

| Concern | Mechanism | Does not grant |
| --- | --- | --- |
| Template catalogue administration | `templates` capability + `tenant.templates.*` | sending, campaigns, messaging |
| Template consultation for campaigns | internal verified template scope derived from the campaign tenant | template administration |
| Approved template use from messaging | `messaging_*` capabilities + `tenant.messaging.*` | campaign access |
| Future automation use | its own capability/permission contract | any of the above |

An approved template is **not** coupled to a campaigns subscription: message
sending keeps its own capability and permission chain.

## 2. Permissions

Catalogue rows (never grants):

- `tenant.campaigns.read`
- `tenant.campaigns.manage`
- `tenant.campaigns.execute`
- `tenant.templates.read`
- `tenant.templates.manage`

They are added to `TENANT_ASSIGNABLE_PERMISSION_SLUGS`, so a `TenantContext` can
expose them only when a `TenantRolePermission` row exists. The seed is
idempotent and the Owner role receives no grant. Platform roles (`SUPER_ADMIN`,
`OPERADOR_CHAT`, …) are not read by tenant authorization.

Guarantees:

- read never grants write;
- manage never grants execution;
- execute substitutes for no other permission and enables no send path;
- campaigns grant nothing in CRM;
- templates grant nothing in general messaging;
- `tenant.workspace.read` resolves context but grants no module access;
- a capability never replaces RBAC.

`tenant.campaigns.execute` is catalogued for 2.6F. **No route uses it in 2.6E.**

## 3. Module dependency matrix

| Operation | Actor authorization | Commercial availability | Persistence scope | Resource ownership | External effects |
| --- | --- | --- | --- | --- | --- |
| List campaigns | `campaigns.read` or `manage` | `campaigns` | campaign scope `read` | tenant partition | none |
| Campaign detail | `campaigns.read` or `manage` | `campaigns` | campaign scope `read` | campaign + recipients of tenant | none |
| Create campaign | `campaigns.manage` | `campaigns` | campaign scope `write` | line, WABA, template, attachment, audience | none (no dispatch) |
| Select Citizen | `campaigns.manage` + `tenant.crm.read` | `campaigns` + `crm` | campaign write + CRM read | citizen of tenant, consent | none |
| Import CSV | `campaigns.manage` | `campaigns` | campaign write | tenant's own list; no phone enrichment | none |
| List templates | `templates.read` or `manage` | `templates` | template scope `read` | own line/WABA/template | provider catalogue read |
| Administer templates | `templates.manage` | `templates` | template scope `write` | own line/WABA/template/credentials | provider administration |
| Upload campaign media | `campaigns.manage` | `campaigns` | campaign write + private store | own line/WABA/template | none (no Meta) |
| Download/sign media | `campaigns.read` or `manage` | `campaigns` | campaign read | attachment row + tenant namespace | none |
| Campaign results | `campaigns.read` or `manage` | `campaigns` | campaign read | own recipients | none |
| Future campaign execution | `campaigns.execute` + `tenant.messaging.send` | `campaigns` + required messaging capabilities | verified tenant scope | line/template/attachment/audience | global gate + provider call |

`verified-tenant` scopes are issued only by trusted server code from persisted
rows; they never replace the actor's permissions in a handler.

## 4. Implemented routes

### Campaigns (`/api/v1/tenant/campaigns`)

| Method | Path | Permission | Capability |
| --- | --- | --- | --- |
| GET | `/` | read or manage | campaigns |
| GET | `/:campaignId` | read or manage | campaigns |
| POST | `/` | manage | campaigns |
| POST | `/media` | manage | campaigns |
| GET | `/media/:attachmentId` | read or manage | campaigns |

### Templates (`/api/v1/tenant/templates`)

| Method | Path | Permission | Capability |
| --- | --- | --- | --- |
| GET | `/lines` | read or manage | templates |
| GET | `/:lineId` | read or manage | templates |
| GET | `/:lineId/:templateId/analytics` | read or manage | templates |
| POST | `/:lineId` | manage | templates |
| POST | `/:lineId/:templateId` | manage | templates |
| DELETE | `/:lineId?name=` | manage | templates |
| POST | `/:lineId/samples` | manage | templates |

## 5. Blocked routes

- `GET /api/v1/tenant/templates/stream` → **409** `TEMPLATE_OPERATION_BLOCKED`
  (`blockedUntil: 2.6G`). An initial authorized subscription does not prove
  authorization for the whole connection, and no verifiable revalidation
  strategy exists yet.
- No campaign execution, scheduling, pause, cancel, resume, edit or delete
  route exists. `POST /:campaignId/execute` is a plain 404: it is not invented
  and performs no write.
- Legacy `/api/v1/templates/stream` stays historical-only and refuses a tenant
  line (403).

## 6. Authorization chain

```
JWT → TenantContext (membership, tenant status, workspace.read)
    → capability (campaigns | templates)
    → RBAC (tenant.campaigns.* | tenant.templates.*)
    → controller (Zod parsing)
    → scoped service
    → scoped repository (tenant merged last)
```

`X-Tenant-ID` is a context request. The server resolves the membership and
recomputes roles/permissions from PostgreSQL. `tenantId`, `createdBy`,
`actorUserId`, `wabaId`, `phoneNumberId` or an attachment owner supplied by the
client are never authorization; the campaign create schema is `.strict()` and
rejects ownership fields.

## 7. Minimum scope per operation

- `CampaignRepositoryScope`: `read` for list/detail/mass media signing; `write`
  for create and upload.
- `TemplateRepositoryScope`: `read` for lines/list/analytics; `write` for
  create/edit/delete/sample upload.
- No handler uses a global privileged service. `CampaignService` derives its
  template scope from the campaign partition and its CRM scope from the context
  permission; it never widens the actor's authorization.
- A read scope never persists registry rows (`canWriteTemplateScope`), and a
  provider-returned template id already registered to another owner is refused
  even on read.

## 8. DTOs

Responses expose campaign summary/detail with owned recipients, template pages
and line summaries, and private attachment ids/filenames/media types. They never
include access tokens, app secrets, provider configuration, internal storage
keys, another tenant's data or unsigned private URLs. Foreign and historical
resources return an opaque 404 with the same shape as a missing one.
`Cache-Control: private, no-store` and `Vary: Authorization, X-Tenant-ID` are set
by the tenant context middleware.

## 9. Private upload and signing

- `POST /tenant/campaigns/media` validates the campaign permission, line,
  WABA and template compatibility, then MIME/signature/size.
- `PrivateTenantMediaStore` requires `GCS_PRIVATE_MEDIA_BUCKET` (no public
  fallback) and generates `tenants/{tenantId}/campaigns/{attachmentId}/{file}`.
- `CampaignAttachment.tenantId` is explicit; `createdBy` is audit only. The
  stored `url` is a `private://` marker, not a public URL.
- On persistence failure only the exact created object is compensated. A failed
  compensation is logged and never deletes a foreign object. PostgreSQL and
  object storage are not a distributed transaction; orphan risk is bounded.
- `GET /media/:attachmentId` rechecks row owner, tenant namespace and the
  claiming campaign before signing. Already-issued URLs stay valid until their
  15-minute expiry: revocation prevents **new** signatures only.

## 10. External template administration

Provider calls use the authorized line, its WABA and its credentials
(`allowDefault: false`, `bypassCache: true`). The provider is called only after
authorization and ownership checks. A remote success followed by a PostgreSQL
failure is not atomic: ownership recording is retried only through a new
authorized operation, never a blind resend. No distributed reconciliation
infrastructure was added; operations that cannot be guaranteed stay blocked.

## 11. SSE

The private stream is blocked (section 5). The historical stream remains
contained: it refuses tenant-owned lines and only reads historical events.

## 12. Persistence without execution

Creating a private campaign:

- writes the campaign, recipients and optional attachment claim in one transaction;
- does **not** dispatch Cloud Tasks, enqueue a worker job, create an outbox
  intent, call Meta, project a `Message`/`Conversation`/`Ticket`, emit private
  content to `platform:admin`, mark recipients sent or revive uncertain work.

This holds even though the historical campaign path does not pass through
`TenantOutboundMessagingService`: private scope is checked explicitly, and the
router constructs no task dispatcher. Worker, poller, reconciler, `refreshStatus`,
`CampaignMessageService.sync` and `CampaignStatusService` containment from 2.6C
is unchanged. The global gate is not the only defense.

## 13. Idempotency

Reuses migration 79's tenant-partial unique index `(tenant_id, created_by,
idempotency_key)`. The request hash covers the validated input. Same key/actor/
tenant/content replays the owned campaign; different content returns 409. A
concurrent creation has one winner; the loser replays only a row in the same
scope or receives a controlled conflict. Replay never duplicates recipients,
requeues work, reactivates a campaign or widens authorization.

## 14. Migrations

`00000000000081_campaign_template_capabilities_and_permissions`:

- adds `campaigns` and `templates` to `tenant_capability_key` (no row created);
- inserts the five permission catalogue rows idempotently, guarding against
  incompatible existing rows;
- redefines the WABA ownership trigger function to reject a claim when a
  pre-existing line of another tenant (or a historical line) shares the WABA and
  no ownership row exists yet.

No applied migration was edited, no backfill ran and no owner was invented.
Fresh deploy and the real upgrade from a pre-78 database through 81 are covered
by the PostgreSQL suites.

## 15. Tests

- `tenant-campaigns-http.postgres.test.ts`: 25 HTTP cases (chain, isolation,
  creation without execution, idempotency/concurrency, private media and
  compensation).
- `tenant-templates-http.postgres.test.ts`: 16 HTTP cases (chain, isolation,
  remote templates, administration, sample upload, blocked stream).
- `template-media-ownership.postgres.test.ts`: 16 cases including pre-existing
  WABA protection, inconsistent historical references, concurrent claims,
  read-scope no-write, owner conflict, concurrent synchronization.
- `campaign-tenant-upgrade.postgres.test.ts`: real upgrade assertions for
  enum values, permission rows and zero automatic grants.
- Unit: capability catalog and campaign scope (`execute` never substitutes).

## 16. Risks

- Signed URLs remain valid until expiry (15 minutes).
- Orphan objects after a crash between storage write and compensation.
- Provider administration is not transactional with PostgreSQL.
- Existing public/historical files are unchanged.
- Existing WABA rows without ownership are protected by line checks, not backfill.
- SSE private remains unavailable until 2.6G.

## 17. Dependencies for 2.6F

- Wire `tenant.campaigns.execute` + `tenant.messaging.send` + the global gate
  into the execution contract, still refusing without capability, membership,
  tenant status, permission and ownership.
- Materialize private media against Meta (no public fallback).
- Represent send intents with a durable fence and reuse Outbox guarantees.
- Final pre-send re-evaluation and uncertain-outcome quarantine.

## 18. Dependencies for 2.6G

- Tenant-aware status stream with revalidation/revocation strategy.
- Delivery status and analytics scoped to the owning tenant.
- Realtime campaign room only with its own authorization, never a reused room.


## Phase 2.6F update

Section 5 is superseded: `POST /:campaignId/execute` exists in 2.6F. It persists authorization/intents and returns 202; it never sends inside the HTTP request.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).
