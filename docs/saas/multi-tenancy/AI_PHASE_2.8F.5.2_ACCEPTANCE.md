# Phase 2.8F.5.2 Acceptance (2026-12-15)

**Scope:** isolated local OCR, PDF rasterization and budget enforcement for
scanned, mixed and admitted-image documents, reusing the F.5.1 sandbox, document
pipeline and budget authority. Phase 2.8F.5.3 was not started.

**Repository:** `Andejecruher/nexo-comercial`, branch `develop` (no commit, push,
merge, reset, rebase or deployment).

**Last migration:** `00000000000106_document_ocr_budget_operation`.

---

## 1. Baseline (measured in this working tree)

| Item | Baseline (F.5.1 prompt) | Effective now |
| --- | --- | --- |
| Prisma models | 111 | **111** (unchanged) |
| Prisma enums | 82 | **82** (unchanged) |
| Migration directories | 106 (last 105) | **107** (last 106) |
| Backend unit tests | 2443 passed, 3 skipped | **2507 passed, 3 skipped** (+64) |
| PostgreSQL tests | 1135 passed, 1 failed, 1 skipped | **1147 passed, 1 skipped** |
| Frontend tests | 674 passed | **674 passed** |

The existing uncommitted 2.8E/2.8F change set was preserved; nothing was
reverted, stashed or committed.

## 2. Validation gate of F.5.1 (before implementing)

| # | Check | Evidence | Verdict |
| --- | --- | --- | --- |
| 1 | Inventory and Git state | 111/82/106, last 105, branch `develop`, working tree preserved | PASS |
| 2 | Full PostgreSQL suite | **95/95 suites, 1136 passed, 1 skipped**, exit 0 (366 s) | PASS |
| 3 | Tier 1 isolation | `document-sandbox.supervisor.test.ts` real processes | PASS |
| 4 | Native PDF corpus | 17/17 | PASS |
| 5 | Document budget enforcement | `document-processing.postgres.test.ts` 23/23 | PASS |
| 6 | Cancellation, revocation, fencing, recovery | existing document PostgreSQL scenarios | PASS |
| 7 | Real extractor cannot run without a guard | `requiresBudget` + worker refusal test | PASS |
| 8 | Uncertain holds are not released | extraction path never uses `uncertain`; interrupted parser is conservatively settled | PASS |

RB-INV is **not** closed by one green run: the latency sample is a local
measurement and keeps its existing evidence requirements.

## 3. Dependencies

| Item | Decision |
| --- | --- |
| Tesseract native | **5.5.0**, contained OS package. 5.5.5 is source-only upstream and absent from this OS repository; the deviation was explicitly authorized by the project owner. Pinned in code; the parent rejects another version. |
| `@napi-rs/canvas` | **1.2.1** (MIT), authorized for rasterization only, declared dependency, used only inside the sandbox. |
| `pdfjs-dist` | **6.5.438** reused unchanged. |
| `tessdata_fast` | `spa`/`eng` at commit `8741641`, SHA-256 pinned. |
| `tesseract.js` | **not installed**. |
| Runtime assembly | `prepare-document-ocr-runtime.mjs`, build-time only, every artifact verified by size and SHA-256. |

No existing dependency was updated indiscriminately. The only lockfile change is
the direct `@napi-rs/canvas@1.2.1` importer entry (already present transitively as
PDF.js's optional peer).

## 4. Regression

| Suite | Result |
| --- | --- |
| Prisma validate/generate | pass (schema unchanged) |
| Migration fresh | applied by the disposable PostgreSQL harness (107 migrations) |
| Migration upgrade 105 → 106 | `document-ocr-budget-upgrade.postgres.test.ts` **3/3** |
| Backend typecheck | pass |
| Backend test typecheck | pass |
| Backend lint | pass (0 errors, 3 pre-existing warnings) |
| Backend build | pass (both `.mjs` children copied to `dist`) |
| Backend unit suite | **240 suites passed, 2 skipped; 2507 passed, 3 skipped**, exit 0 |
| PostgreSQL suite | **96/96 suites; 1147 passed, 1 skipped**, exit 0 (534 s) |
| Frontend suite | **111 files, 674 passed** |
| Frontend typecheck | pass |
| Frontend build | pass |
| Sandbox real-process (F.5.1) | 12/12 |
| Sandbox real-process (OCR) | 13/13 (`document-ocr-sandbox.test.ts`) |
| Native PDF corpus | 17/17 |
| OCR synthetic corpus | 10/10 |
| Hybrid extraction unit | 13/13 |
| OCR protocol adversarial | 28/28 |
| Document PostgreSQL (native + OCR) | 31/31 |

PostgreSQL ran without a concurrent frontend suite, build, lint or typecheck.

## 5. Verdicts

Legend: **APPROVED** · **APPROVED WITH EXPLICIT CONDITIONS** · **CHANGES
REQUIRED** · **BLOCKED BY INSUFFICIENT EVIDENCE**.

| # | Axis | Verdict |
| --- | --- | --- |
| A | Dependencies and OCR runtime | **APPROVED WITH EXPLICIT CONDITIONS** — 5.5.0 authorized deviation, all artifacts hash-pinned, canvas 1.2.1 compatible with PDF.js 6.5.438; condition: track Tesseract CVEs through distro advisories and pin the production image by digest. An empty OSV result is not proof. |
| B | Secure rasterization | **APPROVED WITH EXPLICIT CONDITIONS** — DPI/pixel/dimension caps before allocation, explicit recorded DPI reduction, oversized pages rejected, images never leave the sandbox. |
| C | Real local OCR | **APPROVED** for the synthetic, default-off scope: real Tesseract inside the real sandbox, no fixture used as positive OCR evidence. |
| D | Hybrid native-first extraction | **APPROVED WITH EXPLICIT CONDITIONS** — deterministic page classes, no silent replacement, one OCR call per page, explicit partial flags. The classifier is a heuristic and cannot detect mojibake or judge short-but-meaningful pages. |
| E | Effective isolation | **APPROVED WITH EXPLICIT CONDITIONS (Tier 1 only)**; production isolation is **BLOCKED BY INSUFFICIENT EVIDENCE** until Tier 2 exists. Local tests never approve production isolation. |
| F | Budget enforcement | **APPROVED WITH EXPLICIT CONDITIONS** — separate `document.ocr` operation on `document_pages`; two enforced document consumers; RB-LIMITS and D-REC remain open; no production policy. |
| G | Ownership, fencing and recovery | **APPROVED WITH EXPLICIT CONDITIONS** — the existing lease/attempt-token fence is reused; the OCR hold shares the durable attempt identity. Direct OCR-specific stale-worker negative test is not separate from the shared document fencing tests. |
| H | Quality on the synthetic corpus | **APPROVED WITH EXPLICIT CONDITIONS** — clean pages within predeclared CER/WER thresholds; degraded pages contained only; no real-document accuracy claim. |
| I | Integral regression | **APPROVED WITH EXPLICIT CONDITIONS** — see §4; RB-INV is not closed by one run. |
| J | Readiness for F.5.3 | **APPROVED WITH EXPLICIT CONDITIONS** — object streams, Tier 2 runtime, Secret Manager IAM and provider approvals remain pending. |
| K | Commercial authorization | **BLOCKED** — no tenant, grant, real provider, real document or commercial operation is enabled; RB-LIMITS, D-REC, RB-IDENTITY, RB-INV, RB-CAPACITY, D-REVIEW and D-RET remain open. |

## 6. Explicit conditions

1. Production needs Tier 2 isolation (container per job, no network, read-only
   root, dropped capabilities, seccomp, cgroup limits, no service-account token).
2. Tesseract is an OS package: its vulnerabilities must be tracked and the
   production image pinned by digest; the sandbox bounds reach, not correctness.
3. A tenant needs active `document.process` **and** `document.ocr` policies for
   the corresponding stages; otherwise those stages are blocked.
4. Object streams stay blocked until a separate structural/security decision.
5. No real customer document until the production runtime and remaining
   blockers are approved.
6. Structured extraction from a partial document remains an open contract
   question; it was not silently changed in another domain.

## 7. Non-claims

- No production isolation approval from local Tier 1 tests.
- No OCR accuracy claim on real documents.
- No RB-LIMITS closure from two enforced consumers.
- No provider, AI, multicotizador or commercial operation.
- No remote OCR and no Document AI for private documents.
- No forensic erasure claim.
