# Phase 2.8F.5.4.2.1 Acceptance — Schema Alignment & End-to-End Integration Closure

**Date:** 2026-12-16. **Scope:** versioned extraction→quotation schema mapping,
effective data-minimization verification, evidence-integrity boundaries, and a
real end-to-end run (PDF.js/OCR → OpenAI adapter over local HTTPS →
QuotationCase). **F.5.4.3 was not started.**

**Outcome:** implemented and locally verified with synthetic documents, a
synthetic credential and a locally simulated provider. **No real provider,
document, secret, GCP resource or shared database was touched.** No commit,
push, merge, reset, rebase or deploy. No dependency installed. All gates remain
default-off; `openai.responses.structured_extract` remains BLOCKED.

## 1. Baseline and migration decision

| Item | Observation |
| --- | --- |
| Branch | `develop` (38 commits ahead of origin; pre-existing dirty tree preserved) |
| Last migration | 107. **No migration 108 was created**: the closed mapping registry lives in code and its contract identity is persisted in the existing append-only case event; no new model/enum was physically required |
| Prisma | `validate` and `generate` pass; schema inventory unchanged |
| Schemas | extraction `vehicle-quotation` v1/v2 and quotation `vehicle-quotation` v1 unchanged; no published schema modified |
| Host runtime (full regressions) | Node.js 24.22.3 (the binary installed on this host) |
| Approved runtime | Node.js 24.24.0, image `node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4` — pulled and verified (`v24.24.0`); the pin was not modified |
| PostgreSQL | Disposable PostgreSQL 16 databases per suite |

## 2. Validation gate

Reproduced before and after implementation: Prisma inventory, gate defaults
(all quoted operations default-off, catalogue entry BLOCKED), P-13
credential-kind enforcement, semantic validation, evidence verification,
QuotationCase consolidation, human confirmation, crash recovery (F.5.4.1.1
multiprocess suite re-run inside the full PostgreSQL regression), real PDF.js
and real local Tesseract runs.

Exact-runtime evidence: under the pinned 24.24.0 container image, 11 of the 12
extraction/quotation unit suites passed (162 tests); the local-contract suite
failed to *start* in the Alpine container with a jest-worker circular-JSON
serialization error (0 tests executed) while passing on the host. Full-suite
release evidence on the pinned runtime therefore remains an explicit
condition — a green host run does not close `RB-INV` by itself.

## 3. Delivered

1. **Versioned mapping contract** (`quotation-extraction.mapping.ts`):
   closed registry `vehicle-extraction-to-quotation` v1 for extraction
   `vehicle-quotation` v1/v2 → quotation `vehicle-quotation` v1 (digest
   `9c74b92e3e183a1aa6ece7f77965564778a077a2e21831c0de2c19417e8d3d70`).
   brand→make rename; identity mappings; `personType` closed equivalence
   (`fisica→individual`, `moral→company`, capped at `candidate`);
   `particularUse→privateUse` boolean rename capped below confirmed;
   explicit-declaration-only boolean conversion for
   `adaptations`/`specialEquipment` (never `Boolean(text)`, never
   adaptations→armored); `invoiceValue` integer minor units preserved with no
   invented currency. Unknown/false/absent declarations stay unresolved.
   See [mapping](AI_EXTRACTION_QUOTATION_SCHEMA_MAPPING.md).
2. **Service integration:** `QuotationService` accepts an extraction result
   either under the legacy exact schema pin or under a registered mapping
   contract (digests always verified), applies the mapping during
   consolidation without upgrading states or losing provenance, and persists
   the full mapping identity in the `document.linked` case event.
3. **Readiness fix:** an absent *optional* field no longer blocks as
   `FIELD_MISSING` (found by the E2E run via `version`); commercial rules for
   private use / declarations / invoice value still block independently.
4. **Minimization verification:** sentinels prove the full authorized page text
   (including sensitive-looking synthetic email and birth date) is sent
   verbatim; field projection limits output only. Real-document minimization
   is **not** demonstrated. See
   [minimization](AI_DOCUMENT_PROVIDER_INPUT_MINIMIZATION_VERIFICATION.md).
5. **Evidence boundaries:** 15 new unit tests pin UTF-16 offsets (including
   after supplementary-plane characters), accent sensitivity, rejection of
   fabricated/ambiguous/offset-mismatched/unsupported-page evidence, and that
   weak support is not entailment.
6. **Real E2E:** 12 PostgreSQL tests spanning real PDF.js, real Tesseract,
   the real OpenAI Responses adapter over local TLS, budget settlement,
   mapping, QuotationCase and readiness (native, scanned and mixed PDFs plus
   nine negative cases). See
   [integration report](AI_DOCUMENT_QUOTATION_END_TO_END_INTEGRATION_REPORT.md).

## 4. Fresh regression (after the last functional change)

Host Node.js 24.22.3 unless stated; PostgreSQL suites run alone (no concurrent
runner, per the F.5.4.2 contention lesson).

| Check | Result | Exit |
| --- | --- | --- |
| Prisma validate / generate | Valid / generated | 0 |
| Backend typecheck + test typecheck | Clean | 0 |
| Backend lint | 0 errors, 3 pre-existing warnings (`department.repository.ts`) | 0 |
| Backend build | Success | 0 |
| Backend unit suite | 249 suites passed, 2 skipped (251); 2684 passed, 3 skipped, 0 failed (330 s) | 0 |
| PostgreSQL suite (full) | 100 suites passed; 1181 passed, 1 skipped, 0 failed | 0 |
| Frontend suite | 111 files, 674 passed (30 s) | 0 |
| Frontend typecheck / build | Clean / success | 0 |
| Pinned-runtime container (24.24.0) | `node --version` = v24.24.0; extraction+quotation subset 11/12 suites (162 tests) — see §2 condition | 0/cond. |

Deltas vs the F.5.4.2 baseline are exactly this checkpoint's tests: backend
2638 → 2684 passed (+46: mapping 29, evidence integrity 15, readiness 2);
PostgreSQL 99 → 100 suites, 1169 → 1181 passed (+12 E2E); frontend unchanged at
674. No assertion was weakened; the readiness change adds blockers for missing
commercial declarations while removing only the spurious optional-field
`FIELD_MISSING`.

## 5. Verdicts

- **A. Approved runtime & Validation Gate — APPROVED WITH EXPLICIT CONDITIONS.**
  Pinned image verified at v24.24.0; full-suite host evidence is on 24.22.3 and
  one suite would not start under the Alpine container. Condition: full
  regression on the pinned runtime before release evidence.
- **B. Versioned mapping contract — APPROVED WITH EXPLICIT CONDITIONS.**
  Closed, digest-pinned, provenance-preserving. Condition: both schemas are
  synthetic references; the real multicotizador contract is unknown.
- **C. Semantic integrity & declarations — APPROVED WITH EXPLICIT CONDITIONS.**
  Mapping never upgrades state; interpreted values cap at `candidate`;
  `evidence_value_mismatch`/`evidence_value_unverified` fields are never
  laundered. Condition: substring support is not entailment.
- **D. Data minimization — BLOCKED BY INSUFFICIENT EVIDENCE** (for real
  documents). Sentinels prove page text is sent verbatim; projection is not
  redaction and no sufficient deterministic minimization for real documents is
  demonstrated. Synthetic-only evaluation may proceed under the runbook once
  separately authorized.
- **E. Document evidence — APPROVED WITH EXPLICIT CONDITIONS.** UTF-16 offsets,
  integrity and method checks are deterministic. Conditions: accent-sensitive
  matching, one evidence pointer per candidate, support ≠ meaning.
- **F. End-to-end integration (simulated provider) — APPROVED WITH EXPLICIT
  CONDITIONS.** Real PDF.js/OCR → adapter → HTTPS local → mapping →
  QuotationCase in single tests. Condition: provider is simulated; no
  real-model quality claim.
- **G. QuotationCase, confirmation & readiness — APPROVED WITH EXPLICIT
  CONDITIONS.** Invoice value and private-use declarations still need human
  confirmation; confirmed fields are never overwritten. Condition: reference
  schema only.
- **H. Budget & recovery — APPROVED WITH EXPLICIT CONDITIONS.** Multi-unit
  reservation, measured settlement, fencing and no re-dispatch verified.
  Conditions: orphan holds and post-settlement recovery from F.5.4.1.1 remain
  open (`D-REC`).
- **I. Integral regression — APPROVED WITH EXPLICIT CONDITIONS.** See §4;
  runtime condition in A.
- **J. Technical closure of F.5.4.2 — APPROVED WITH EXPLICIT CONDITIONS.** The
  documentary pipeline now closes functionally end-to-end with mapping,
  evidence and budget. Conditions B–I carry forward; none closes a commercial
  blocker.
- **K. Preparation for real-provider synthetic evaluation — APPROVED WITH
  EXPLICIT CONDITIONS.** Runbook updated (exact model, caps, metrics, stop
  criteria, `store:false`, pending authorizations). No key, project, budget or
  approval exists; the evaluation was not executed and ZDR is not assumed.
- **L. Preparation for F.5.4.3 — APPROVED WITH EXPLICIT CONDITIONS.** The
  consumer-side contract is ready; F.5.4.3 has not started and needs its own
  explicit approval.
- **M. Commercial authorization — BLOCKED BY INSUFFICIENT EVIDENCE.** No real
  provider, credential, budget policy, privacy/retention approval, tenant
  enablement or commercial authority exists.

## 6. Open blockers (unchanged)

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
`D-REC` remain OPEN. This checkpoint closes none of them.

## 7. Adversarial coverage (this checkpoint)

| Vector | Evidence | Level |
| --- | --- | --- |
| Foreign document / foreign result | E2E foreign-admission test; F.5.4.2 suites | DIRECT |
| Insufficient budget | E2E disabled-policy test: no dispatch, no holds | DIRECT |
| Sensitive field in provider output | Codec/provider suites (projection rejection) | DIRECT |
| Reported model mismatch | E2E model-mismatch test; adapter suite | DIRECT |
| Unsupported page / fabricated quote / wrong offset | Evidence-integrity unit suite; E2E offset test | DIRECT |
| Missing required field; mapping not recognized (digest) | Mapping unit suite; `QUOTATION_SCHEMA_INCOMPATIBLE` path | DIRECT |
| Undue inferred declaration (adaptations≠armored, uncertain text) | Mapping unit suite | DIRECT |
| Contradiction preserved | E2E duplicate-value test; consolidation suites | DIRECT |
| Previously confirmed field; terminal case | E2E cases | DIRECT |
| Post-consumption consolidation failure; replay; gate off | Crash-recovery suite (F.5.4.1.1, re-run); E2E replay/gate tests | DIRECT |
| Real-model quality; privacy transfer | Not evaluated | PENDING |

## 8. Conditions carried forward

1. Full regression on the pinned Node.js 24.24.0 runtime (host or CI image).
2. Real-document input minimization design + privacy/retention approval.
3. Real multicotizador contract, currency semantics.
4. Authorized synthetic real-model evaluation per the updated runbook.
5. F.5.4.3 requires separate explicit approval; not started.
