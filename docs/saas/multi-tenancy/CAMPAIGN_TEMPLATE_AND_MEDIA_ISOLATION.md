# Campaign template and media isolation (Phase 2.6D)

Status: **technical implementation and verification.** No tenant was enabled,
no campaign capability or permission was seeded, no WhatsApp message was sent,
no Meta production account was queried, no bucket or ACL was changed, and
`TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`. Phase 2.6E and 2.6F were not
started.

Related: [CAMPAIGN_DATA_OWNERSHIP.md](CAMPAIGN_DATA_OWNERSHIP.md),
[CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md),
[MEDIA_ISOLATION.md](MEDIA_ISOLATION.md),
[STORAGE_ISOLATION.md](STORAGE_ISOLATION.md),
[TESTING.md](TESTING.md).

## 1. Effective model

| Resource | Owner | How it is proven |
| --- | --- | --- |
| `communication_lines` | `communication_line_tenant_id` | line row + WABA ownership |
| `waba_ownerships` | `tenant_id` (NULL = historical) | primary key `waba_id`, claimed by upsert |
| `managed_templates` | `tenant_id` | registry row + WABA ownership |
| `template_status_events` | `tenant_id` | derived at ingest from registry/WABA |
| `attachments` | `tenant_id` | explicit column; uploader is audit only |
| `campaign_attachments` | `tenant_id` | explicit column, immutable once set |

`NULL` is the historical/ambiguous partition. It is never a wildcard and never
a fallback for a tenant. A provider template id, WABA id, UUID, phone, name or
uploader never authorizes by itself.

## 2. Template scope

`TemplateRepositoryScope` (`backend/src/repositories/template-scope.ts`) is a
branded, frozen, runtime-validated object:

- `tenant`: from a resolved `TenantContext` plus `read`/`write`. The permission
  slugs `tenant.templates.read` / `tenant.templates.manage` are reserved for
  2.6E and are **not seeded**.
- `verified-tenant`: only trusted server code that already resolved the tenant
  from a persisted row (conversation, campaign, worker).
- `platform-historical`: explicit legacy contract; sees only `tenant_id IS NULL`.
- `infrastructure`: routing lookups only; cannot read or write templates.

There is no default scope. `assertTemplateRepositoryScope` rejects plain
objects, spread copies and forged scopes. Read never implies write.

`TemplateRepository` (`backend/src/repositories/template.repository.ts`) merges
the scope tenant last, so a caller filter cannot widen it. A foreign template id
is indistinguishable from a missing one.

## 3. Managed templates

`TemplateManagementService` now requires a scope. All operations use it:
list, create, edit, remove, analytics, sample upload and ownership assertion.

- `config(lineId)` resolves the line with `allowDefault: false` and
  `bypassCache: true`. A tenant scope rejects a foreign line with 404; the
  historical scope rejects a tenant line with 403.
- `list` joins registry metadata only inside the scope.
- `create`/`edit` record ownership through the repository.
- `assertOwnership` rejects a local registry row from another tenant/WABA. It
  never trusts a client-provided template name, id or WABA.

### Templates without a local registry row

Meta templates can be used before a `managed_templates` row exists. Ownership is
still proven from the authorized line/WABA: the provider list is fetched with
that line's credentials and the WABA is proven to belong to the scope. A private
write scope persists the registry row after the match. A read scope may verify
but does not persist. If no evidence exists, the operation is blocked.

## 4. WABA ownership

`WabaOwnership` (`waba_ownerships`, migration 80) has one row per WABA:

- `tenant_id` set: the WABA is privately owned by that tenant.
- `tenant_id NULL`: the WABA was observed only on historical lines; ambiguous,
  never authorization.

`communication_lines` claims the row with an upsert
(`ON CONFLICT DO UPDATE ... RETURNING tenant_id`). This is the concurrency
guarantee: a plain trigger `SELECT` could miss a concurrent uncommitted line,
but the conflict resolution waits for the winner and returns its committed
owner.

Policy enforced in PostgreSQL:

- several lines of the same tenant may share a WABA;
- another tenant cannot claim it;
- a historical line cannot make a private WABA ambiguous;
- a WABA seen on historical lines cannot be claimed privately;
- changing a line's WABA or deactivating/deleting a line does not lose the
  original ownership row;
- a later WABA mutation does not invalidate existing managed templates.

No shared-WABA design between tenants was added.

## 5. Communication lines and credentials

The resolver remains the single credential path. Sensitive operations use
`allowDefault: false`, `bypassCache: true` and verify the persisted line tenant.
Metadata validation does not load tokens unnecessarily; operations that need a
provider call resolve credentials.

Cache invalidation is exercised for credential rotation and line deactivation.
A cached token is never used after rotation when the operation is sensitive.
Tokens are not returned in DTOs, logs, errors or events.

## 6. Template compatibility

Before a campaign/template message: tenant, line, WABA, external identity, name,
language, status, components, variables and media requirements are checked.
A consultable template is not automatically eligible for sending. Final
re-evaluation immediately before execution remains 2.6F.

## 7. Media

### CampaignAttachment

Explicit, immutable `tenant_id`; `created_by` is audit; line/WABA/template must
agree; a campaign claim is transactional. Cross-tenant reuse is rejected by
PostgreSQL. Campaign media upload for tenants stays blocked: it still uses the
public bucket and private campaign delivery is 2.6F. Legacy uploads remain
historical (`tenant_id NULL`).

### Attachment without Message

`MessageService.sendTemplate` and `uploadTemplateMedia` were the confirmed
holes. Now:

- attachment lookup requires `tenant_id = conversation tenant` (plus line for
  tenant rows); `uploadedBy` is an additional audit filter, never the owner;
- a historical attachment (`tenant_id NULL`) is never usable from a private
  context and vice versa;
- the provider media reference is `providerMediaId`, not an arbitrary storage
  key;
- a private storage key must match `tenants/{tenantId}/templates/...`;
- the claim (`messageId` binding) repeats tenant and line conditions, so a
  concurrent reuse has one winner;
- a dual-tenant user cannot reuse another company's file.

### Private storage

`PrivateTenantMediaStore`:

- requires an explicit private bucket (`GCS_PRIVATE_MEDIA_BUCKET`); there is no
  fallback to the public bucket and it fails closed before provider/storage
  calls;
- server-generated keys `tenants/{tenantId}/{templates|campaigns}/{attachmentId}/{filename}`;
- rejects traversal, empty segments and foreign namespaces;
- reuses `GcsMediaStorage` validation, hashing and 15-minute V4 signing;
- compensates only an object created by the same operation.

PostgreSQL and object storage are not a distributed transaction: the flow is
"upload -> persist metadata -> compensate on failure". Orphan files are bounded
by that compensation and by the recorded storage key.

### Signed URLs

Signed only after actor, scope, row ownership, state, namespace and functional
compatibility are checked. Storage keys are internal; a public URL is never
returned for a private object. An already-issued URL remains valid until it
expires; the 15-minute TTL bounds that residual risk.

### Provider access

The existing provider contract uses a Meta media id for template headers
(`uploadMedia` then `header.media`), not a public URL. 2.6D does not add real
delivery for private campaigns; provider access materialization stays 2.6F.
Tests use a fake provider.

## 8. Historical public files

No real object was migrated. Existing public objects are **not** private because
columns were added. A read-only inventory query is available at
`backend/scripts/diagnostics/media-ownership-inventory.sql` (it was not run
against production data). A future authorized migration must: inventory (bucket,
namespace, type, local reference, potential owner, public URL, consumers,
orphans, conflicts), determine ownership, copy to private storage, verify hash,
update references, verify access, revoke public access and clean old objects.
Backfill and migration remain blocked.

## 9. CampaignService

The private `create` path no longer depends on a legacy-only template config.
It uses the campaign partition's template scope, the tenant line, WABA
ownership, compatible template, isolated audience, owned attachment (if any),
private storage (when media is required) and contextual idempotency.

Private campaigns are persisted without dispatch: no worker task, no provider
call, no message projection. No new campaign status was introduced.

## 10. Idempotency

Replay returns an existing campaign only inside the same scope and only with the
same request hash. A claimed attachment, changed template status, deactivated
line, changed audience or lost authorization does not turn replay into a new
authorization or execution. The attachment claim has one winner under
concurrency; a transactional failure leaves no partial references.

## 11. Template status events

Owner is derived from persisted resources: local template owner first, then the
WABA ownership row, then an unambiguous line set. The payload tenant is never
trusted. Ambiguous events stay `tenant_id NULL` and are not delivered. The SSE
stream remains historical-only (`tenant_id IS NULL`) until a tenant-aware stream
has definitive permissions and capabilities (2.6G).

## 12. Consumers

| Consumer | State |
| --- | --- |
| Campaign creation/list/detail | tenant-aware via campaign scope |
| Campaign media upload | historical only; private blocked |
| Campaign worker / message sync | private campaign blocked (2.6C) |
| Template legacy routes/SSE | historical contained |
| Template management in messaging | scoped |
| Message template send/upload | scoped + attachment ownership |
| Media worker | unchanged tenant-namespaced message media |
| AI / automations / workflows | out of scope; no new access |
| Notifications / handover / exports | unchanged |

No AI or automation consumer was enabled.

## 13. Migrations

`00000000000080_waba_ownership_and_private_media` is additive:

- `waba_ownerships` table + tenant index + FK;
- line WABA ownership trigger (upsert-based, concurrency safe);
- redefinition of the managed-template ownership function to consult it;
- attachment lookup indexes `(tenant_id, message_id)` and
  `communication_line_id`.

No applied migration was edited, no real backfill ran, no owner was invented.
Fresh and upgrade runs are covered by the PostgreSQL suites.

## 14. Tests

- `src/__tests__/unit/template-scope.test.ts` (9)
- `src/__tests__/unit/private-tenant-media.store.test.ts` (5)
- `src/__tests__/unit/message.template-media-ownership.test.ts` (4)
- `src/__tests__/postgres/template-media-ownership.postgres.test.ts` (9)

The PostgreSQL suite demonstrates WABA sharing inside a tenant, cross-tenant
rejection, historical ambiguity, post-mutation ownership, concurrent claims,
template isolation, foreign-line rejection, rotation/deactivation, attachment
ownership by tenant and fail-closed private storage.

Infrastructure timeout: `jest.postgres.config.js` now sets a 60 s
`testTimeout` for this runner. Jest has no hook-specific timeout; a cold
disposable database (`CREATE DATABASE` + 80 migrations) exceeded the 5 s
default inside `beforeAll`. It does not mask a functional hang: assertions
still fail individually.

## 15. Risks and dependencies

Residual risks:

- a signed URL remains valid until expiry (bounded to 15 minutes);
- orphan objects after a crash between storage write and compensation;
- existing public objects are unchanged and still public;
- existing historical WABA rows are not backfilled into `waba_ownerships`;
  the trigger's line checks remain the defense for them;
- provider upload is not transactional with PostgreSQL.

Dependencies for 2.6E: definitive campaign/template permissions and capability
catalogue, tenant-aware routes and stream subscriptions.

Dependencies for 2.6F: final pre-send re-evaluation, provider media
materialization, private campaign dispatch and worker enablement behind the
existing gate.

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
- 2.6E adds the tenant template/campaign HTTP routers, private campaign media upload/signing and the blocked private SSE stream.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Private campaign media can be materialized at send time: the attachment must match tenant, campaign, line and template, the private key must stay in the tenant namespace, and the provider media id is persisted with its owning line. No public fallback.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).
