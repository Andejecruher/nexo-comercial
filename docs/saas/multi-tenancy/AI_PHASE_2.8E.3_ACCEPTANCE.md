# Phase 2.8E.3 Acceptance - Private Document Processing Pipeline

**Date:** 2026-12-14
**Repository:** `Andejecruher/nexo-comercial`, branch `develop`
**Reported baseline HEAD:** `d8bc1b2` (verified with `git rev-parse`)
**Scope:** document validation, native-text preparation, OCR adapter contract,
durable authorized processing and per-page evidence.

No commit, push, merge, reset, rebase or deployment was performed. No shared
database was migrated. No real customer document, credential, AI/OCR provider,
Meta call, WhatsApp send, tenant, bot, agent or workflow was enabled.

---

## 1. Inventory after migration 99

| Item | Before | After |
| --- | --- | --- |
| Prisma models | 82 | 85 |
| Enums | 54 | 56 |
| Migration directories | 99 | 100 |
| Last migration | 98 | 99 |

The working tree already contained the 2.8E.0-2.8E.2 changes; they were preserved.

---

## 2. Implemented

- Migration `00000000000099_private_document_processing`:
  `document_processing_jobs`, `document_processing_results`,
  `document_processing_pages`, two enums, composite tenant FKs, bounds,
  guard trigger, `document` work class, and `attachments(tenant_id,id)` anchor.
- `DocumentProcessingService`: authorized manual admission, idempotent replay,
  incompatible replay rejection, backpressure, status/result metadata/cancel.
- `AttachmentDocumentSourceReader`: row ownership chain, private namespace,
  hash and size verification before exposing bytes.
- `validateDocumentContent` + `inspectPdf`: MIME/magic/size/hash and bounded,
  non-executing PDF structure controls.
- Native and OCR adapter ports with honest `unavailable` production defaults and
  a deterministic fake OCR adapter for tests.
- `DocumentProcessingWorker` + repository: `SKIP LOCKED` claim, per-tenant
  advisory serialization, lease, attempt token, fencing, heartbeat, recovery,
  deadline, retry classification and cancellation.
- Tenant HTTP surface `/api/v1/tenant/documents/...`, OpenAPI contracts, worker
  wiring behind default-off gates, `document` fairness class.
- Six new documents and updates to the existing multi-tenancy registers.

**Not implemented:** real PDF text extraction, productive OCR, parser process
isolation, structured AI extraction, commercial classification, quotation.

---

## 3. Commands and results

| Command | Exit | Result |
| --- | --- | --- |
| `npx prisma validate` | 0 | valid |
| `npx prisma generate` | 0 | client generated |
| `npx tsc --noEmit` | 0 | pass |
| `npx tsc --noEmit -p tsconfig.test.json` | 0 | pass |
| `npm run lint` | 0 | 0 errors, 3 pre-existing warnings |
| `npm run build` | 0 | pass |
| `npm test` | 0 | 221 passed suites, 2201 passed, 3 skipped |
| `npm run test:postgres` | 0 | 83 passed suites, 993 passed, 1 skipped |
| `npm test` (frontend) | 0 | 111 files, 674 passed |
| `npm run typecheck` (frontend) | 0 | pass |
| `npm run build` (frontend) | 0 | pass |

Baselines were 2172 backend, 975 PostgreSQL and 674 frontend. The increase is
explained by 29 new document unit tests and 18 new document PostgreSQL tests.

Fresh schema: the disposable database in the document PostgreSQL suite ran
`prisma migrate deploy` from zero through migration 99.

Upgrade: `document-processing-upgrade.postgres.test.ts` applied migrations
through 98, created a private attachment, verified `document` was rejected by the
old catalogue, then deployed 99 and verified attachment preservation, the new
work class and the cross-tenant FK rejection.

---

## 4. Required scenario evidence

`DIRECT` = executable test asserts the property. `PARTIAL` = the property is
implemented but one boundary is not exercised. `PENDING` = no real engine or
operational control exists.

| # | Scenario | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Authorized admission | DIRECT (service) | admission test |
| 2 | Default-off | DIRECT | gate test |
| 3 | Missing consumer | DIRECT | gate test |
| 4 | Foreign attachment | DIRECT | opaque 404 test |
| 5 | Same tenant, wrong binding | DIRECT | foreign line test |
| 6 | Incompatible namespace | DIRECT | storage prefix test |
| 7 | Incorrect hash | DIRECT | hash test |
| 8 | Falsified MIME | DIRECT | MIME test |
| 9 | Oversized file | DIRECT | size test |
| 10 | Corrupt PDF | DIRECT | truncated test |
| 11 | Encrypted PDF | DIRECT | `/Encrypt` test |
| 12 | Excessive pages | DIRECT | 31-page test |
| 13 | Active content | DIRECT | JS/OpenAction test |
| 14 | External references | DIRECT | warning, never followed |
| 15 | Excessive text | DIRECT | normalizer cap test |
| 16 | Valid native PDF with authorized parser | PENDING | no parser authorized |
| 17 | Scanned PDF | DIRECT with fake OCR | OCR path test |
| 18 | Mixed PDF | DIRECT with fake OCR | page merge test |
| 19 | OCR fake | DIRECT | deterministic fake test |
| 20 | Timeout | DIRECT | hanging adapter bounded |
| 21 | Compatible replay | DIRECT | same job id |
| 22 | Incompatible replay | DIRECT | changed source -> 409 |
| 23 | Concurrent claim | DIRECT | two claims, one job |
| 24 | Crash | PARTIAL | lease expiry/recovery, not a real process kill |
| 25 | Fencing | DIRECT | stale token rejected |
| 26 | Late result | DIRECT | cancelled job |
| 27 | Cancellation | DIRECT | cancel test |
| 28 | Revocation | PARTIAL | authority revalidation code, not an HTTP revocation race |
| 29 | Deadline | DIRECT | expiry test |
| 30 | Result isolation | DIRECT | other tenant 404 |
| 31 | DTO privacy | DIRECT | no key/token/lease/text |
| 32 | Temporary cleanup | DIRECT by absence | pipeline creates no temp files |
| 33 | Hostile text | DIRECT for pipeline | text stored as data, fetch sentinel |
| 34 | No autonomous execution | DIRECT | no workflow/AI/message producer in worker |
| 35 | Fresh and upgrade | DIRECT | both migration tests |

Multiprocess parser isolation and distributed-worker crash tests are not counted
as passed: the in-process recall tests are real PostgreSQL concurrency but not a
multi-process kill test.

Inherited adversarial coverage remains **31 DIRECT + 1 PARTIAL (#18)**. The
document consumer for #18 (AI runtime reading this text) does not exist yet.

---

## 5. Verdicts

**A. Document ownership, admission and authorization: APPROVED WITH EXPLICIT
CONDITIONS.** Ownership is rebuilt from rows and physically enforced; both
permissions, `messaging_media`, the document gate and a declared consumer are
required; no grant was added. Conditions: the full HTTP middleware chain was
typechecked and wired but the document endpoints were not exercised end-to-end
over HTTP in this checkpoint; retention remains open.

**B. Content validation and file security: APPROVED WITH EXPLICIT CONDITIONS.**
MIME/magic/hash/size, namespace and non-executing PDF controls are implemented
and tested. Conditions: a real parser sandbox and resource limits are not
provisioned; no universal parser safety is claimed.

**C. Native extraction and OCR contract: BLOCKED BY INSUFFICIENT EVIDENCE.**
The adapter contract, page merge, caps and fake OCR are implemented, but no
authorized PDF parser or productive OCR engine exists. Native extraction was not
presented as working.

**D. Durable processing, recovery and fencing: APPROVED.** Exclusive claim,
lease, attempt token, stale-result rejection, recovery, deadline, cancellation
and terminal non-revival are directly tested against PostgreSQL.

**E. Privacy, adversarial security and regression: APPROVED WITH EXPLICIT
CONDITIONS.** DTO/log redaction, hostile-text containment and full regressions
pass. Conditions: `D-RET` retention, parser isolation and #18 AI consumption
remain open.

**F. Preparation for Phase 2.8E.4: APPROVED WITH EXPLICIT CONDITIONS.** The
versioned per-page result and untrusted-content boundary are ready. Conditions:
a parser/OCR decision and the field/schema contract.

**G. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.** All gates
are default-off. `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`,
`RB-WF-EVENTS`, `RB-WF-AUTONOMY`, `D-REVIEW`, `D-RET` and `D-REC` remain open.

---

## 6. Distinction of infrastructure

| Claim | Reality |
| --- | --- |
| Durable orchestration | Real PostgreSQL, tested |
| PDF validation | Real bounded structural inspection |
| PDF text extraction | **Not implemented** (no authorized parser) |
| OCR contract | Real port |
| OCR engine | **Fake only in tests; unavailable in production** |
| Parser isolation | **Not provisioned** |
| AI structured extraction | **Not started** |
