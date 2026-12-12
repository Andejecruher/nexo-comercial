# ADR-002 · Per-tenant capability enablement

Status: Accepted. Implemented in Phase 2.4I (persistence, catalog, service,
enforcement and audited administration). Commercial enablement is still not
authorized: every tenant capability remains disabled by default.

## Context

`TENANT_OUTBOUND_MESSAGING_ENABLED` is a single global gate. Enabling a tenant
must never depend on a client flag, a JWT claim or a permission alone, and no
tenant may be enabled automatically. The current checkpoint must keep every
commercial capability disabled by default.

## Decision (strategy)

Introduce a persisted `TenantCapability` (or equivalent) keyed by
`(tenantId, capability)` with an explicit `enabled` flag, `enabledAt`,
`enabledBy` and an audit reason. Capability values are a closed server-side
enum (for example `messaging.outbound`, `messaging.media`, `messaging.realtime`).

Authorization for an operational action requires **all** of:

1. the global gate (`TENANT_OUTBOUND_MESSAGING_ENABLED`),
2. the tenant capability enabled,
3. the tenant `status` active,
4. an active membership,
5. the specific permission (for example `tenant.messaging.send`),
6. resource integrity (ownership, line, attachment, credential resolution).

A client flag or JWT claim may never substitute for 1–6. The capability is read
server-side from the database for the resolved tenant; absence means disabled.

## Consequences

- Default for every tenant and capability is `false`.
- Owners do not receive operational permissions or capabilities automatically.
- Enabling is an explicit administrative action with an audit trail.
- The existing global flag remains the outer kill switch.
- Persistence, migration and admin endpoint are **not** implemented in 2.4H;
  they belong to 2.4I. Until then only the global gate exists and is off.

## Alternatives considered

- Permission-only enablement: rejected; a permission is not module availability.
- JWT capability claims: rejected; they outlive revocation.
- Environment variable per tenant: rejected; not auditable and error-prone.

## Implementation notes (Phase 2.4I)

- Persistence: `TenantCapability` (`tenant_capabilities`), unique
  `(tenant_id, capability)`, FK to `tenants` `ON DELETE RESTRICT`, FK to the
  acting user `ON DELETE SET NULL`, CHECK constraint requiring enablement
  metadata for an enabled row.
- Catalog: `backend/src/services/tenants/tenant-capability.catalog.ts`, a closed
  union (`crm`, `messaging_read`, `messaging_inbound`, `messaging_outbound`,
  `messaging_media`, `messaging_realtime`).
- Resolver: `TenantCapabilityService` (`isEnabledForTenant`, `resolveSnapshot`,
  `assertEnabled`, `setEnabled`). Unknown capability, missing row or disabled
  global gate all resolve to disabled.
- The global `TENANT_OUTBOUND_MESSAGING_ENABLED` remains the outer kill switch
  for outbound and always wins over the tenant row.
- Enforcement points: `TenantContext` snapshot, tenant messaging HTTP router,
  tenant outbound worker, media reconciliation worker and realtime subscription
  authorization. RBAC is never replaced.
- Administration: `GET/PUT /api/v1/tenants/:id/capabilities` restricted to
  `SUPER_ADMIN`, idempotent and audited in `audit_logs` with previous and new
  state. Owners cannot enable capabilities.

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
