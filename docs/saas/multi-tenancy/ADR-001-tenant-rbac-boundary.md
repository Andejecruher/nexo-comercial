# ADR-001: Separate tenant role assignments from platform RBAC

- Status: Accepted for the current security foundation; independent security approval pending.
- Date: 2026-12-09.
- Scope: Tenant context and initial Owner role; no operational modules are enabled.

## Context

The existing `Role`, `UserRole` and `RolePermission` represent platform-wide access.
`Role.name` is serialized into JWTs and also drives panel guards and administrative
scope. A tenant role with a platform role name must never reach those code paths.
The existing role name/slug uniqueness is global and multiple consumers depend on it.

## Options

### A. Extend global `Role` and `UserRole` with tenant scope

This reuses the role catalogue but changes the scope and uniqueness assumptions of
global user-role readers, JWT role extraction, guards, seed upserts and role admin.
Nullable tenant scope also requires distinct global/tenant uniqueness and composite
membership/role integrity. A missed legacy reader could promote a tenant role into
platform authorization.

### B. Add membership-scoped role assignments and reuse `Permission` — selected

Keep platform `Role`, `UserRole`, `RolePermission`, their seed data and their current
guards platform-only. Add `TenantRole`, `TenantMembershipRole` and
`TenantRolePermission`. Reuse the existing global `Permission` catalogue; do not
create a second permission registry or platform authorization engine. Bind each
tenant role and membership assignment to the same tenant using composite foreign keys.

## Decision and consequences

- Selected B because preserving the mature platform RBAC path is safer than teaching
  every platform role reader and JWT guard to distinguish two scopes simultaneously.
- A `TenantRole` is never read by `AuthorizationService`, `ScopeService`, `requireRole`,
  `requirePanelRole` or global JWT extraction.
- Tenant role assignments are resolved only through the authenticated user's
  `TenantMembership`. The server recomputes them from PostgreSQL; a request header,
  body value or JWT claim cannot select a role.
- The initial per-tenant role is `owner`. Its only permission in this checkpoint is
  `tenant.workspace.read`. This permission does not unlock CRM, messaging, campaigns,
  exports, AI, events or other legacy modules.
- Membership status and tenant status remain separate gates. A pending membership is
  denied; an active membership in a pending tenant receives onboarding context only;
  a suspended/inactive tenant is denied.
- The database adds a few purpose-specific role/assignment tables. This is a scoped
  extension of RBAC, not a duplicated `Permission` catalogue. Existing platform role
  rows and assignments remain unchanged.

## Guardrails and future work

- Provision an Owner role and membership-role assignment in the same transaction as
  tenant creation. Backfill only the explicitly confirmed `Tenant.ownerId` binding.
- Restrict tenant-role permission assignment to an explicit tenant-safe allowlist.
- Keep operational module routes behind platform guards until a module is migrated
  and negatively tested for tenant isolation.
- Future role CRUD and collaborator invitations must enforce the same tenant foreign
  keys, membership state and permission allowlist.
- RLS, impersonation, platform support access and operational module rollout are out
  of scope.

## Verification still required

PostgreSQL composite-FK and per-tenant uniqueness tests, two-tenant RBAC isolation,
platform-role non-escalation, refresh/revocation behavior, route-level denials, and
the independent security review are required before security approval.
