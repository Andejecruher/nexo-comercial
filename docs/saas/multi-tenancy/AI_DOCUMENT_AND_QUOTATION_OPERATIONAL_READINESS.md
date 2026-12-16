# Document and Quotation Operational Readiness (Phase 2.8E.6)

Scope: effective wiring, default-off gates, fail-closed behavior, backpressure,
invalidation and the parser/OCR decision record. No infrastructure is deployed
and no tenant is enabled.

## 1. Wiring inventory

| Surface | Where | State |
| --- | --- | --- |
| API routes (documents, extractions, quotations, messaging) | `backend/src/routes/index.ts` | Constructed; every gate default-off |
| Inbound event producer | `backend/src/services/workflows/inbound-workflow-event.producer.ts` | Gated by `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` (false) |
| Workflow runner consumer | `backend/src/worker.ts` | `WORKFLOW_EXECUTION_WORKER_ENABLED && TENANT_WORKFLOW_EXECUTION_ENABLED` |
| AI execution worker | `backend/src/worker.ts` | `AI_EXECUTION_WORKER_ENABLED && TENANT_PRIVATE_AI_EXECUTION_ENABLED` |
| Document worker | `backend/src/worker.ts` | `DOCUMENT_PROCESSING_WORKER_ENABLED && TENANT_DOCUMENT_PROCESSING_ENABLED` |
| Extraction worker | `backend/src/worker.ts` | `STRUCTURED_EXTRACTION_WORKER_ENABLED && TENANT_STRUCTURED_EXTRACTION_ENABLED` |
| Quotation request consumer | `backend/src/worker.ts` (added in 2.8E.6) | `QUOTATION_REQUEST_WORKER_ENABLED && TENANT_QUOTATION_CASES_ENABLED && QUOTATION_SIMULATED_ADAPTER_ENABLED` |
| Polling runtime | `backend/src/services/workflows/workflow-consumer-runtime.ts` | One interval per consumer; start idempotent; stop drains |
| Quotation recovery / expiry | `backend/src/worker.ts` consumer cycle | `expireDeadlines()` + `recoverExpired()` before `processNext` (added in 2.8E.6) |
| Outbox / inbox / media / delivery / campaigns | `backend/src/worker.ts` | Pre-existing, unchanged |

All consumers are registered in one `WorkflowConsumerRuntime`, which refuses to
start when a gate is on without a constructed consumer
(`WORKFLOW_CONSUMER_UNAVAILABLE`). Before 2.8E.6 the quotation worker was
declared by a flag but never constructed; the flag now matches a real consumer
and the runtime binding, covered by two unit tests.

## 2. Gates and defaults

| Gate | Default |
| --- | --- |
| `AI_EXECUTION_WORKER_ENABLED` | false |
| `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` | false |
| `TENANT_DOCUMENT_PROCESSING_ENABLED` | false |
| `DOCUMENT_PROCESSING_WORKER_ENABLED` | false |
| `TENANT_STRUCTURED_EXTRACTION_ENABLED` | false |
| `STRUCTURED_EXTRACTION_WORKER_ENABLED` | false |
| `TENANT_QUOTATION_CASES_ENABLED` | false |
| `QUOTATION_SIMULATED_ADAPTER_ENABLED` | false |
| `QUOTATION_REQUEST_WORKER_ENABLED` | false |

Every tenant capability (`messaging_read`, `messaging_inbound`, `messaging_media`,
`ai_execution`, `workflows_execution`, ...) defaults to false in the catalogue.
No capability row, grant, tenant, agent, bot or provider was enabled.

## 3. Fail-closed behavior

- Invalid configuration is rejected by the Zod env schema.
- A worker flag without its tenant gate logs a warning and constructs nothing.
- A gate without a constructed consumer is a startup configuration error.
- Missing parser, OCR, AI provider or multicotizador resolves to the honest
  `unavailable` adapter; jobs settle as `blocked`, never as fake success.
- Admission without a declared consumer returns 503
  `EXECUTION_CONSUMER_UNAVAILABLE`.

## 4. Backpressure and fairness

The closed work-class catalogue is `outbox`, `bulk`, `workflow`, `ai`,
`document` (`backend/src/services/concurrency/work-class.ts`), partitioned by
`(tenant_id, work_class)` in `tenant_work_scheduler` (migration 97).

- Document, extraction, workflow and AI work participate in the tenant cursor.
- Quotation requests are claimed from `quotation_requests` by a global
  `created_at` FIFO with `FOR UPDATE SKIP LOCKED`, a lease capped by the absolute
  deadline and attempt tokens. They do **not** use the tenant work cursor.
- Observed interference: a tenant with a large quotation backlog can delay
  another tenant's older requests (head-of-line). This is a fairness limitation,
  not a data-isolation defect; the request rows remain tenant-scoped.
- No universal starvation-freedom is claimed, and local tests do not prove
  production capacity (`RB-LIMITS`, `RB-CAPACITY`).

## 5. Invalidation

`RB-INV` remains open: authorization invalidation is convergent, not instant.
The authoritative document, extraction and quotation boundaries re-check
membership, permission, capability and gate on every operation, so a revoked
principal is denied even before the realtime invalidation propagates. Passing
tests do not close the historical latency issue, and this phase does not claim
they do.

## 6. Parser and OCR decision record

Consolidated from `AI_DOCUMENT_PARSER_AND_OCR_EVALUATION.md`. It is a
recommendation for approval, not an approval; nothing is installed.

| Item | Recommendation |
| --- | --- |
| Native text parser | `pdfjs-dist` (Mozilla PDF.js), exact pinned version |
| License | Apache-2.0 (verify at the pinned version) |
| Capabilities | Per-page text, encryption detection, no PDF content execution |
| Required flags | `isEvalSupported:false`, `stopAtErrors:true`, `disableAutoFetch:true`, `disableStream:true`, local fonts/CMaps |
| OCR | Self-hosted Tesseract (WASM or native), local language data, `cacheMethod:'none'` |
| Remote OCR / AI | Not authorized: private document content must not leave the boundary |
| Isolation | Separate child process/container: read-only root, no network namespace, non-root, no capabilities, cgroup CPU/memory/PIDs, wall-clock timeout, bytes over a pipe, empty environment |
| Native dependencies | Poppler/Tesseract only if the native variants are approved |
| Update strategy | Exact pin, review changelog and CVEs, re-run the synthetic corpus, never auto-upgrade |
| Required tests | Encrypted, corrupt, over-page, compressed, malicious, page provenance, determinism, memory/time bounds |

Preliminary file validation (magic bytes, structure inspection, size/page caps)
exists today. Structural security against a real parser is **not** demonstrated,
because no parser runs. Real extraction quality remains unproven.

## 7. Verdict

**APPROVED WITH EXPLICIT CONDITIONS** for the non-productive wiring: every gate
is default-off, a declared worker now matches a constructed consumer, and the
adapters are honestly unavailable. Conditions: parser/OCR/provider approval,
fairness review for quotation claiming, `RB-INV` closure, identity separation
and capacity evidence remain required before any rollout.
