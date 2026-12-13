# Tenant capabilities (Phase 2.4I, extended in 2.5D)

Status: **implemented and verified technically**. No tenant is commercially
enabled. Every capability defaults to disabled.

## What a capability is

A capability is **module availability for one tenant**, not a permission, not a
role and not a subscription. The final decision for an operation is:

```
global gate AND tenant capability AND tenant status AND active membership
AND permission AND resource ownership
```

A capability never grants a permission and a permission never enables a module.

## Catalog (closed)

Defined in `backend/src/services/tenants/tenant-capability.catalog.ts`:

| Key | Snapshot field | Global gate | Isolated module |
| --- | --- | --- | --- |
| `crm` | `crm` | none | CRM (repository scopes) |
| `tickets` | `tickets` | none | Tenant ticket HTTP, inbound ticket creation (2.5D) |
| `campaigns` | `campaigns` | none | Tenant campaign HTTP and private campaign media (2.6E); execution remains blocked |
| `templates` | `templates` | none | Tenant template administration and template media (2.6E) |
| `messaging_read` | `messagingRead` | none | Tenant messaging read |
| `messaging_inbound` | `messagingInbound` | none | Inbound ingestion |
| `messaging_outbound` | `messagingOutbound` | `TENANT_OUTBOUND_MESSAGING_ENABLED` | Outbound worker |
| `messaging_media` | `messagingMedia` | none | Media worker / download |
| `messaging_realtime` | `messagingRealtime` | none | Realtime subscriptions |

An unknown value is rejected when written and always resolves to disabled. A
new capability is disabled by default and must be added to the catalog first.

## Persistence

`TenantCapability` → table `tenant_capabilities` (migration `00000000000071`):

- `tenant_id` UUID NOT NULL → `tenants(id)` `ON DELETE RESTRICT`.
- `capability` `tenant_capability_key` (closed PostgreSQL enum).
- `enabled` BOOLEAN NOT NULL DEFAULT `false`.
- `enabled_at`, `enabled_by` (→ `users(id)` `ON DELETE SET NULL`), `reason`.
- `created_at`, `updated_at`.
- Unique `(tenant_id, capability)`; indexes on `(tenant_id, enabled)` and
  `capability`.
- CHECK: an enabled row must have `enabled_at` and `enabled_by`; a disabled row
  must not keep `enabled_at`.

Existing tenants receive **no rows** in the migration, so nothing is enabled
implicitly.

## Administration

`GET /api/v1/tenants/:id/capabilities` and
`PUT /api/v1/tenants/:id/capabilities/:capability` (`SUPER_ADMIN` only):

- Body `{ enabled: boolean, reason?: string }`.
- Idempotent: a repeated state returns `changed: false` and writes no audit.
- Writes an append-only `audit_logs` entry (`tenant.capability.enable` /
  `tenant.capability.disable`) with actor, tenant, capability, previous and new
  state and reason.
- Enabling requires an `active` tenant.
- Returns capability state only, never tenant data.

Tenant Owners have no access to these endpoints. Tests prove an Owner token is
rejected with 403.

## Failure semantics

| Situation | Result |
| --- | --- |
| Unknown capability | denied (`UNKNOWN_TENANT_CAPABILITY` on write) |
| No row | denied |
| Row disabled | denied |
| Global gate disabled | denied even if the row is enabled |
| Tenant suspended/inactive | denied by the context/ownership checks |
| Membership suspended | denied |
| Permission missing | denied (RBAC) |
| Foreign resource | denied (ownership) |

## Operational notes

- Disabling `messaging_inbound` parks the authenticated `InboxEvent` (kept with
  its tenant/line owner, no contact, conversation, message, ticket or consumer).
  Enabling it resumes the same event idempotently through the inbox worker.
- `crm` gates the tenant CRM HTTP boundary (`/api/v1/tenant/crm`). It is
  separate from RBAC: the route also requires `tenant.crm.read` or
  `tenant.crm.write`. It is never enabled automatically and no tenant is enabled
  in this checkpoint.
- `tickets` gates the tenant ticket HTTP boundary (`/api/v1/tenant/tickets`) and
  automatic ticket creation by internal producers. It is independent from
  `tenant.tickets.read`/`tenant.tickets.manage`: both are required. With it
  disabled, inbound messages are still persisted and webhooks still succeed,
  but no ticket is created or attached. It has no global environment gate
  (ADR-002) and is disabled for every tenant by default.
- Disabling `messaging_outbound` parks durable outbox intents: they are neither
  sent nor deleted, ownership is preserved and every condition is revalidated
  when it is enabled again.
- Disabling `messaging_media` parks media reconciliation (claim released back to
  `pending` with a delayed retry), never marking it failed.
- Disabling `messaging_realtime` prevents new realtime subscriptions.
- Uncertain outbound results are never resent.

## Phase 2.5F note

The `tickets` capability remains default-deny (absence of a row means disabled)
and is still never granted to the Owner automatically. It now also gates the
tenant notification feed and the `tenant:{id}:tickets` realtime room, in
addition to the ticket HTTP routes. Capability availability is not
authorization: the ticket permission is required as well.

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
- Catalog now also contains `campaigns` (snapshot `campaigns`) and `templates` (snapshot `templates`), both with no global gate and disabled by default.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

`campaigns` + `messaging_outbound` + `TENANT_OUTBOUND_MESSAGING_ENABLED` now gate campaign execution. A disabled condition parks intents; no recipient is marked accepted.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).

## Phase 2.7E update

A capability change now writes a `capability` authorization invalidation in the
same transaction as the `tenant_capabilities` upsert and its audit entry.
Consumers re-read the capability before acting: a WebSocket loses the affected
domain room, parked Inbox events are reactivated only if the inbound capability
is still enabled, and workers keep their own final checks. The event never
enables a capability; it only forces re-evaluation. Evidence:
`DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`.
