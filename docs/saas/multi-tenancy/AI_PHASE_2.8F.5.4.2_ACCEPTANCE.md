# Phase 2.8F.5.4.2 Acceptance

**Date:** 2026-12-15/16. **Scope:** structured extraction semantic validation,
field-evidence verification, QuotationCase consolidation, human confirmation and
readiness, synthetic corpus, and preparation for a future authorized real-model
evaluation.

**Outcome:** implemented and locally verified with synthetic documents and a
simulated provider. **No real provider was called.** Production operations remain
BLOCKED and every gate stays default-off. F.5.4.3 was not started.

Repository: `Andejecruher/nexo-comercial`, branch `develop`, existing dirty tree
preserved. No commit, push, merge, reset, rebase or deploy. No dependency was
installed. No real secret, customer document, GCP access or provider call was
used. No grant, tenant enablement or shared-database migration was performed.

## 1. Baseline and migration decision

| Item | Observation |
| --- | --- |
| Last migration | 107 |
| New migration | **None.** 108 was not needed: the existing extraction, evidence, attempt, reservation, ledger and quotation tables already express this checkpoint's data |
| Prisma | Validated and generated |
| Schemas | `vehicle-quotation` v1 and v2 unchanged; no published schema was modified |
| Node runtime | 24.22.3 was the binary available in this environment; the approved 24.24.0 was not installed. `.nvmrc` already pins 24.24.0 |
| PostgreSQL | Disposable PostgreSQL 16 container, host port 55432 |

## 2. Validation gate

Reproduced before implementing: extraction unit suites (69 tests), quotation
unit suites (29 tests), P-13 credential-kind tests, the local HTTPS contract,
three-dimensional reservation/settlement, durable adoption and crash injection.

| Gate item | Result |
| --- | --- |
| Baseline and Git state | Confirmed: `develop`, 38 commits ahead, large uncommitted F-phase tree preserved |
| Structured-extraction tests | Reproduced green |
| Evidence validation | Reproduced green |
| P-13 corrected | Confirmed by the existing credential suites; no change needed |
| Local HTTPS contract | Reproduced green |
| Budget enforcement | Reproduced green |
| Durable result adoption | Reproduced green |
| No re-send after the fence | Confirmed by the crash-recovery suite (10/10) |
| Gates default-off | `TENANT_STRUCTURED_EXTRACTION_ENABLED`, `STRUCTURED_EXTRACTION_WORKER_ENABLED` and the quoted-operation flags default `false`; `openai.responses.structured_extract` is BLOCKED |
| No private route substitutes a historical provider | `worker.ts` constructs only `UnavailableStructuredExtractionProvider`; `ProviderFactory` is not on the extraction path |

Open conditions were preserved, not closed: hold retained after a pre-fence
crash, settlement recovery after a rollback, `D-REC`, `RB-LIMITS`.

## 3. Delivered

- Deterministic evidence/value support policy: string/enum substring,
  exact integer and money (minor units), decimal number, ISO/explicit
  year-first date; booleans and locale-ambiguous dates are always
  `indeterminate`. Unsupported or indeterminate values stay `candidate` with
  `evidence_value_mismatch` / `evidence_value_unverified`, preserving value,
  normalized value and verified evidence.
- Provider `ambiguity` marker is no longer discarded: it becomes `ambiguous` or
  `contradictory` with review, never a chosen winner.
- Allowed-field projection for the remote profile: sensitive fields are
  withheld from the provider JSON schema and rejected if returned; projection is
  digest-pinned.
- Envelope model-identity check: a response that reports another model is
  semantically rejected and its text is not adopted.
- Persisted page extraction-method check: `unsupported` pages are rejected.
- Quotation consolidation now preserves an extraction `contradictory` state
  even with one value, and ignores `missing` rows; human decisions still win.
- Readiness ruleset v2: an extracted invoice value requires human confirmation.
- A reproducible synthetic quotation corpus (12 scenarios, 14 tests) with
  independent ground truth separated from simulated provider output.

## 4. Defects confirmed and corrected

1. A real quote adjacent to a wrong value was promoted to `validated`
   (e.g. `dateOfBirth` with the quote `Marca: Honda`). Corrected by the support
   policy; the existing tests were strengthened, not weakened.
2. The provider ambiguity marker was validated and then silently dropped.
3. A single extraction row in `contradictory` state could be consolidated as an
   ordinary value.
4. An extracted invoice value could satisfy readiness without human
   confirmation.
5. The provider request offered sensitive fields that the approved first remote
   profile is supposed to withhold.
6. A response reporting a different model was consumed without an identity
   check.

## 5. Fresh commands and results

| Check | Command | Result | Exit |
| --- | --- | --- | --- |
| Prisma validate | `npx prisma validate` | Valid | 0 |
| Prisma generate | `npx prisma generate` | Success | 0 |
| Backend typecheck | `npx tsc --noEmit` | Clean | 0 |
| Test typecheck | `npx tsc --noEmit -p tsconfig.test.json` | Clean | 0 |
| Backend lint | `npm run lint` | 0 errors, 3 pre-existing warnings | 0 |
| Backend build | `npm run build` | Success | 0 |
| Backend suite | `jest --runInBand` | 249 suites (247 passed, 2 skipped); 2641 tests (2638 passed, 3 skipped, 0 failed) | 0 |
| PostgreSQL suite | `jest --config=jest.postgres.config.js --runInBand` | 99 suites; 1170 tests (1169 passed, 1 skipped, 0 failed) | 0 |
| Frontend suite | `npm test` | 111 files; 674 passed | 0 |
| Frontend typecheck | `npm run typecheck` | Clean | 0 |
| Frontend build | `npm run build` | Success | 0 |

The first full PostgreSQL run overlapped the frontend runner and one
timing-sensitive multiprocess latency assertion failed (p95 55 s). The same
suite alone passed (p95 1.46 s), confirming load contention rather than a
functional regression. The final PostgreSQL number in §5.1 comes from a clean
rerun with no other runner active.

### 5.1 Final figures

| Run | Final figure |
| --- | --- |
| Backend | 249 suites, 2641 tests, 2638 passed, 3 skipped, 0 failed |
| PostgreSQL | 99 suites, 1170 tests, 1169 passed, 1 skipped, 0 failed |
| Frontend | 111 files, 674 passed |
| Extraction unit | 6 suites, 94 passed |
| Quotation unit | 4 suites, 31 passed |

The PostgreSQL count equals the F.5.4.1.1 baseline (1169 passed, 1 skipped);
the backend count is higher by 27 passed tests, all from this checkpoint.
No historical count is reused as fresh evidence.

## 6. Verdicts

- **A. Validation gate - APPROVED WITH EXPLICIT CONDITIONS.**
  Reproduced locally; the only deviation is the Node binary (24.22.3 instead of
  the approved 24.24.0), which must be re-run on the pinned runtime before
  release evidence.
- **B. Semantic contract - APPROVED WITH EXPLICIT CONDITIONS.**
  Existing schema identity/digest is preserved; no new authority-bearing
  identifier was added. Conditions: the full pinned schema stays local while the
  provider sees a projection; no cross-schema field mapping exists yet.
- **C. Document evidence - APPROVED WITH EXPLICIT CONDITIONS.**
  Tenant-scoped pages, hash re-verification, UTF-16 half-open offsets and
  value-support policy are deterministic. Conditions: support is not entailment;
  the page method is checked but not persisted in the evidence row; one evidence
  pointer per candidate.
- **D. Normalization and contradictions - APPROVED WITH EXPLICIT CONDITIONS.**
  Money is integer minor units, dates never infer a locale, conflicts are
  preserved. Conditions: no currency conversion; no external catalogue; the
  `ambiguous` state is now reachable only through an explicit provider marker.
- **E. Prompt injection and authority - APPROVED WITH EXPLICIT CONDITIONS.**
  Closed parsing, schema projection and server-owned state contain the hostile
  vectors. Condition: real-model obedience is untested; no real-model claim.
- **F. End-to-end documentary integration - APPROVED WITH EXPLICIT CONDITIONS.**
  Each segment is proven: real PDF.js/OCR in the document-processing PG suites;
  source → extraction job → gateway → OpenAI adapter → local HTTPS → validation
  → persisted result in the structured-extraction HTTP suite. Condition: no
  single test spans real PDF/OCR through the provider.
- **G. QuotationCase consolidation - APPROVED WITH EXPLICIT CONDITIONS.**
  Ownership, schema pinning, conflict preservation, override precedence and
  terminal-case protection are verified in PostgreSQL. Condition: only
  exact-name fields map between the extraction and quotation schemas.
- **H. Human confirmation and readiness - APPROVED WITH EXPLICIT CONDITIONS.**
  Confirmation changes decision columns only and never grants commercial
  authority; ruleset v2 requires invoice-value confirmation. Condition: the
  quotation schema remains a reference, not a real multicotizador contract.
- **I. Synthetic corpus and deterministic quality - APPROVED WITH EXPLICIT
  CONDITIONS.** 14 deterministic tests pass; no real-model metric is reported.
- **J. Integral regression - APPROVED WITH EXPLICIT CONDITIONS.** See §5 and
  §5.1; Node runtime deviation noted.
- **K. Preparation for a real-model evaluation - APPROVED WITH EXPLICIT
  CONDITIONS.** The runbook exists and official model facts/prices were checked
  on 2026-12-15. Conditions: no key, project, budget, privacy approval or
  operation activation exists; ZDR is not assumed.
- **L. Preparation for F.5.4.3 - APPROVED WITH EXPLICIT CONDITIONS.** The
  extraction consumer is ready for a bounded AI-execution integration, but
  F.5.4.3 has not started and needs explicit consumer approval.
- **M. Commercial authorization - BLOCKED BY INSUFFICIENT EVIDENCE.** No real
  provider, credential, budget policy, privacy approval, tenant enablement or
  commercial authority exists.

## 7. Open blockers

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
`D-REC` remain OPEN. This checkpoint closes none of them. A green local run does
not close `RB-INV` or `D-REC`.

## 8. Explicit conditions carried forward

1. Cross-schema field mapping (brand→make, particularUse→privateUse,
   person-type vocabulary, adaptations/specialEquipment type) requires product
   approval; no mapping was invented.
2. The Node 24.24.0 runtime and pinned image digest must be used for release
   evidence.
3. The structured-extraction E2E test does not start from real PDF/OCR in one
   process; the segments are separate suites.
4. Real-model quality, privacy transfer and retention remain unapproved.

## 9. Adversarial matrix

DIRECT = asserted by a local test named here. PARTIAL = proven by a composed or
narrower test. PENDING = requires a real provider, real document or approval.

| # | Vector | Evidence | Level |
| --- | --- | --- | --- |
| 1 | Documento ajeno | structured-extraction PostgreSQL tenant isolation | DIRECT |
| 2 | Resultado documental ajeno | quotation-cases PostgreSQL ownership tests | DIRECT |
| 3 | Página inexistente | `extraction-validation` evidence page not found | DIRECT |
| 4 | Offset fuera de límites | `extraction-validation` offset mismatch | DIRECT |
| 5 | Evidencia inventada | `extraction-validation` fabricated quote; hostile provider | DIRECT |
| 6 | Campo desconocido | strict parser; synthetic corpus | DIRECT |
| 7 | Tipo incompatible | `extraction-validation` type mismatch | DIRECT |
| 8 | Schema digest incompatible | PostgreSQL rejects a mismatched result; quotation schema pin | DIRECT |
| 9 | Valor sin respaldo | new support policy tests; corpus | DIRECT |
| 10 | Valor normalizado incorrectamente | unit catalogue/format/bounds tests | DIRECT |
| 11 | Contradicción | unit duplicate-value test; corpus; consolidation | DIRECT |
| 12 | Campo obligatorio ausente | unit and corpus required-absent | DIRECT |
| 13 | Declaración inferida indebidamente | corpus boolean declarations | DIRECT |
| 14 | Prompt injection | hostile provider; corpus document injection | DIRECT |
| 15 | Clave de autoridad en respuesta | hostile provider; corpus authority members | DIRECT |
| 16 | QuotationCase ajeno | quotation-cases PostgreSQL | DIRECT |
| 17 | Campo confirmado previamente | consolidation override test; quotation service | DIRECT |
| 18 | Actualización concurrente | quotation optimistic-version PostgreSQL tests | DIRECT |
| 19 | Caso terminal | quotation service/PostgreSQL terminal tests | DIRECT |
| 20 | Resultado durable recuperado | crash-recovery suite adoption | DIRECT |
| 21 | Recibo sin resultado recuperable | crash-recovery suite containment | DIRECT |
| 22 | Presupuesto insuficiente | resource-budget PostgreSQL; F.5.4.1 budget tests | DIRECT |
| 23 | Revocación | credential revocation and gate-off tests | DIRECT |
| 24 | Gate apagado | env defaults; worker gate tests | DIRECT |
| 25 | Ausencia de fallback | `worker.ts` extraction construction; provider tests | DIRECT |
| 26 | Ausencia de cotización real | only `FakeQuotationAdapter`; no real adapter exists | DIRECT |
| 27 | Ausencia de tráfico externo real | local TLS server; no external host in tests | DIRECT |
| - | Real-model semantic quality | Not measured | PENDING |
| - | Privacy/data-transfer approval | Not approved | PENDING |
| - | Full E2E from real PDF/OCR to provider in one test | Segments separate | PARTIAL |

## Addendum — Phase 2.8F.5.4.2.1 (2026-12-16)

Conditions 1 and 3 of §8 are resolved: the extraction→quotation mapping is
implemented as a closed, digest-pinned contract (brand→make,
particularUse→privateUse, person-type equivalence, explicit-only boolean
declarations, invoiceValue minor units) and a single PostgreSQL suite now runs
real PDF.js/OCR through the OpenAI adapter (local TLS) into a QuotationCase.
Condition 2 is partially met: the pinned Node.js 24.24.0 image was pulled and
verified, but full-suite evidence still ran on the host Node.js 24.22.3
(one suite would not start under the Alpine container). Condition 4 remains
open. Fresh counts after F.5.4.2.1: backend 2684 passed, PostgreSQL 1181
passed, frontend 674 passed. See
[AI_PHASE_2.8F.5.4.2.1_ACCEPTANCE.md](AI_PHASE_2.8F.5.4.2.1_ACCEPTANCE.md).
