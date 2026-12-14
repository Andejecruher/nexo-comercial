# Workflow configuration ownership and versioning (Phase 2.8D.1C/D)

- **Status:** Implemented. Configuration only; no workflow runtime.
- **Date:** 2026-12-13
- **Migration:** `00000000000092_workflow_configuration_and_versioning`
- **Related:** [ADR-007](ADR-007-bounded-postgresql-workflow-engine.md),
  [definition validation](WORKFLOW_DEFINITION_VALIDATION.md),
  [2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md).

## 1. Scope

This checkpoint adds the configuration aggregate that owns workflow definitions
and immutable published versions. It deliberately does **not** create
`WorkflowExecution`, `WorkflowStepExecution`, `WorkflowStepAttempt` or
`WorkflowWait`: no workflow can be executed.

## 2. Aggregate

- `workflow_definitions`: tenant-owned metadata, active/inactive status, an
  immutable creator and an optional `published_version_id` pointer.
- `workflow_versions`: tenant-owned, `(definition_id, version)` unique, draft or
  published, with the validated graph, input/output schema, collected references
  and a SHA-256 digest.

`tenant_id` is stored on the version too, and the composite foreign key
`(tenant_id, definition_id) → workflow_definitions(tenant_id, id)` makes a
cross-tenant version physically impossible even through raw SQL.

## 3. Permissions

Three catalogue-only permissions are inserted by migration 92:

- `tenant.workflows.configuration.read`
- `tenant.workflows.configuration.manage`
- `tenant.workflows.configuration.publish`

Publishing is a distinct authority from editing because it validates and freezes
a version. No role, membership or Owner receives these permissions
automatically, and no `ai_execution` capability is created or enabled.

## 4. Repository and scope

Every repository method demands a branded scope and merges `tenantId` into the
predicate last. A definition or version UUID is a filter, never an
authorization: a foreign UUID returns `null`/`0` and surfaces as an opaque 404.
There is no historical fallback and no scope kind other than `tenant`.

## 5. Publication algorithm

`publishVersion` runs inside a transaction that first locks the definition row
with `SELECT … FOR UPDATE`:

1. lock the definition (serializes version allocation and publication);
2. load the version (tenant-scoped);
3. if already published, return it unchanged (idempotent replay);
4. reject an inactive definition (`409 WORKFLOW_INACTIVE`);
5. re-validate the graph, the input schema compatibility and the output schema;
6. re-validate references against live ownership and activity;
7. recompute the digest and reject a mismatch (`409 WORKFLOW_VERSION_CONFLICT`);
8. mark the version published (`status = 'published'` only from `draft`);
9. point the definition at it.

Two concurrent publications therefore cannot produce inconsistent numbering, a
partially published version or a pointer to a draft. `MAX(version) + 1` for new
drafts is only executed under the same lock.

## 6. Physical guarantees (migration 92)

- Unique `(tenant_id, slug)` per definition; unique `(definition_id, version)`.
- `version >= 1`; digest must be 64 lowercase hex characters.
- Publication coherence: a draft has no publisher/timestamp; a published
  version has both.
- Bounded JSONB documents and object types.
- `guard_workflow_version`: a published version is immutable (content, digest,
  identity, status, publisher) and identity columns are immutable for any row.
- `guard_workflow_definition`: owner and creator are immutable; the published
  pointer must reference a published version of the same definition and tenant.
- Delete guards: a published version and a definition with published history
  cannot be deleted.

## 7. Evidence

PostgreSQL suites:

- `workflow-configuration.postgres.test.ts` (16 tests): two tenants, dual user,
  duplicate slugs across tenants, foreign UUID invisibility, forged scope,
  read-only denial, manage/publish separation, foreign references, malformed and
  invalid publication, digest and pointer, deactivation evidence, raw-SQL
  integrity, catalogue-only permissions, no execution grant, strict bodies,
  dual-membership scoping, onboarding rejection.
- `workflow-concurrency.postgres.test.ts` (5 tests) with two independent
  connections: distinct version numbers, serialized publication without partial
  state, single publication of the same version, publish-vs-deactivate race, and
  post-publication immutability.
- `workflow-configuration-upgrade.postgres.test.ts` (5 tests): 91 → 92 upgrade
  preserving commercial and AI evidence, creating tables/FKs/indexes/CHECKs/
  triggers, catalogue-only permissions, and the physical invariants.

## 8. What configuration does not grant

A published version is a frozen declaration, not a runnable process. It creates
no execution row, enables no trigger, resolves no handler and grants no AI
execution. The runtime must revalidate every reference at execution time.
