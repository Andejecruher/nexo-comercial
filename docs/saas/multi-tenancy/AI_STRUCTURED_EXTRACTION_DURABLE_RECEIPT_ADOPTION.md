# Structured Extraction Durable Receipt Adoption (Phase 2.8F.5.4.1.1)

## 1. What the durable rows actually contain

| Store | Contains | Does NOT contain |
| --- | --- | --- |
| `external_effect_bindings` | Tenant, effect kind/id, provider, operation, credential reference/version, attempt fence, idempotency identity, request hash, intent snapshot, terminal status, result hash |
| `structured_extraction_dispatch_attempts` | Job/binding/attempt identity, adapter/model, request + schema digests, bounded provider response/request ids, reported model/status, measured token counts and usage source, terminal outcome |
| `usage_reservations` / `usage_ledger_events` | Exact holds, settled quantities, overage, append-only deltas |
| `structured_extraction_results` (+ fields/evidence) | The validated structured checkpoint |

A receipt is **evidence that a dispatch existed**, not proof that a usable
result exists. No provider response body, prompt or document text is stored in
the attempt table. `store:false` is not a retrieval guarantee.

## 2. Recovery authority

The recovery worker is the `StructuredExtractionWorker` loop through
`StructuredExtractionRepository.recoverExpired`, not a new engine.

- The **original execution authority** is the claimed attempt token.
- The **historical attempt evidence** is the binding + attempt receipt.
- The **recovery authority** is the repository's row lock
  (`FOR UPDATE SKIP LOCKED`) plus the job state transition. It does not need the
  old attempt token to remain valid to adopt durable evidence, but it never
  rewrites that evidence.
- A stale worker's `settle`/`releaseForRetry` updates zero rows once recovery
  made the job terminal.

## 3. Decision matrix

| Result | Binding | Attempt | Reservation | Decision |
| --- | --- | --- | --- | --- |
| Pinned result exists | any | any | any | **Adopt**: job `succeeded`, no provider call |
| Result exists but pins differ | any | any | any | **Contain**: `result_integrity_mismatch` (defense in depth; PostgreSQL rejects the row first) |
| absent | absent | absent | absent | **Retry** (crash before the fence) |
| absent | `authorized`/`denied` | absent | reserved | **Retry**; orphan hold retained (PARTIAL) |
| absent | `in_flight` | dispatched | reserved | **Contain**: `invocation_uncertain`; hold retained |
| absent | `confirmed` | any | settled/uncertain | **Contain**: `result_unrecoverable`; consumption preserved |
| absent | `uncertain` | any | reserved/uncertain | **Contain**: `invocation_uncertain`; hold retained |

## 4. Adoption verification

Before marking a running job `succeeded`, recovery proves in PostgreSQL that
the result matches the job on: tenant, job, source result, attachment, source
content hash, schema id/version/digest and extractor id/version. The result's
fields and evidence are already constrained by composite FKs and triggers from
F.5.4/E.4. No missing field is invented and the deterministic validation is
not bypassed.

## 5. Non-recoverable consumed result

When a receipt/binding proves consumption but no checkpoint exists, the job is
terminated with `result_unrecoverable` or `invocation_uncertain`. The provider
is not queried or re-invoked; holds are not released merely because the result
is unusable. Economic uncertainty (what was consumed) stays distinct from
result uncertainty (what data was obtained).

## 6. Evidence

`backend/src/__tests__/postgres/structured-extraction-crash-recovery.postgres.test.ts`
adopts a pinned durable result without a provider call, rejects a result with a
different schema digest (PostgreSQL refuses to persist it), and verifies the
containment paths after real SIGKILL.

## 7. Limits

- Adoption requires a persisted checkpoint. A response lost before persistence
  is not reconstructible.
- Orphan holds from a crash before the fence are retained, not auto-released.
- Settlement after a crash during settlement requires authorized follow-up.
- `D-REC` and `D-RET` remain open.
