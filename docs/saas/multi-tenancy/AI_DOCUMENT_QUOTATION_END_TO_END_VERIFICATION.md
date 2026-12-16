# Document and Quotation End-to-End Verification (Phase 2.8E.6)

Scope: a synthetic end-to-end scenario across the conversational, document,
extraction, quotation-case and workflow layers, plus the reference-case
variants. All data is synthetic, the storage is fake, the extraction provider
is fake and the quotation adapter is the deterministic fake.

## 1. What "end-to-end" means here

No single test spans all nineteen stages. The scenario was verified as a
composition of segments that each run against a real disposable PostgreSQL
database and real services:

| Segment | Suite |
| --- | --- |
| Webhook -> message -> inbound event -> wait -> resume | `inbound-workflow-resume.postgres.test.ts`, `inbound-event-catalog-upgrade.postgres.test.ts` |
| Attachment -> document job -> result -> extraction -> evidence -> confirmation | `document-processing.postgres.test.ts`, `structured-extraction.postgres.test.ts`, `structured-extraction-http.postgres.test.ts` |
| Case -> document link -> consolidation -> readiness -> request -> result | `quotation-cases.postgres.test.ts` |
| Case -> workflow -> wait -> resume -> permitted field | `quotation-workflow.postgres.test.ts` |
| Handover and ticket binding | `conversational-ticket-binding.postgres.test.ts`, `workflow-waits.postgres.test.ts` |

This is honest composition, not one monolithic scenario. Each boundary is
exercised by the suite that owns it.

## 2. Stage register

`REAL` = real production component exercised; `FAKE` = deterministic test
adapter; `FIXTURE` = seeded rows / synthetic payload.

| # | Stage | Implementation | Evidence |
| --- | --- | --- | --- |
| 1 | Authenticated webhook | REAL signature verification + REAL ingestion | `resumes exactly the bound wait from a signed webhook` |
| 2 | Message persisted | REAL PostgreSQL | same suite |
| 3 | Private attachment | FIXTURE rows + FAKE storage | `document-processing` fixtures |
| 4 | Document admission | REAL service/repository; FAKE source storage | `admits an owned attachment and replays...` |
| 5 | Processing | FAKE native extractor / OCR | `extracts a text PDF with page provenance`, `runs OCR only through a fake adapter` |
| 6 | DocumentProcessingResult | REAL persistence | same |
| 7 | Structured extraction | FAKE provider | `persists validated fields with verified page evidence` |
| 8 | Validation and evidence | REAL deterministic validator | same |
| 9 | Create QuotationCase | REAL service/repository | `creates an owned case...` |
| 10 | Link document | REAL, composite FKs | `links only an owned, succeeded extraction of the same schema` |
| 11 | Consolidation | REAL pure function | readiness / consolidation units |
| 12 | Readiness | REAL deterministic decision | `reaches ready_for_quotation only through the deterministic decision` |
| 13 | Authorized workflow | REAL engine | `links the case to the execution without absorbing it` |
| 14 | WorkflowWait | REAL durable wait | `reads the case, waits, resumes once...` |
| 15 | Resume | REAL manual `recordEvent` in the quotation graph; REAL signed inbound resume in the inbound suite | as listed |
| 16 | Additional data validation | REAL | quotation workflow field update |
| 17 | Quotation request | REAL service; FAKE adapter | `reuses one logical request and one result` |
| 18 | Durable result | REAL PostgreSQL | same |
| 19 | Authorized read | REAL tenant-scoped read | `hides it from another tenant` |

## 3. Reference-case variants

| Variant | Evidence | Level |
| --- | --- | --- |
| A. Complete information | readiness unit + case readiness test | DIRECT |
| B. Missing information, manual resume | `reads the case, waits, resumes once...` | DIRECT (quotation graph) |
| C. Missing information, authenticated inbound resume | `inbound-workflow-resume` suites | PARTIAL (generic wait, not the quotation graph) |
| D. Ambiguous catalogue | readiness unit | DIRECT |
| E. Semantically incorrect text evidence | `never treats a real textual citation as semantic proof` | DIRECT |
| F. Concurrent human confirmation | `serializes two concurrent confirmations and preserves the original value` | DIRECT |
| G. Private use not confirmed | readiness unit | DIRECT |
| H. Mandatory invoice value absent | readiness unit | DIRECT |
| I. Undeclared adaptations | readiness unit | DIRECT |
| J. Handover during execution | `stops an admitted execution when a human takes control before the effect`; `contains the event while a human owns the conversation` | DIRECT |
| K. Principal revoked | `revokes the wait when the original principal loses authority`; `revokes work when the admitted membership loses authority` | DIRECT |
| L. Deadline exhausted, case preserved | `expires the deadline and never revives a terminal job`; quotation timeout -> uncertain | PARTIAL (no dedicated case-preservation test) |
| M. New authorized execution on an existing case | policy documented; no scheduler | PARTIAL |
| N. Simulated commercial rejection | fake adapter unit | DIRECT |
| O. Uncertain result | `never resends an uncertain request`; `turns an adapter timeout into uncertain` | DIRECT |
| P. Two independent tenants | case/tenant isolation tests in all three layers | DIRECT |

`PARTIAL` means adjacent evidence exists but the exact scenario was not built
in this phase. None is reported as DIRECT.

## 4. Non-claims

- This is **not** real PDF parsing, OCR, AI extraction or commercial quotation.
- The fake adapter's output is always labelled simulated.
- The inbound resume evidence is for a generic workflow wait; the quotation
  graph resumes manually in its own suite.
- No real multicotizador requirement is invented from these synthetic rules.
