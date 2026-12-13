# Campaign scoped repositories, services and audiences (Phase 2.6C)

Status: **technically implemented and verified** for the repository/service boundary.
`TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`; campaigns remain a commercial
WhatsApp product and no tenant is enabled. Tenant HTTP is Phase 2.6E, private media
and line/WABA-aware templates are Phase 2.6D, execution is Phase 2.6F and
webhook/realtime projection is Phase 2.6G.

## 1. Scope contract

`backend/src/repositories/campaign-scope.ts`

| Scope | Issued from | Can read/write campaigns |
| --- | --- | --- |
| `tenant` | A resolved `TenantContext` with the reserved campaign permission | Yes, only that tenant |
| `verified-tenant` | Trusted server code after loading an owned row / queued job | Yes, only that tenant |
| `platform-historical` | Explicit legacy/platform consumer | Yes, only `tenant_id IS NULL` |
| `infrastructure` | Routing or identity lookup before a tenant is known | **No** |

Properties:

- Mandatory: there is no default and no optional `tenantId`.
- Branded with a module-private `Symbol` and frozen; a plain object or JSON
  payload cannot impersonate a scope (`assertCampaignRepositoryScope`).
- Runtime-validated on every repository operation, not only by TypeScript.
- `read` and `write` are distinct; a manage grant implies read, never the reverse.
- The scope tenant is merged **last** in every filter (`withCampaignScope`), so
  a caller-provided `tenantId` can never widen or override ownership.
- Historical is an explicit partition (`tenant_id IS NULL`), never a fallback for
  a missing tenant.
- `infrastructure` cannot access campaign records at all.

### Reserved 2.6E permissions

`tenant.campaigns.read` and `tenant.campaigns.manage` are declared in
`campaign-scope.ts` but deliberately **not seeded** and not part of
`TENANT_ASSIGNABLE_PERMISSION_SLUGS`. A real membership cannot hold them yet, so
`tenantCampaignScope` cannot be issued from an HTTP context in 2.6C. Phase 2.6E
must add the capability, the permission catalogue rows, the tenant router and the
OpenAPI contract. Until then, private scopes exist only for internal authorized
code and tests.

## 2. Repositories

`backend/src/repositories/campaign.repository.ts`

`CampaignRepository` (scope required):

| Operation | Ownership rule |
| --- | --- |
| `findById`, `findSummaryById` | `tenantId` from scope |
| `findByIdempotencyKey(createdBy, key)` | scope + actor + key; a key from another scope is invisible |
| `list(page, pageSize)` / `count()` | scope only; ordering and pagination inside the partition |
| `findClaimableAttachment` | scope + unclaimed + creator audit + line + template |
| `createWithAudience` | one transaction; owner set by the scope, never by the payload |
| `updateStatus` | scoped `updateMany`, never a global update |

`CampaignRecipientRepository` (scope required) constrains every query through
the parent relation (`campaign: { is: { tenantId } }`): `listByCampaign`,
`countByCampaign`, `groupByStatus`, `groupByDispatchState`, `findById`.

There are no global campaign methods reachable from private services.

## 3. CampaignService

`backend/src/services/campaigns/campaign.service.ts`

The constructor requires an explicit `CampaignRepositoryScope`. The pipeline is:

1. **Authorization/scope** — `requireCampaignWrite`/`requireCampaignRead`.
2. **Resource resolution** — line resolved in the scope; a foreign or historical
   line from a private context is reported as `404` (no existence leak).
3. **Audience validation** — scoped Citizen selection or deterministic CSV.
4. **requestHash** — `sha256(JSON.stringify(input))` over the full intent.
5. **Idempotency** — contextualized lookup, replay only on identical hash.
6. **Transactional persistence** — campaign + attachment claim + recipients.
7. **Post effects** — dispatch only for the historical scope.

The campaign owner is the scope tenant (or the historical partition). It is never
derived from `createdBy`, `lineId`, `citizenIds`, phone number, template name or
WABA, and an internally consistent set of resources never implies actor
authorization.

## 4. Lists and detail

`list` and `detail` go through the repositories. Pagination, ordering, filters,
recipient pages, status counts, dispatch counts (including `uncertain`) and
delivered/sent totals are all inside the scope. A dual user sees only the context
selected for that call. Historical rows are never mixed with private rows. A
foreign UUID returns `404` before any recipient is read.

## 5. Citizen audiences

Citizen selection reuses `CitizenRepository` with a `CrmRepositoryScope`:

- `tenant` campaign scope → `tenantCrmScope(context, tenant.crm.read)`.
- `verified-tenant` → `verifiedTenantCrmScope(tenantId, 'campaign.audience')`.
- `platform-historical` → historical CRM partition.

Every requested `citizenId` must be returned by the scoped query with
`consentGiven = true` and a non-null phone, otherwise the whole request is
rejected with `400`. Foreign and historical citizens are never copied into a
private campaign. The same phone in two tenants resolves to the scoped contact
only. Error messages never include another tenant's contact data.

The future commercial selector must require the CRM permissions and capability;
2.6C keeps the private campaign API blocked.

## 6. CSV audiences

The existing parser, normalization, column limit (100), recipient limit
(`MAX_RECIPIENTS = 2000`), duplicate rejection, template variable resolution and
`consentConfirmed` attestation are preserved. A CSV recipient inherits ownership
from its Campaign only: `citizenId` stays `null`, no phone-based lookup enriches
it and a phone match never links a Citizen of another tenant. Validation is
deterministic and errors do not reveal foreign contacts.

A CSV attestation is **not** verified individual consent; tenant-aware CSV
execution stays blocked until the eligibility/consent policy of 2.6F.

## 7. Consent model

Only the existing mechanisms are reused: `Citizen.consentGiven`, `Citizen.consentAt`,
`consentConfirmed` and `consentConfirmedAt`.

| Concept | 2.6C meaning |
| --- | --- |
| Stored consent | `Citizen.consentGiven/consentAt`; required for Citizen audiences |
| Actor attestation | `consentConfirmed` on the request; stored timestamp only |
| Initial eligibility | Consent + phone at creation time |
| Re-evaluation at execution | **Not implemented** (2.6F) |
| Opt-out | **Not implemented** (2.6F) |
| Exclusions / blocklists | **Not implemented** (2.6F) |

These guarantees are not legal or provider-policy compliance. Missing
exclusions, opt-out and re-evaluation remain a commercial blocker for 2.6F.

## 8. CommunicationLine and templates

The line is resolved with `allowDefault: false` and `bypassCache: true`. A private
context requires `line.tenantId === scope tenant`; historical keeps the legacy
platform-only check. Inactive lines fail in the resolver. The campaign
`phoneNumberId` snapshot comes from the resolved line and PostgreSQL also checks
it (migration 78). WABA agreement is checked against the local managed-template
registry when a row exists. No Meta call validates a private campaign in 2.6C: a
private line reaches `TemplateManagementService.config`, which refuses
tenant-owned lines before any Graph request. That variant stays blocked until
2.6D. A template name match is never authorization.

## 9. Attachments

Attachment lookup is scoped by tenant, creator audit, line, template and
`campaignId IS NULL`. The claim is `updateMany` inside the campaign transaction and
must return exactly one row, otherwise the whole campaign rolls back. Migration 78
triggers keep attachment/line/campaign/template/WABA agreement and immutable
ownership. A dual user cannot reuse A's attachment in B. Public files are not
enabled for private campaigns; private media is 2.6D.

## 10. Idempotency

Before 2.6C: `(created_by, idempotency_key)` globally unique.
After migration 79:

- tenant rows: `uq_campaigns_tenant_creator_idempotency`
  `(tenant_id, created_by, idempotency_key) WHERE tenant_id IS NOT NULL`
- historical rows: `uq_campaigns_creator_idempotency_historical`
  `(created_by, idempotency_key) WHERE tenant_id IS NULL`
- no global fallback index.

Consumers were inventoried and adapted first: `findUnique` on
`createdBy_idempotencyKey`, Prisma compound input, P2002 handling, replays,
requestHash, transactions and tests. Prisma cannot express partial indexes, so
the schema no longer declares the global `@@unique`; the effective contract is
documented here and enforced by PostgreSQL. There is no unjustified drift: the
only removed constraint is the incompatible global unique index.

## 11. requestHash and replay

| Case | Result |
| --- | --- |
| Same scope, actor, key and content | Authorized replay |
| Same scope, actor and key, different content | `409` conflict |
| Two tenants, same actor and key | Two independent campaigns |
| Historical vs private | Independent replays |
| Foreign UUID or other tenant's key | Denied / invisible |

`requestHash` covers the complete validated intent. The idempotency key is never
authorization. Concurrent P2002 is resolved with at most three contextualized
lookups; if no replayable row exists in the scope, a controlled `409` is returned
instead of a raw error or another scope's campaign.

## 12. Transactions and concurrency

`createWithAudience` runs in one `$transaction` (30 s timeout): campaign insert,
conditional attachment claim, chunked recipient `createMany`. Any failure rolls
back the whole audience; no orphan recipient and no partial attachment
consumption remains. Verified with real PostgreSQL:

- two concurrent creations with the same key → one campaign, both callers replay;
- dual user with the same key in two tenants → two campaigns;
- concurrent claim of one attachment → exactly one winner and one `409`;
- a recipient that violates the ownership trigger → no campaign and no recipient.

## 13. Persistence without execution

A private campaign creation performs **no** execution effect:

- no enqueue/dispatch of a worker task (`dispatchCampaign` is only called for the
  historical scope);
- no credential resolution for sending;
- no Meta call;
- no historical `Message`, `Conversation` or `Ticket`;
- no private event in `platform:admin`;
- recipients stay `pending`/`queued`.

The existing state machine is unchanged (no new draft/pause/cancel states). The
worker, poller, reconciler, status refresh, status webhook and
`CampaignMessageService.sync` keep their 2.6B containment (`tenant_id IS NULL`
or early return for tenant-owned campaigns). `TENANT_OUTBOUND_MESSAGING_ENABLED=false`
is not treated as the only protection.

## 14. Message correlation and WABA

`CampaignRecipient.messageId` is a provider **wamid** (VarChar), not an internal
UUID. Migration 78's trigger checks agreement with `messages.external_message_id`
in both orders; no FK to `messages.id` is created. Historical projection remains
the only projection path; private projection is still blocked in 2.6G.

Migration 78 also blocks changing a line's provider identity or tenant while
campaign resources reference it. Template WABA agreement is enforced for managed
templates and attachments. A full shared-WABA model, and any remaining line
mutation path, is a 2.6D dependency.

## 15. Consumers

| File | Function | Operation | Previous scope | New scope | Status |
| --- | --- | --- | --- | --- | --- |
| `routes/campaigns.routes.ts` | list/detail | read | implicit historical | `platform-historical` read | Adapted |
| `routes/campaigns.routes.ts` | create | write | implicit historical | `platform-historical` write | Adapted |
| `campaign.service.ts` | create/list/detail | read/write | none | explicit scope | Adapted |
| `campaign-worker.service.ts` | processBatch/start | send | `tenant_id IS NULL` | unchanged containment | Blocked for tenants |
| `campaign-status.service.ts` | ingest | webhook | `tenant_id IS NULL` | unchanged containment | Blocked for tenants |
| `campaign-message.service.ts` | sync | projection | historical | early return for tenant rows | Blocked for tenants |
| `campaign-media.service.ts` | upload | storage | rejects tenant line | unchanged | Blocked until 2.6D |

No historical scope is built to hide an integration error. Non-isolated consumers
stay blocked.

## 16. Testing

- Unit: `backend/src/__tests__/unit/campaign-scope.test.ts` (9 scope-contract
  tests), plus the adapted campaign and campaign-media suites.
- PostgreSQL: `backend/src/__tests__/postgres/campaign-scoped-repository.postgres.test.ts`
  (25 two-tenant tests) and the 2.6B integrity/containment suite (27 tests) with
  the 2.6C idempotency contract.
- Full run: 191 unit suites (190 passed, 1 skipped), 1907 tests (1905 passed,
  2 skipped); 34 PostgreSQL suites, 445 tests (444 passed, 1 skipped).
- Lint: 0 errors, 3 pre-existing warnings (`department.repository.ts`).
- `prisma validate`, `prisma generate`, backend typecheck, test typecheck and
  build pass.

## 17. Open risks and dependencies

- **2.6D:** tenant-aware line/template resolution, private media storage,
  unbound attachment reuse, full WABA ownership model.
- **2.6E:** campaign capability, permission seed, tenant HTTP router, OpenAPI.
- **2.6F:** execution, Outbox integration, consent re-evaluation, opt-out and
  exclusions, scheduler.
- **2.6G:** tenant webhook/status/realtime projection.
- Historical rows with unprovable ownership stay `tenant_id = NULL`; no backfill
  was run.
- Exceptions in the template registry are still possible for provider templates
  without a local row; 2.6D owns that policy.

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
- Tenant campaign handlers build read or write scopes per operation; template reads never persist registry rows.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

`CampaignAccess` now includes a dedicated `execute` access. Execute scope cannot read or write through the ordinary methods; read/manage scopes can never be used as execute.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).
