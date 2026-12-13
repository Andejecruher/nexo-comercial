# Bulk and Export Ownership (SI-01, SI-12)

Phase 2.7B.3 / 2.7B.4. Both domains remain **contained**, not functionally
enabled for tenants. No tenant bulk execution and no private export is enabled.

## 1. ConversationBulkJob

### Before

`conversation_bulk_jobs` kept only `actorId`, `requestKey`, `payloadHash`,
`payload` and `createdAt`. The worker checked only global actor permissions, and
a user can belong to several companies, so `actorId` could not identify an owner
(SI-01).

### After (migration 83)

- `tenant_id UUID NULL` and `membership_id UUID NULL`.
- FK `tenant_id → tenants(id)` (RESTRICT).
- Composite FK `(tenant_id, membership_id) → tenant_memberships(tenant_id, id)`
  (MATCH SIMPLE; both null for historical jobs).
- Unique `(tenant_id, id)` and index `(tenant_id, createdAt)`.
- `tenant_id = NULL` means the **explicit platform-historical path**, not
  "unknown".
- The owner is never inferred from `actorId`, email, name or phone.
- A trigger enforces:
  - owner, membership, actor, request key, payload hash and payload immutable;
  - a historical job cannot persist a membership;
  - a tenant job requires a membership whose `user_id` equals the job actor.

Legacy rows keep `tenant_id = NULL`; no backfill runs.

## 2. ConversationBulkItem

The item does not get a redundant `tenantId`. Ownership is derived from its job,
and a trigger enforces it at the database level:

- the job must exist;
- the conversation must exist;
- `conversation.tenant_id` must equal `job.tenant_id` (both null is the
  historical path);
- `job_id` and `conversation_id` are immutable;
- the job FK is `RESTRICT`, so a job cannot be deleted while it still owns items.

This rejects historical→private, private→historical and tenant A→tenant B
references even through direct SQL. Conversation tenant ownership is already
immutable in the conversations domain, so changing the parent cannot silently
change an item's owner.

## 3. Producers and worker containment

- `BulkActionQueue.enqueue` requires an explicit `BulkJobOwner`
  (`historical` or `tenant`) and validates every conversation against it before
  persisting. There is no default owner.
- The legacy `/conversations/bulk-action` routes pass `historical` explicitly
  and remain global-panel routes. They cannot enqueue a private conversation.
- `status` filters by owner, so a private job is invisible to a historical
  listing.
- The worker claims only items whose job has `tenant_id IS NULL`. Tenant-owned
  jobs stay pending (blocked until 2.7F). It re-checks that each conversation is
  still historical before invoking any domain service, and builds a
  `historical` durable context.
- `send_message`, `activate_bot`, `deactivate_bot` and `close_tickets` are not
  expanded. Bot operations remain blocked until 2.8 provides a verifiable AI
  context.

### SI-01 classification

**Contained / partially corrected.** The worker cannot operate on private
resources from a historical job, and a private job is not executed. Per-item
tenant authorization and functional bulk isolation remain for 2.7F.

## 4. ExportJob

### Classification

Reality before 2.7B: exports are **platform-global administrative exports**.
The routes require an admin scope (except the token-gated download), the dataset
is global, and `requestedByUserId` is audit, not ownership.

Classes:

| Class | Status |
|---|---|
| Platform-global export | exists, explicitly authorized as `platform_admin` |
| Historical export | covered by the platform-global path; only historical data is exported |
| Private tenant export | **not implemented / blocked** |

### Ownership and integrity (migration 83)

- `authorization_kind VARCHAR(32) NULL` with a check limited to
  `platform_admin`.
- New rows must set an authorization class (trigger). Legacy rows stay `NULL`
  and are unclassified/contained: they are not executed and their files are not
  issued through the classified paths.
- `module`, `filters_json`, `scope_snapshot`, `requested_by_user_id` and
  `authorization_kind` are immutable.
- Index `(authorization_kind, status)`.
- No `tenant_id` is added: there is no private export to own, and inventing one
  would create a false ownership contract. A future private export requires its
  own migration and durable owner.

### Authorization

- `createJob` requires an admin scope snapshot and persists
  `platform_admin`; a non-admin scope is refused instead of creating an
  accidentally global job.
- List/status/download-token require the admin scope and a classified job.
- Download is gated by a single-use, hashed, short-lived token bound to the job;
  the storage object name is never a credential. An unclassified job is
  rejected before the token is consumed.
- The worker re-reads the durable row, refuses unclassified jobs without
  reading data, and claims through an `infrastructure` context
  (`operation: claim_job`).
- The citizen export query is pinned to `tenantId: null` (historical/platform
  data). Tenant-owned citizens are not exported through the global path.

### SI-12 classification

**Contained / partially corrected.** Global admin exports are explicit and
cannot widen through filters (allow-listed filter schema, fixed tenant-less
dataset). Private exports are not enabled. Full private export isolation
belongs to a later checkpoint.

## 5. Evidence

- `backend/src/__tests__/postgres/bulk-actions.postgres.test.ts` (7 tests):
  owner-scoped idempotency, historical-only claim, private job blocked,
  cross-tenant item rejected by SQL, owner immutability.
- `backend/src/__tests__/postgres/durable-job-upgrade.postgres.test.ts` (3):
  upgrade from 82 preserves legacy rows, installs constraints/triggers, rejects
  ownership changes and unclassified new exports.
- `backend/src/__tests__/unit/exports/*`: classification, containment of legacy
  rows, token issuance only for classified ready jobs, tenant-less citizen query.
- `backend/src/__tests__/integration/exports/export.routes.test.ts` (39):
  scope denials, token gate, download without session scope, unclassified 404.

## 6. Phase 2.7F update

- Tenant-owned bulk jobs are now executable by a tenant consumer with per-item
  reauthorization. See `TENANT_BULK_ACTIONS_AND_EXECUTION.md` and
  `BULK_OPERATION_AUTHORIZATION_MATRIX.md`.
- Migration 87 scopes idempotency by owner (tenant vs historical partition) and
  adds item execution metadata (`attempts`, `result`, `finishedAt`).
- `activate_bot` / `deactivate_bot` remain blocked for tenants.
- Exports remain platform-administrative; private exports remain blocked. See
  `EXPORT_ISOLATION_AND_DOWNLOAD_AUTHORIZATION.md`.

## Phase 2.7H (final)

Bulk claim fairness now shares the durable tenant cursor (150/0/0 → 50/50/50 in
the bounded experiment) without changing ownership, per-item authorization,
idempotency or attempt fencing. Private exports remain blocked; bot operations
remain blocked until Phase 2.8. See `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
