# Campaign data ownership (Phase 2.6B)

Status: **technical implementation of data ownership and containment.** No
tenant was enabled, no campaign capability or permission exists, no real
WhatsApp send was performed, no Meta production account was used and
`TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`. Phase 2.6C (scoped repositories, services and audiences) is technically implemented; see [CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md).

Audit and plan: [CAMPAIGN_DOMAIN_AUDIT.md](CAMPAIGN_DOMAIN_AUDIT.md),
[CAMPAIGN_ISOLATION_PLAN.md](CAMPAIGN_ISOLATION_PLAN.md),
[CAMPAIGN_SECURITY_MATRIX.md](CAMPAIGN_SECURITY_MATRIX.md).

## 1. Effective model

Migration `00000000000078_campaign_tenant_ownership` is additive and performs
**no backfill**. Existing rows keep `tenant_id = NULL` and remain historical.

| Table | Owner | Kind |
| --- | --- | --- |
| `campaigns` | `tenant_id` (nullable, immutable once set) | direct |
| `campaign_attachments` | `tenant_id` (nullable, immutable once set) | direct |
| `managed_templates` | `tenant_id` (nullable, immutable once set) | direct |
| `template_status_events` | `tenant_id` (nullable, immutable once set) | direct, derived at ingest |
| `campaign_recipients` | none | derived from `campaigns` |
| `message_statuses` (campaign projection) | none | derived from the projected `messages` row |

`NULL` means historical or ambiguous. It is not a wildcard and it is never a
fallback for a tenant. `createdBy`, `uploadedBy`, phone, name, email, template
name and provider identifiers never determine ownership: a `User` is a global
identity and can belong to several companies.

## 2. Direct and derived ownership

- **Campaign** owns its tenant explicitly. It must agree with its
  `CommunicationLine` and with the `phone_number_id` snapshot of that line.
- **CampaignRecipient** has no tenant column on purpose. Its scope is its
  campaign. The database checks the Citizen scope and the provider-message
  projection against the campaign owner.
- **CampaignAttachment** exists before a campaign, so it owns its tenant at
  upload. Claiming it by a campaign requires the same tenant, line and template.
- **ManagedTemplate** owns the tenant of the provider template registry entry.
  The provider `template_id` stays a globally unique external identity.
- **TemplateStatusEvent** derives its owner at ingest from the local template
  registry or from an unambiguous WABA line owner. The webhook body is never the
  owner source.

## 3. PostgreSQL relations and guarantees

Migration 78 adds:

- `campaigns.tenant_id` → `tenants(id)` `ON DELETE RESTRICT`;
  unique `(tenant_id, id)`; tenant-leading indexes; partial tenant idempotency
  index.
- `campaigns (tenant_id, line_id)` →
  `communication_lines (communication_line_tenant_id, id)` (composite FK,
  `NOT VALID`).
- `campaign_attachments.tenant_id` → `tenants(id)` `RESTRICT`;
  `created_by` → `users(id)` `RESTRICT` (`NOT VALID`);
  `line_id` → `communication_lines(id)` `RESTRICT` (`NOT VALID`);
  composite `(tenant_id, line_id)` → lines and `(tenant_id, campaign_id)` →
  `campaigns` (`NOT VALID`).
- `managed_templates.tenant_id` and `template_status_events.tenant_id` →
  `tenants(id)` `RESTRICT`.

Constraints are `NOT VALID` only to preserve historical rows; PostgreSQL still
checks every new or updated row. `MATCH SIMPLE` skips a composite FK when the
tenant column is `NULL`, so triggers close that gap.

Triggers:

| Trigger | Guarantee |
| --- | --- |
| `campaigns_tenant_owner_immutable` | owner cannot be cleared or reassigned; owned line/provider snapshot cannot change |
| `campaigns_owner_consistent` | campaign/line tenant agreement, no historical↔private cross reference, phone snapshot equals line identity |
| `campaign_recipients_owner_consistent` | recipient Citizen is in the campaign scope (including historical) |
| `campaign_recipients_message_owner_consistent` | a provider wamid already projected for another tenant is rejected |
| `campaign_attachments_tenant_owner_immutable` | owner/line/template/claiming campaign are immutable once set |
| `campaign_attachments_owner_consistent` | attachment agrees with line, campaign and local template registry |
| `managed_templates_tenant_owner_immutable` | registry owner cannot be reassigned |
| `managed_templates_owner_consistent` | owned WABA is backed by a line of that tenant and not shared with another tenant/historical line |
| `template_status_events_tenant_owner_immutable` | event owner cannot be reassigned |
| `template_status_events_owner_consistent` | event agrees with the local registry and has local proof of its WABA |
| `communication_lines_campaign_identity` | a line used by campaigns cannot change its tenant or provider phone number id |

`Tenant` deletion is restricted while a campaign, attachment, template or status
event references it, so a private row cannot silently become historical. Line
and campaign deletion are also restricted by the existing FKs.

## 4. WABA policy

A WABA is a Meta external identity; a `CommunicationLine` is the local proof of
which company operates it. There is no separate WABA model.

Policy in 2.6B:

- An owned `ManagedTemplate` requires at least one line of the same tenant for
  its WABA and is rejected if any line of that WABA belongs to another tenant or
  is historical.
- Two lines of the same tenant may legitimately share a WABA (all lines agree).
- A WABA shared by different tenants cannot be represented as private template
  ownership. Template status events with no unambiguous owner stay `NULL` and
  are contained from the legacy stream.
- The legacy template stream denies a WABA that has any tenant-owned line.

This is a conservative policy, not a shared-WABA product design. If the provider
account model ever needs one WABA for several tenants, it requires an explicit
ownership-sharing model in 2.6D. No ownership was invented.

## 5. External identities

- `phone_number_id`, `waba_id`, `template_id` and `wamid` are global Meta
  identities. The local row referencing them is still tenant-owned.
- `campaign_recipients.message_id` stores a **wamid** (`VarChar(512)`), not an
  internal `Message` UUID. No FK to `messages(id)` was created. Agreement is
  checked through `messages.external_message_id` when a projection exists.
- `phone_number_id` alone does not identify an authorized tenant. Campaign
  ownership and line ownership are checked separately.

## 6. Idempotency

Current contract: unique `(created_by, idempotency_key)` plus `request_hash`.

Migration 78 adds a partial unique index
`uq_campaigns_tenant_creator_idempotency` on
`(tenant_id, created_by, idempotency_key) WHERE tenant_id IS NOT NULL`.

The old global index was **kept during 2.6B expand**. Phase 2.6C inventoried its
consumers, adapted the service lookups to the verified scope and replaced it in
migration 79 with two partial indexes: the tenant index above and
`uq_campaigns_creator_idempotency_historical` on `(created_by, idempotency_key)
WHERE tenant_id IS NULL`. A dual-tenant user can now reuse a key per tenant and
historical uniqueness is preserved. See
[CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md).

An idempotency key is never authorization. The legacy service returns a stored
campaign only if it is historical (`tenant_id IS NULL`).

## 7. Legacy route containment

`/api/v1/campaigns` and `/api/v1/templates` remain platform-historical routes
with global JWT permissions. They are contained, not tenant-enabled:

- Campaign list/count/detail filter `tenant_id IS NULL`.
- Campaign create/detail never resolve a tenant-owned line, attachment or
  Citizen. A tenant-owned line is refused before Meta credentials are used.
- Idempotency replay of a tenant-owned campaign returns 404.
- Template line listing returns only historical lines.
- Every template operation resolving a tenant-owned line is refused.
- Managed-template metadata is read only with `tenant_id IS NULL`.
- Template status replay reads only historical events and denies a WABA shared
  with a tenant-owned line.
- A UUID or provider identifier is never accepted as authorization.

The commercial API is deliberately **not** adapted in this checkpoint.

## 8. Worker containment

The campaign worker uses a direct Meta path and does **not** pass through
`TenantOutboundMessagingService`. `TENANT_OUTBOUND_MESSAGING_ENABLED` therefore
does not protect campaigns by itself.

In 2.6B:

- `CampaignWorkerService.processBatch` returns `noop` for a campaign with
  `tenant_id` set, before claiming recipients, changing status, resolving line
  credentials or calling the provider.
- The poller and the background reconciler select only historical campaigns.
- `CampaignWorkerService.refreshStatus` only updates historical campaigns.
- `CampaignMessageService.sync` returns without projecting a tenant-owned
  campaign into the historical conversation/ticket/message scopes.
- `CampaignStatusService.ingest` only matches recipients of historical
  campaigns.

The durable rows stay recoverable. They are not marked sent and an uncertain
external outcome is never resent. The tenant-aware execution and Outbox
adaptation belongs to 2.6F.

## 9. Multimedia containment

`CampaignMediaService` still uploads to the public bucket with no tenant
namespace. In 2.6B it refuses a tenant-owned line before touching storage, and
legacy uploads persist `tenant_id = NULL`. Existing public objects are **not**
declared private by adding a column. Attachment reuse requires a historical
attachment, a historical campaign and the same historical line/template.
Private media, namespaced keys, signed downloads and lifecycle belong to 2.6D.

## 10. Delivery states

`CampaignStatusService` can only update a recipient whose campaign is
historical. A wamid or phone match alone is not enough. Provider acceptance
(`accepted`) remains distinct from delivery (`delivered`/`read`). Full
line-resolution and tenant-aware reconciliation belongs to 2.6G.

## 11. Historical diagnostic

`backend/scripts/diagnostics/campaign-ownership-audit.sql` is read-only
(`BEGIN TRANSACTION READ ONLY`). It reports per campaign: campaign tenant, line
tenant, line WABA, phone snapshot, WABA owners, associated Citizen tenants,
projected message tenants, attachment owners, managed-template owner, creator
active memberships, conflicts and missing references.

Classification values: `private-owner-assigned`,
`potential-unambiguous-line-evidence`, `crossed-reference-historical-to-private-line`,
`inconsistent-phone-snapshot`, `ambiguous-recipient-owners`,
`ambiguous-waba-owners`, `historical-legitimate-line-evidence`,
`ambiguous-or-insufficient-evidence`, `insufficient-evidence-missing-line`.

A line/phone match is strong evidence, not authorization. No backfill was run.

## 12. Migrations, fresh and upgrade

- Next migration: `00000000000078_campaign_tenant_ownership`.
- Fresh: the dedicated suite migrates a disposable database from zero.
- Upgrade: a disposable database is migrated to 77, filled with raw legacy
  fixtures, then migrated to 78. All fixtures are preserved, every new owner
  column stays `NULL`, the constraints/triggers exist and a new cross-tenant
  campaign is still rejected.
- No applied migration was edited. No shared development database was migrated.

## 13. Tests

- `backend/src/__tests__/postgres/campaign-tenant-integrity.postgres.test.ts`
  (27 tests): two tenants, dual user, independent lines/WABAs/contacts/messages,
  private and historical campaigns, templates, attachments, CSV recipients and
  status events. Every integrity rejection is produced by PostgreSQL; the
  containment block uses the real database and a fake provider/storage boundary.
- `backend/src/__tests__/postgres/campaign-tenant-upgrade.postgres.test.ts`
  (3 tests): upgrade preservation, installed catalog, no capability enabled.
- Existing campaign unit and PostgreSQL suites continue to pass; the template
  unit suites were updated only to include the new containment predicates.

## 14. Blocks

Campaigns stay disabled for tenants. There is no campaign/template capability,
no tenant permission, no tenant-aware campaign route, no scoped campaign
repository and no tenant-aware worker. `TENANT_OUTBOUND_MESSAGING_ENABLED`
remains `false`. No tenant was enabled.

## 15. Dependencies

**2.6C (implemented):** `CampaignRepositoryScope`, scoped Campaign/Recipient
repositories, tenant-backed Citizen audiences through the CRM scope, scoped
idempotency lookup, migration 79 replacing the global index, two-tenant
PostgreSQL suite. Tenant-aware HTTP remains 2.6E.

**2.6D:** private tenant media namespace and signed URLs, tenant-prefixed storage
keys, line/WABA-aware template registry, template stream owner resolution,
unbound Attachment reuse fix, resolver tenant exposure in every security path.

**Later:** 2.6E permissions/capabilities, 2.6F Outbox/execution fence and
scheduling, 2.6G webhook/status/analytics/realtime, 2.6H verification and
independent review.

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
- HTTP scopes are built from the resolved TenantContext; body ownership fields are rejected.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Migration 82 adds `campaign_executions` (tenant/campaign/actor/line/template, immutable owner), recipient execution links, tenant-scoped `campaign_exclusions`, campaign-origin outbox links and provider media metadata. No backfill ran.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).
