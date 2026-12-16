# Document Budget Enforcement (Phase 2.8F.5.1)

**Status:** enforced for native PDF extraction. This is the first enforced
consumer of the resource-budget authority; it does **not** close RB-LIMITS
globally.

---

## 1. Invariant

> A real PDF parser never runs without a durable `document_pages` reservation,
> and a reservation is never released merely because a process ended.

Two independent controls:

1. `SandboxedNativePdfExtractor.requiresBudget = true`; the worker refuses any
   such adapter when no `DocumentBudgetGuard` is wired
   (`document_budget_not_configured`).
2. The guard reserves through `ResourceBudgetService` before the sandbox is
   invoked. No policy, disabled policy, insufficient capacity or incompatible
   replay all block the job.

No production policy is created automatically. A tenant without a policy simply
cannot parse.

## 2. Reused authority (no migration 106)

| Element | Reuse |
| --- | --- |
| Unit | `document_pages` (already in the closed catalogue) |
| Operation | `document.process` (already in the closed catalogue) |
| Provider dimension | `internal` sentinel (local parser, no external provider) |
| Policy / period | `ResourceBudgetPolicy` / `ResourceBudgetPeriod` |
| Holds / ledger | `UsageReservation` / `UsageLedgerEvent` |
| Service | `ResourceBudgetService.reserve/settle` |

The schema was sufficient, so **no migration 106 was created**. The binding is
derived from existing durable fields instead of a new column.

## 3. Binding

```
tenantId        = DocumentProcessingJob.tenantId
logicalRequest  = DocumentProcessingJob.id
attemptOrdinal  = DocumentJobClaim.attempts
requestHash     = DocumentProcessingJob.requestHash (sha256, already persisted)
unit            = document_pages
quantity        = bounded inspected page count (maximum authorized)
policy version  = resolved by the budget service at reservation time
profile         = evidence.processingProfile
extractor       = evidence.extractorId
```

`requestHash` was added to the durable claim projection (a read change, not a
schema change). The reservation UUID is used only to settle; it is never an
authorization to parse. A retry with the same attempt replays the same hold; a
new attempt gets a new ordinal.

## 4. Reservation quantity

The exact page count is known from the bounded structural inspection before
any parser runs, so the hold is `min(inspected pages, maxPages)`. No parser
inspection is performed to compute the hold. When the parser's page count later
differs, the validated output is authoritative for settlement, never for the
reservation.

## 5. Settlement semantics

| Situation | Outcome | Evidence |
| --- | --- | --- |
| Extraction completed | `settled` with validated pages | `source: local_verified` |
| Parser proven not invoked (`parserStarted === false`) | `released` | `kind: not_invoked` |
| Timeout / crash / blocked after start | `settled` at the full hold | `source: estimated`, `reason: interrupted_after_start` |
| Settlement itself fails | job fails retryable; never success | `document_budget_settlement_*` |

A local parser has no external side effect, so an interrupted parse is never
`uncertain`; it is charged conservatively instead. No quantity is invented and
no overage is truncated: if validated pages exceeded the hold, the service
records the overage in the ledger.

## 6. PostgreSQL evidence

`backend/src/__tests__/postgres/document-processing.postgres.test.ts`
(`document budget enforcement`):

- real parser without a guard → blocked;
- no policy → blocked, status `policy_missing`;
- reserve → parse → settle: `reserved = 0`, `consumed` grows by the page count,
  ledger contains `reservation_created` and `usage_settled`;
- insufficient capacity → blocked;
- tenant B stays on `policy_missing` while tenant A is configured;
- replay of the same identity returns the same reservation;
- interrupted parser → `uncertain = 0`, `reserved = 0`, consumed grows by the
  full hold;
- end-to-end real sandbox + PDF.js + budget + PostgreSQL → succeeded with one
  consumed page and persisted page evidence.

## 7. Non-claims

- RB-LIMITS and D-REC remain open.
- Other provider adapters are unchanged; coverage is one of seven consumers.
- No billing, price or commercial usage is implied: this is capacity
  accounting only.
