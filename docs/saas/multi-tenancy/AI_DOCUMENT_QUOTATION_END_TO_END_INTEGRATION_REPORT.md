# Document → Quotation End-to-End Integration Report (Phase 2.8F.5.4.2.1)

**Status:** 12 integrated PostgreSQL tests pass on disposable PostgreSQL 16
with synthetic documents, a synthetic credential and a local TLS server that
simulates the OpenAI Responses contract. No external provider was contacted.

## Chain exercised (one run, no fixture short-circuits)

`Attachment (synthetic bytes)` → document-processing admission →
`DocumentProcessingWorker` with the **real sandboxed PDF.js extractor** and/or
the **real local Tesseract OCR adapter** → persisted
`DocumentProcessingResult` + pages → `StructuredExtractionService` admission →
`StructuredExtractionWorker` → multidimensional budget reservation →
`OpenAiResponsesStructuredExtractionProvider` through the real
external-effect gateway, binding/attempt repositories, `CredentialResolver`
port (synthetic secret) and `ControlledHttpsTransport` → local HTTPS server →
`StructuredExtractionResult` with verified evidence → versioned schema mapping
→ `QuotationCase` link → deterministic readiness → human confirmation →
`ready_for_quotation` (simulated adapter only; no real quotation).

Intermediate results are never inserted directly as fixtures for the positive
chain: preparation fixtures are limited to tenant/user/permission/capability
rows, budget policies, the synthetic credential metadata, the TLS certificate
and the simulated provider responses.

## Positive scenarios

| # | Document | Real components | Verified outcome |
| --- | --- | --- | --- |
| 1 | Native-text PDF (`buildCorpusPdf`) | PDF.js sandbox (`native_pdf`) → extraction worker (budget `document.process`) | Pages persisted; extraction `succeeded`; `brand`/`year` validated with evidence; mapping yields `make`, `personType=individual` (candidate), `privateUse=true` (extracted), `adaptations=true` (candidate from explicit declaration), `specialEquipment=false` (candidate), `invoiceValue` validated but readiness still `FIELD_NOT_CONFIRMED` until human confirmation; after explicit confirmations the case reaches `ready_for_quotation`; extraction reservations end `settled` |
| 2 | Scanned PDF (image-only) | Local Tesseract (`ocr`, budget `document.ocr`) → same chain | OCR text persisted with method `ocr`; provider fields built from real OCR pages validate with page-1 evidence |
| 3 | Mixed PDF (native page + scanned page) | PDF.js + Tesseract in one result | Multi-page result; fields from both pages (brand/model/invoiceValue) extracted and validated |

## Negative scenarios (same suite)

- Foreign document/tenant at extraction admission: `DOCUMENT_NOT_FOUND`, no job.
- Extraction replay: same durable job id, no duplicate dispatch.
- Gate off at the worker: outcome `revoked`, zero provider invocations, job
  revoked, no result row.
- Provider reports another model: consumed but never adopted (`blocked`), the
  mismatch outcome is recorded by the adapter.
- Wrong evidence offset: the field is `rejected` with no evidence (candidate
  value retained for review, never validated).
- Two distinct provider values for one field: `contradictory` preserved.
- Previously confirmed case field: a later extraction never overwrites it.
- Terminal case: linking a new document is refused (`QUOTATION_CASE_TERMINAL`).
- Budget policy disabled: dispatch never happens, zero provider invocations,
  no reserved/uncertain reservations left behind.

Previously proven negatives remain covered by their suites and were re-run in
the full regression: crash recovery / fencing / no re-dispatch after the fence
(F.5.4.1.1), credential-kind authorization P-13, authorization invalidation,
resource-budget settlement/overage/uncertain semantics, PDF sandbox and OCR
sandbox isolation, evidence/fabrication cases (F.5.4.2 corpus).

## Defect found and fixed by this integration

Readiness reported `FIELD_MISSING` for `version`, an optional quotation field
that had simply never been mentioned, so a fully confirmed case could never
become ready. `evaluateQuotationReadiness` now only emits `FIELD_MISSING` for
absent *required* fields; commercial rules that need an optional fact
(`PRIVATE_USE_NOT_CONFIRMED`, `CONFIGURATION_NOT_DECLARED`,
`INVOICE_VALUE_REQUIRED`) still block independently. Two unit tests pin both
behaviours. No assertion was weakened.

## Budget evidence in the integrated run

`document.process` and `document.ocr` page holds settle through the document
budget guard; `extraction.structured` reserves `input_tokens`,
`output_tokens` and `requests`, settles with measured usage from the simulated
envelope, and records the durable dispatch attempt. A mapping/consolidation
failure after consumption does not release confirmed usage (the gateway has
already settled); orphan-hold and post-settlement recovery conditions from
F.5.4.1.1 remain open and are **not** closed here (`D-REC`, `RB-LIMITS` stay
open).

## Limits

The provider is simulated locally: model quality, real OpenAI behaviour,
privacy transfer and retention are unproven. The quotation adapter remains the
explicit fake. Verdicts are recorded in
[AI_PHASE_2.8F.5.4.2.1_ACCEPTANCE.md](AI_PHASE_2.8F.5.4.2.1_ACCEPTANCE.md).
