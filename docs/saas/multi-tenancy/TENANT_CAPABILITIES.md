# Tenant capabilities (Phase 2.4I)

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
- Disabling `messaging_outbound` parks durable outbox intents: they are neither
  sent nor deleted, ownership is preserved and every condition is revalidated
  when it is enabled again.
- Disabling `messaging_media` parks media reconciliation (claim released back to
  `pending` with a delayed retry), never marking it failed.
- Disabling `messaging_realtime` prevents new realtime subscriptions.
- Uncertain outbound results are never resent.
