# Phase 2.8E.4 Acceptance - Structured Document Extraction, Validation and Evidence

**Date:** 2026-12-14
**Repository:** `Andejecruher/nexo-comercial`, branch `develop`
**Scope:** structured extraction of an authorized document result, versioned
schemas, deterministic validation, per-field evidence, parser/OCR evaluation and
adversarial scenario #18.

No commit, push, merge, reset, rebase or deployment was performed. No shared
database was migrated. No real customer document, credential, AI provider, OCR
provider, Meta call, WhatsApp send, tenant, bot, agent, workflow or commercial
channel was enabled.

---

## 1. Inventory (verified, not assumed)

| Item | Before | After |
| --- | --- | --- |
| Prisma models | 85 | 89 |
| Enums | 56 | 58 |
| Migration directories | 100 | 101 |
| Last migration | 99 | 100 |

Command used: counts over `backend/prisma/schema.prisma` and
`backend/prisma/migrations/`. The working tree already contained the
2.8E.0-2.8E.3 changes; they were preserved.

---

## 2. Implemented

- Migration `00000000000100_structured_document_extraction`:
  `structured_extraction_jobs`, `structured_extraction_results`,
  `structured_extraction_fields`, `structured_extraction_field_evidence`, two
  enums, composite tenant FKs, admission/pin/evidence/state-machine triggers and
  a page ownership anchor.
- Pinned, versioned, closed schema registry with canonical digest, synthetic
  catalogs and two `vehicle-quotation` versions.
- Strict parsing of untrusted provider output; unknown members rejected.
- Evidence located in persisted page text; model offsets are checked, never
  trusted.
- Deterministic type/format/bounds/catalogue/dependency/duplicate validation.
- Decoupled provider port; deterministic and hostile fakes; honest
  `unavailable` production default.
- Durable extraction job: claim, lease, attempt token, fencing, heartbeat,
  deadline, recovery, cancellation, revocation, backpressure. Reuses the
  `document` work class; no new scheduler.
- Minimal tenant API: request, status, authorized result, cancel, confirm.
- Human field confirmation stored separately from the extracted value.
- Two extraction gates, both default-off. No new permission or capability.
- Seven new documents and updates to the multi-tenancy registers.

**Not implemented:** real AI provider, real PDF parser, productive OCR, parser
sandbox, complete quotation workflow, `WorkflowWait` integration, final business
fields/catalogues. Phase 2.8E.5 was not started.

---

## 3. Commands and results

| Command | Exit | Result | Duration |
| --- | --- | --- | --- |
| `npx prisma validate` | 0 | schema valid | - |
| `npx prisma generate` | 0 | client generated | - |
| `npx tsc --noEmit` | 0 | pass | - |
| `npx tsc --noEmit -p tsconfig.test.json` | 0 | pass | - |
| `npm run lint` | 0 | 0 errors, 3 pre-existing warnings | - |
| `npm run build` | 0 | pass | - |
| `npm test` | 0 | 223 suites passed (2 skipped), 2246 passed, 3 skipped | 281.6 s |
| `npm run test:postgres` | 1 | 84/85 suites passed, 1028 passed, 1 skipped, 1 failed | 317.3 s |
| rerun of the failed suite | 0 | 2 passed | 2.1 s |
| `npm test` (frontend) | 0 | 111 files, 674 passed | 36.5 s |
| `npm run typecheck` (frontend) | 0 | pass | - |
| `npm run build` (frontend) | 0 | pass | - |

Baselines: backend 2201, PostgreSQL 993, frontend 674.

The backend increase is exactly the 45 new extraction unit tests. The
PostgreSQL increase is the 32 structured-extraction tests plus 4 upgrade tests
(36), giving 1029 passing once the rerun is counted.

**On the one full-suite failure:** `authorization-invalidation.multiprocess`
asserts a commit-to-consumer p95 below 5000 ms. Under the full-suite load it
measured 6977 ms. The isolated rerun measured p95 1477 ms and passed. The
assertion was not weakened or skipped; this is a timing-sensitive flake, not an
E.4 regression. It is recorded rather than hidden.

Fresh schema: the PostgreSQL global setup applied every migration from zero
through migration 100 in a disposable database. Upgrade: the dedicated suite
stopped at 99, seeded a real document result and page, then deployed 100 and
asserted preservation and physical rejection.

---

## 4. Required scenario evidence

`DIRECT` = an executable test asserts the property. `PARTIAL` = implemented but
one boundary is not exercised. `PENDING` = no engine or operational control
exists.

| # | Guarantee | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Authorized admission | DIRECT | `structured-extraction.postgres.test.ts` |
| 2 | Default-off | DIRECT | gate test |
| 3 | Consumer unavailable | DIRECT | gate test |
| 4 | Foreign document/result | DIRECT | opaque 404 test |
| 5 | Foreign result | DIRECT | opaque 404 test |
| 6 | Foreign page | DIRECT | unit evidence + physical FK/trigger test |
| 7 | Incompatible source hash | DIRECT | tampered source test |
| 8 | Unknown schema | DIRECT | 422 test |
| 9 | Incompatible schema version | DIRECT | 422 test |
| 10 | Output outside schema | DIRECT | hostile `unknown_field`/`authority_fields` |
| 11 | Invented field | DIRECT | hostile `unknown_field` |
| 12 | Invented evidence | DIRECT | hostile `fabricated_evidence` |
| 13 | Invalid offset | DIRECT | hostile `invalid_offsets` |
| 14 | Missing field | DIRECT | missing state test |
| 15 | Ambiguous field | PARTIAL | ambiguous evidence rejected; no ambiguous catalogue value was seeded |
| 16 | Contradictory field | DIRECT | duplicate value + municipality/state tests |
| 17 | Unknown classification | DIRECT | contained as `unknown` |
| 18 | Deterministic validation | DIRECT | unit + PostgreSQL |
| 19 | Human confirmation | DIRECT | confirm tests |
| 20 | Compatible replay | DIRECT | same job id |
| 21 | Incompatible replay | DIRECT | 409 active conflict |
| 22 | Concurrent claim | DIRECT | two workers, one job |
| 23 | Crash | PARTIAL | lease expiry/recovery, not a SIGKILL |
| 24 | Fencing | DIRECT | stale token writes nothing |
| 25 | Revocation | DIRECT | suspended membership during run |
| 26 | Cancellation | DIRECT | cancel + late result |
| 27 | Deadline | DIRECT | past-deadline row failed |
| 28 | Late result | DIRECT | fenced after cancel |
| 29 | DTO privacy | DIRECT | allowlisted projection test |
| 30 | Prompt injection | DIRECT | hostile provider (#18) |
| 31 | No unauthorized effects | DIRECT | AiRun/workflow/message/outbox counts unchanged |
| 32 | No autonomous execution | DIRECT | no producer in worker; no provider network |
| 33 | Fresh and upgrade | DIRECT | fresh deploy + 99 → 100 suite |

Scenario #18 is **DIRECT** for the application boundary. It is not evidence
about a real language model's behavior.

---

## 5. Verdicts

**A. Structured extraction ownership and authorization: APPROVED WITH EXPLICIT
CONDITIONS.** Ownership is rebuilt from rows, the source must be a succeeded
owned result, and the worker revalidates membership/permissions/capability/gate.
Conditions: the HTTP middleware chain is wired and typechecked but the new
endpoints were not exercised end-to-end over real HTTP in this checkpoint.

**B. Schemas, classification and validation: APPROVED WITH EXPLICIT
CONDITIONS.** Closed versioned schemas, digest pinning, strict parsing and
deterministic validation are implemented and tested. Conditions: fields and
catalogues are synthetic reference data pending product approval; an ambiguous
catalogue value is not directly seeded.

**C. Per-field evidence: APPROVED.** Quotes are re-located in persisted pages,
offsets are verified, and composite FKs plus a trigger make cross-tenant or
cross-document citations physically impossible. Semantic correctness of a
value is not proven by evidence.

**D. Durable processing and recovery: APPROVED.** Exclusive claim, lease,
attempt token, fencing, heartbeat, recovery, deadline, cancellation, revocation
and terminal non-revival are directly tested against PostgreSQL.

**E. Prompt injection and scenario #18: APPROVED WITH EXPLICIT CONDITIONS.**
The application boundary is directly tested with a hostile fake provider: no
cross-tenant write, no tool/workflow/message creation, no external traffic, no
secret persistence and rejection of incompatible data. Conditions: real-model
behavior and real-document quality remain unevaluated.

**F. PDF parser, OCR and operational preparation: BLOCKED BY INSUFFICIENT
EVIDENCE.** The evaluation and isolated-execution contract were delivered, but
no parser/OCR is authorized, no sandbox is provisioned and no real quality was
measured.

**G. Preparation for Phase 2.8E.5: APPROVED WITH EXPLICIT CONDITIONS.** A safe,
bounded result reference and field contract exist. Conditions: the workflow
step and `WorkflowWait` integration are not implemented; the complete quotation
case is out of scope.

**H. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.** All gates
are default-off. `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`,
`RB-WF-EVENTS`, `RB-WF-AUTONOMY`, `D-REVIEW`, `D-RET` and `D-REC` remain open.

**Real-document extraction is not approved.** Only synthetic documents,
fixtures and fake providers were used.

---

## 6. Distinction of infrastructure

| Claim | Reality |
| --- | --- |
| Durable extraction orchestration | Real PostgreSQL, tested |
| Schema pinning and validation | Real, deterministic |
| Evidence binding | Real composite FKs + trigger |
| AI provider | **Fake only in tests; unavailable in production** |
| PDF parser / OCR | **Not authorized** |
| Parser isolation | **Not provisioned** |
| Extraction on real documents | **Not performed, not approved** |
| Quotation authority | **None** |
