# CRM isolation (Phase 2.3.2)

Status: **tenant HTTP boundary implemented and verified for contacts, tags,
departments/schedules and the Neighborhood catalog read. Independent security
review remains pending. CRM is not commercially enabled and no tenant has the
`crm` capability enabled.**

## Authorization chain

```
JWT → TenantContext (active user + active membership + tenant status)
    → tenant.crm.read | tenant.crm.write
    → crm capability (module availability, default deny)
    → controller → service → CrmRepositoryScope repository
```

`X-Tenant-ID` is a context request only. `tenantId` in the body or query is
never read; the scope comes exclusively from the resolved `TenantContext`.
`tenant.workspace.read` is required to resolve a context at all, but it never
grants CRM access.

## Routes

Mounted at `/api/v1/tenant/crm` (`backend/src/routes/tenant-crm.routes.ts`).

| Method | Path | Permission | Capability |
| --- | --- | --- | --- |
| GET | `/contacts` | `tenant.crm.read` | `crm` |
| GET | `/contacts/:id` | read | `crm` |
| GET | `/contacts/:id/profile` | read | `crm` |
| POST | `/contacts` | `tenant.crm.write` | `crm` |
| PATCH | `/contacts/:id` | write | `crm` |
| DELETE | `/contacts/:id` | write | `crm` (blocked, see below) |
| POST | `/contacts/bulk-tags` | write | `crm` |
| POST | `/contacts/:id/tags/:tagId` | write | `crm` |
| DELETE | `/contacts/:id/tags/:tagId` | write | `crm` |
| GET/POST | `/tags` | read / write | `crm` |
| PATCH/DELETE | `/tags/:id` | write | `crm` |
| GET | `/departments` | read | `crm` |
| GET | `/departments/availability` | read | `crm` |
| GET | `/departments/:id` | read | `crm` |
| POST | `/departments` | write | `crm` |
| PATCH | `/departments/:id` | write | `crm` |
| POST | `/departments/:id/deactivate` | write | `crm` |
| GET | `/neighborhoods` | read | `crm` |

Legacy `/api/v1/citizens`, `/api/v1/admin/tags` and `/api/v1/admin/departments`
are unchanged and keep their historical platform scope (unassigned rows only).
They are not a fallback for tenant requests.

## Ownership and scope rules

- `CrmRepositoryScope` is mandatory; repositories reject a missing or
  incompatible scope (`CRM_TENANT_SCOPE_REQUIRED` / `CRM_PERMISSION_DENIED`).
- The tenant id is merged last, so client filters cannot override it.
- A write scope implies read for the same tenant because mutating services
  perform internal reads with the same scope; the reverse is never allowed.
- New contacts and tags derive their owner from the authorized scope.
- Two tenants can store the same phone or tag name; historical unassigned rows
  are never returned to a tenant.
- Tag assignment resolves both the contact and the tag inside the same scope,
  so a dual-membership user cannot link tenant A's contact to tenant B's tag.
- Department/schedule/interval/exception writes use the same scope, and the
  database keeps its composite/trigger integrity rules.

## Neighborhood

`Neighborhood` is a shared geographic catalog (`tenantId` is not an ownership
column). Tenants may read it through the CRM boundary; the tenant router exposes
no mutation. Global catalog edits stay in the platform administrative surface.

## Blocked operations

- Contact deletion: `Citizen` has `ON DELETE CASCADE` relations to
  conversations, event registrations and other rows in modules that are not
  tenant-isolated yet. The tenant route returns `409
  CRM_DELETE_BLOCKED_DEPENDENCY` instead of destroying data outside the CRM
  boundary.
- Ticket, campaign, AI-agent, export and analytics consumers remain blocked for
  tenant-owned data until their own isolation exists.

## Database evidence

- Migration 72 adds the `tenant.crm.read` / `tenant.crm.write` catalogue rows
  (never granted automatically).
- Migration 73 removes the leftover global case-insensitive tag-name index and
  replaces it with per-tenant and historical-unassigned indexes. Without it two
  tenants could not use the same tag name.
- `tenant-crm-http.postgres.test.ts`: 23/23 against a disposable PostgreSQL
  database with real JWT, TenantContext, RBAC, capability and repositories.

## Remaining risks

- Independent security review is not available; the review is non-independent.
- No tenant is enabled; enabling `crm` requires an explicit administrative
  decision after review.
- Historical CRM ownership backfill was not executed.
