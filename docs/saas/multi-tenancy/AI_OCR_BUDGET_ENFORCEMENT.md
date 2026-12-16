# OCR Budget Enforcement (Phase 2.8F.5.2)

**Status:** enforced for the local OCR stage. The OCR hold is independent from
the native hold. It does **not** close RB-LIMITS globally.

**Related:** `AI_DOCUMENT_BUDGET_ENFORCEMENT.md`,
`AI_USAGE_RESERVATION_AND_SETTLEMENT.md`, `AI_USAGE_UNCERTAINTY_AND_OVERAGE.md`,
`AI_PROVIDER_ADAPTER_BUDGET_COVERAGE_MATRIX.md`, `AI_RESOURCE_BUDGET_IMPLEMENTATION.md`.

---

## 1. Invariant

> Rasterization and OCR never run before their own durable reservation is
> admitted, and a native reservation is never an authorization for OCR.

Three independent controls:

1. `SandboxedDocumentOcrAdapter.requiresBudget = true`; the pipeline refuses
   such an adapter without an OCR budget port (`ocr_budget_not_configured`).
2. The worker refuses any real adapter (native or OCR) without a
   `DocumentBudgetGuard` (`document_budget_not_configured`).
3. The OCR hold is reserved under the distinct `document.ocr` operation, so a
   tenant policy for `document.process` cannot admit it.

## 2. Option A vs Option B

| Criterion | A. `document_pages` + `document.ocr` | B. new `ocr_pages` unit |
| --- | --- | --- |
| Closed catalogue | operation is a `VARCHAR` with a CHECK | new value in a PostgreSQL enum |
| Migration | widen two CHECKs (additive) | alter enum + three CHECKs |
| Policy separation | distinct operation, independent policy/period | same operation, distinct unit |
| Reservation identity | already distinct by operation | already distinct by unit |
| Read model | `readStatus({operation:'document.ocr'})` | new unit in every catalogue consumer |
| Prisma schema | unchanged | enum change + generate |
| Risk | none structural | enum alteration touches an applied type |

**Selected: A.** It separates native and OCR capacity with one additive CHECK
widening, no new unit, no enum alteration and no change to the Prisma schema.

## 3. Migration 106

`00000000000106_document_ocr_budget_operation` drops and re-creates
`resource_budget_policies_operation_check` and
`resource_budget_periods_operation_check` with `document.ocr` added. Every
previously valid value stays valid. No column, table, index, foreign key, enum,
unit or grant changes. A real 105 → 106 upgrade test verifies that existing rows
survive, `document.ocr` is admitted and an unknown operation is still rejected.

## 4. Binding

```
tenantId        = DocumentProcessingJob.tenantId
logicalRequest  = DocumentProcessingJob.id
attemptOrdinal  = DocumentJobClaim.attempts
requestHash     = DocumentProcessingJob.requestHash
operation       = 'document.ocr'
unit            = 'document_pages'
quantity        = number of pages the hybrid policy routed to OCR
profile         = evidence.processingProfile
extractor       = evidence.extractorId (sandboxed-tesseract)
```

A retry of the same attempt replays the same hold; a new attempt gets a new
ordinal and its own hold. The reservation id is used only to settle.

## 5. Settlement

| Situation | Outcome | Evidence |
| --- | --- | --- |
| OCR completed with validated pages | `settled` with OCR page count | `source: local_verified` |
| Engine proven not invoked | `released` | `kind: not_invoked` |
| Timeout / crash after start | `settled` at the full OCR hold | `source: estimated` |
| Settlement fails | the job fails retryable, never success | `document_budget_settlement_*` |

A local OCR failure is **never** `uncertain`: `uncertain` is reserved for
external effects whose side effect may exist.

### 5.1 Each page is counted once across holds

The native hold settles pages whose final evidence is native, and the OCR hold
settles pages recognized by OCR. A page that needed both stages is charged once
in total, satisfying the F.5.1 plan ("OCR pages count once, not twice") while
keeping two independent authorizations. On interruption, the conservative path
can charge both holds; that is the documented cost of never releasing a hold
without proof.

## 6. PostgreSQL evidence

`backend/src/__tests__/postgres/document-processing.postgres.test.ts`
(`local OCR budget enforcement`):

- real OCR adapter without a budget guard → blocked;
- native policy only → OCR blocked, engine never called, OCR status
  `policy_missing`;
- native + OCR policies → two reservations (`document.process`,
  `document.ocr`), two `reservation_created` and two `usage_settled` ledger
  events, one consumed OCR page, zero consumed native pages;
- OCR capacity consumed by another hold → blocked before the engine;
- hung OCR → timeout, OCR hold settled conservatively, `uncertain = 0`;
- replay of the same OCR identity → one reservation, one settlement;
- real Tesseract + rasterization + PostgreSQL end to end → succeeded with OCR
  page evidence;
- tenant B stays on `policy_missing`.

## 7. Non-claims

- RB-LIMITS and D-REC remain open; this is one more enforced consumer.
- No tenant policy is created outside disposable test databases.
- No billing, price or commercial usage is implied.
