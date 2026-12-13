# Export Isolation and Download Authorization (SI-12)

Phase 2.7F.4. Exports remain **platform-administrative**. No private tenant
export is enabled: no existing dataset contract justifies one, and adding
`tenantId` to a global export would not make it private.

## 1. Classification

| Class | Status | Notes |
|---|---|---|
| `PLATFORM_ADMINISTRATIVE` | exists | `authorization_kind = 'platform_admin'`, admin scope snapshot |
| `PLATFORM_HISTORICAL` | covered by the administrative path | dataset queries pinned to `tenant_id IS NULL` where the source is tenant-owned |
| `TENANT_SCOPED` | **not implemented / blocked** | no durable owner, dataset, storage namespace or download contract |

Legacy rows with `authorization_kind = NULL` are unclassified and contained:
they are not executed and their files are not issued through classified paths.

## 2. Authorization

- Create: `authMiddleware` → active session → admin scope → fixed module
  allow-list → filter schema. A non-admin scope is refused; the job stores
  `platform_admin` explicitly.
- List/status/download-token: admin scope and a classified job.
- Worker: re-reads the durable row, refuses unclassified jobs without reading
  data, and claims through an `infrastructure` job context (`claim_job`).
  Revocation after enqueue is therefore checked at execution time, not only at
  request time.
- A platform administrator does not automatically obtain access to every
  private tenant's operational content: the datasets are fixed server-side and
  private tenant content is excluded by the tenant-less predicates.

## 3. Datasets and filters

- The module catalog is closed (`resolveExportModule`); the client cannot choose
  tables or SQL.
- Filters are parsed by a per-module Zod schema; pagination keys are rejected.
- Ownership predicates are server-side and merged into the query, never taken
  from the filter JSON.
- Column selection is fixed per module; no secrets, credentials or internal
  configuration are exported.
- The citizen export query is pinned to `tenantId: null` (historical/platform
  data); tenant-owned citizens are not exported through the global path.

## 4. Storage

- Private GCS objects (or the existing Drive provider for legacy jobs) under a
  server-derived object name; the storage key is never an authorization token.
- Signed URLs are generated only in HTTP responses for an authorized,
  classified, ready, unexpired job.
- MIME is the fixed XLSX type; filenames come from the job, not the client.
- No public bucket, no ACL change, no client-chosen object name.
- General orphan cleanup is deferred to 2.7G.

## 5. Downloads

Two paths, both revalidating:

1. `GET /api/v1/exports/:id/download?token=...` — single-use, hashed,
   short-lived token bound to the job; the job must be classified and ready; the
   token is consumed atomically before the file URL is issued.
2. Admin-session signed URL from list/status (2-hour validity) and
   `POST /:id/download-token` for the token.

Creating an export does not authorize downloading it later with a different
principal. A revoked session cannot obtain a new signed URL or a new download
token because the active-session guard runs on the HTTP boundary. Already
issued signed URLs are **not** retroactively revoked; their validity window is
documented (2 hours) and is a residual risk.

## 6. Tenant private exports

Evaluated and kept blocked. There is no existing tenant-facing export dataset
with a closed contract, and the required elements (durable owner, actor,
membership, dataset, specific permission, capability, contextual filters,
authorized worker, private namespace, authorized download, audit) do not exist
as a product feature. SI-12 is contained by explicit administrative
classification rather than by inventing a commercial feature.

If a private export is added later it must have its own migration, owner column,
dataset catalog, storage namespace and download authorization; it must not be
derived by adding `tenantId` to the administrative path.

## 7. Revocation

- Revoked session: new list/status/token/download requests fail at the session
  guard.
- Actor loses admin scope: job is not listed and signed URLs are not issued.
- Actor revoked after enqueue: the worker's durable authorization class is
  re-read; generation refuses an unclassified job. A job already generating is
  not promised to cancel retroactively; its file remains inaccessible through
  the classified download path if the actor cannot reauthorize.
- Refresh-session revocation from an administrative password change applies to
  export HTTP requests like any other protected endpoint.

## 8. Evidence

- `backend/src/__tests__/unit/exports/*`: classification, legacy containment,
  token issuance only for classified ready jobs, tenant-less citizen query.
- `backend/src/__tests__/integration/exports/export.routes.test.ts`: scope
  denials, token gate, download without session scope, unclassified 404.
- `backend/src/__tests__/postgres/durable-job-upgrade.postgres.test.ts`:
  upgrade preserves legacy rows and rejects unclassified new exports.

## 9. Residual risks

- Signed URLs already issued remain valid for their window.
- The admin path is intentionally broad within the fixed dataset catalog; data
  minimization is enforced per module, not per administrator.
- Private export remains absent, so tenant self-service exports are a product
  gap, not a security guarantee.

## 10. Dependencies for 2.7G

Retention/cleanup of expired files and tokens, administrative reconciliation of
stuck jobs, and any future private export contract.

## Phase 2.7H (final)

Bulk claim fairness now shares the durable tenant cursor (150/0/0 → 50/50/50 in
the bounded experiment) without changing ownership, per-item authorization,
idempotency or attempt fencing. Private exports remain blocked; bot operations
remain blocked until Phase 2.8. See `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
