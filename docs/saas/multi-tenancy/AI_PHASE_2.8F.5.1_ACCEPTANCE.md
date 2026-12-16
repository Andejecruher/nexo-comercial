# Phase 2.8F.5.1 Acceptance (2026-12-15)

**Scope:** isolated native PDF extraction and mandatory document budget
enforcement. OCR, rasterization and Phase 2.8F.5.2 were not started.

**Branch:** `develop` (no commit, push, merge, reset, rebase or deployment).

---

## 1. Delivered

| Area | Evidence |
| --- | --- |
| Dependency | `pdfjs-dist@6.5.438` exact, integrity matched, Apache-2.0, no install scripts |
| Sandbox | Bubblewrap Tier 1 + rlimits + systemd cgroup scope when delegated |
| Parser | pinned PDF.js in a separate ESM child, hardened options |
| IPC | closed length-prefixed protocol, parent-side validation |
| Adapter | `SandboxedNativePdfExtractor` implements the existing port, default-off |
| Budget | `DocumentBudgetGuard` reserves `document_pages` before the parser and settles after |
| Corpus | 15 reproducible synthetic PDF shapes, 17 tests |
| Isolation | 12 real-process tests |
| PostgreSQL | 8 budget tests including a real sandbox end-to-end run |
| Migration | **none** (schema 105 unchanged; existing budget tables were sufficient) |

## 2. Regression

| Suite | Result |
| --- | --- |
| Prisma validate/generate | pass (schema unchanged, 105 migrations) |
| Backend typecheck | pass |
| Backend test typecheck | pass |
| Backend lint (changed files) | pass |
| Backend build | pass (child `.mjs` copied to `dist`) |
| Backend unit suite | **236 suites passed, 2 skipped; 2443 passed, 3 skipped** (baseline 2414 → +29 new tests, no regression) |
| PostgreSQL suite | **94/95 suites, 1135 passed, 1 skipped, 1 failed**; the only failure was the multiprocess invalidation latency sample (p95 121 s) while a build ran concurrently. Isolated rerun without competing load: **passed, p95 1477 ms < 5000 ms**. No functional suite failed. |
| Frontend suite | **111 files, 674 passed** (baseline 674) |
| Frontend typecheck/build | pass |
| Sandbox real-process tests | 12/12 |
| Synthetic corpus | 17/17 |

RB-INV is not closed by one green run: the latency sample is a local measurement
and the invalidation boundary keeps its existing evidence requirements.

## 3. Verdicts

| # | Area | Verdict |
| --- | --- | --- |
| A | Dependencies and compatibility | **APPROVED WITH EXPLICIT CONDITIONS** — exact pin, integrity and license verified; Node engine range is incompatible with the `node:20-alpine` backend image, so the parser must run in a separate compatible document runtime; OSV empty is not proof; canvas is not used. |
| B | Real native PDF extraction | **APPROVED** for the synthetic, default-off scope: real PDF.js extraction with per-page evidence, no fixtures for positive text. |
| C | Content security | **APPROVED WITH EXPLICIT CONDITIONS** — existing inspector unchanged and not relaxed; parser disables eval, streaming, fetch, system fonts and rendering; PDF.js is not claimed as a complete sanitizer; object-stream relaxation still needs its own decision. |
| D | Effective local isolation | **APPROVED WITH EXPLICIT CONDITIONS (Tier 1 only)**; production isolation is **BLOCKED BY INSUFFICIENT EVIDENCE** until Tier 2 exists. Local tests never approve production isolation. |
| E | Document budget enforcement | **APPROVED WITH EXPLICIT CONDITIONS** — one enforced consumer; RB-LIMITS and D-REC remain open; no production policy is created. |
| F | Ownership, fencing and recovery | **APPROVED WITH EXPLICIT CONDITIONS** — existing ownership/lease/attempt-token fencing reused and revalidated; end-to-end test passed; no double settlement. |
| G | Extraction quality on the synthetic corpus | **APPROVED WITH EXPLICIT CONDITIONS** — 17/17; synthetic only; reading order, tables, ligatures and CID fonts remain documented limitations. |
| H | Integral regression | **APPROVED WITH EXPLICIT CONDITIONS** — see §2. |
| I | Readiness for F.5.2 | **APPROVED WITH EXPLICIT CONDITIONS** — OCR engine choice, rasterization/canvas decision, object streams and Tier 2 runtime must be decided there. |
| J | Commercial authorization | **BLOCKED** — no tenant, grant, real provider, OCR, real document or commercial operation is enabled; RB-LIMITS, D-REC, RB-IDENTITY, RB-INV, RB-CAPACITY, D-REVIEW and D-RET remain open. |

## 4. Explicit conditions

1. The parser is never loaded by the API process; a Node `>=22.13` document
   runtime is required.
2. Production deployment needs Tier 2 isolation (container per job, no network,
   read-only root, dropped capabilities, seccomp, cgroup limits, no service
   account token).
3. A tenant needs an explicit `document.process` / `document_pages` policy;
   otherwise processing is blocked.
4. OCR stays unavailable until F.5.2.
5. No real customer document may be used until the production runtime and the
   remaining blockers are approved.

## 5. Non-claims

- No production isolation approval from local Tier 1 tests.
- No RB-LIMITS closure from one enforced consumer.
- No OCR, AI provider, multicotizador or commercial operation.
- No extraction accuracy claim on real documents.
