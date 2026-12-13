# Storage Orphan Detection and Cleanup

**Phase:** 2.7G.3
**Status:** Library implemented and tested with a fake adapter; no real bucket is
listed or modified.

## 1. Problem

Storage and PostgreSQL are not one transaction. Each upload has states that can
leave an object without a row, or a row without an object:

| State | Example | Consequence |
| --- | --- | --- |
| Upload accepted, metadata not persisted | crash after upload | orphan object |
| Metadata persisted, object missing | failed compensating delete | broken reference |
| Failed compensation | delete after a failed persist | retryable leftover |
| Concurrent retry | two uploads for one logical file | replacement generation |
| Historical public object | old logo | must never be deleted here |
| Private referenced object | tenant media | protected |

## 2. Inventory

The inventory is adapter-based (`StorageInventoryAdapter`) and reports, per
object: key, namespace validity, age, generation (when available), reference
state, in-flight state and classification. It never exposes credentials or
private URLs. Only a fake adapter is used in tests; production buckets are not
listed in this phase.

Classifications:

- `referenced` — a persisted row points at the key (any tenant);
- `protected_namespace` — historical/public prefix;
- `invalid_namespace` — outside the allowed namespaces or a malformed name;
- `in_flight` — an upload is known to be in progress;
- `too_new` / `no_age_evidence` — cannot prove stability;
- `orphan_eligible` — allowed namespace, unreferenced, old enough.

## 3. Deletion rules

An object is deleted only when all conditions hold:

1. the key is inside an allowed namespace and passes `assertObjectPath`;
2. it is not in a protected prefix;
3. no persisted reference exists at listing time;
4. no upload is in flight;
5. it is older than the minimum age;
6. references are **re-read immediately before** the delete;
7. a generation precondition is passed when the adapter supports it, so a
   concurrently replaced object is not deleted;
8. the batch size is bounded.

If any of these is unknown, the object is kept and the reason is recorded. A
single observation of "no reference" is never definitive authorization.

## 4. Evidence (fake storage)

`backend/src/__tests__/unit/storage-orphan-cleanup.test.ts` (9):

- orphan eligible → deleted;
- referenced by its own tenant → protected;
- referenced by another tenant → protected;
- manipulated (`../`, `other/`) and protected (`public/`) namespaces → rejected;
- upload in progress and too-young object → protected;
- failed compensation → error recorded, object kept, next run deletes;
- concurrently replaced generation → precondition fails, object kept;
- reference appearing before delete → not deleted;
- repeat run safe; storage failure keeps evidence; dry-run performs no delete.

## 5. Not done

- No production bucket inventory or deletion (not authorized).
- Public historical objects are never deleted in this phase.
- A storage-side listing adapter for the real provider is not wired; it needs
  explicit operational authorization and a scoped service identity.

## Phase 2.7H (final)

No runtime behavior changed in 2.7H for this area. Final regression: two
integral PostgreSQL runs, 2029 unit/integration tests and 40/40 multiprocess
repetitions green. Open policy items are consolidated in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`; technical status in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
