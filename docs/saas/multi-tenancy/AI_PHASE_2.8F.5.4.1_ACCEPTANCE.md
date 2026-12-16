# Phase 2.8F.5.4.1 Acceptance

**Date:** 2026-12-15. **Scope:** first specialized LLM adapter (OpenAI
Responses), credential-kind enforcement (P-13), structured-extraction effect
binding, mandatory budget reservation and measured settlement.
**Outcome:** implemented and locally verified, default-off, **no real provider
call**. F.5.4.2 was not started.

Repository: `Andejecruher/nexo-comercial`, `develop`, existing dirty tree
preserved. No commit, push, merge, reset, rebase or deploy. No dependency was
installed. No real secret, document, GCP access or provider call was used. No
grant, tenant enablement or migration of a shared database was performed.

## 1. Delivered

- P-13 correction in `CredentialResolver`: persisted credential kind is checked
  before any SecretStore access and rechecked after the await.
- Credential operation `llm.openai.structured_extract` (tenant only,
  `openai`/`llm`/`api_key`, private gate).
- Production external operation `openai.responses.structured_extract`
  (BLOCKED, extraction budget, measured usage, no idempotency assumption).
- Migration 107: structured-extraction effect kind, verifiable composite
  job binding, durable attempt receipts, blocked catalogue row.
- Measured-usage meter, exact budget planner, atomic `settleBatch`, response
  projection, cancellation through the controlled transport.
- OpenAI Responses codec and authorized adapter; optional worker seam.
- Synthetic local TLS contract; unit and disposable-PostgreSQL tests.

## 2. Fresh commands and results

| Check | Command (cwd `backend`) | Result |
| --- | --- | --- |
| Prisma validate | `npx prisma validate` | Valid |
| Prisma generate | `npx prisma generate` | Success |
| Backend typecheck | `npx tsc --noEmit` | Exit 0 |
| Test typecheck | `npx tsc --noEmit -p tsconfig.test.json` | Exit 0 |
| Lint (changed files) | `npx eslint <changed source and tests>` | Exit 0 |
| Credential unit | `jest src/__tests__/unit/credentials/` | 5 suites, **88 passed** |
| Targeted unit | `jest --testPathPattern='unit/(credentials/\|external/\|extraction/\|documents/\|resource-budget)'` | 23 suites, **390 passed** |
| Local OpenAI contract | `jest openai-responses.local-contract` | 1 suite, **9 passed** |
| Targeted PostgreSQL | `jest --config=jest.postgres.config.js --testPathPattern='(structured-extraction\|provider-credentials\|gcp-secret-manager-credential-resolution\|external-effect\|resource-budget)'` | 11 suites, **120 passed**, 154.9 s |

Not run in this checkpoint: the full backend suite (historical 2568), the full
PostgreSQL suite (historical 1153/97 suites), the frontend suite (historical
674), frontend typecheck/build, backend build, Docker image build and
multi-process crash injection. No unexecuted check is presented as fresh.

## 3. Verdicts

### A. Validation gate and P-13 correction - **APPROVED**
The defect is reproduced and corrected. Wrong-kind, manipulated-kind,
foreign-owner, revoked, gate-off and concurrent-kind-change cases are denied
with zero SecretStore accesses where applicable.

### B. CredentialResolver and kind authorization - **APPROVED WITH EXPLICIT CONDITIONS**
Enforcement is generic for every catalogue operation. Conditions: real-PG
wrong-kind coverage is not yet a dedicated test; persisted kind still depends
on registration validation.

### C. StructuredExtractionJob effect binding - **APPROVED WITH EXPLICIT CONDITIONS**
Composite FK plus CHECK plus binding trigger prove tenant/job ownership; the
attempt table has write-once identity. Condition: no end-to-end job dispatch
through the gateway in PostgreSQL yet.

### D. OpenAI Responses adapter - **APPROVED WITH EXPLICIT CONDITIONS**
Closed request, snapshot model, strict schema, bounded parsing, no tools or
stream. Conditions: no real provider, no quality claim, schema compilation
against the real API unverified.

### E. Secure transport and HTTP contract - **APPROVED WITH EXPLICIT CONDITIONS**
Real controlled transport against local TLS; timeout and cancellation proven.
Condition: the production destination port policy is not bypassed for tests, so
this is a transport-level contract, not a full gateway destination test.

### F. Budget reservation and enforcement - **APPROVED WITH EXPLICIT CONDITIONS**
Three-dimensional atomic hold before dispatch, exact planner units, denial on
missing/disabled/insufficient policy. Conditions: no productive tenant policy;
synthetic fixtures are not defaults.

### G. Measured usage and multidimensional settlement - **APPROVED WITH EXPLICIT CONDITIONS**
`settleBatch` is atomic across dimensions; overage is recorded; missing
dimensions keep their hold. Condition: binding completion and settlement are
separate transactions; crash recovery between them is not automatic.

### H. Fencing, cancellation and recovery - **APPROVED WITH EXPLICIT CONDITIONS**
Revised by F.5.4.1.1: multiprocess SIGKILL injection at eight real windows
(A-H), pinned durable-result adoption and containment without re-invocation or
double settlement are now demonstrated. Remaining conditions: an orphan hold
after a pre-fence crash is retained, settlement after a mid-settlement crash
needs an authorized follow-up pass, and no provider idempotency is assumed.
See [F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).

### I. Adversarial security and privacy - **APPROVED WITH EXPLICIT CONDITIONS**
Containment tests cover wrong kind, wrong owner, manipulated schema/model,
hostile answer, authority keys, refusal, incomplete, timeout and cancellation.
Condition: no real-model behavior or privacy transfer approval.

### J. Integral regression - **APPROVED WITH EXPLICIT CONDITIONS**
Targeted suites are fresh and green; the historical full baselines were not
rerun. No assertion was weakened to obtain green results; two catalogue-count
assertions were updated for the additive blocked operation and still assert
every row is blocked.

### K. Preparation for F.5.4.2 - **APPROVED WITH EXPLICIT CONDITIONS**
The codec, receipt table and worker seam are reusable. Conditions: response
adoption, evidence minimization and crash recovery remain F.5.4.2 work.

### L. Commercial authorization - **BLOCKED BY INSUFFICIENT EVIDENCE**
No real provider, credential, budget, privacy approval, tenant enablement or
commercial authority exists.

## 4. Open blockers

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
`D-REC` remain open. This checkpoint does not close `RB-LIMITS` or `D-REC`.

## Phase 2.8F.5.4.1.1 update (2026-12-15)
Sub-checkpoint F.5.4.1.1 closes the recovery conditions: multiprocess crash
injection at eight boundaries, durable-result adoption, and containment of
possibly executed attempts without re-invocation or double settlement. H is
revised to APPROVED WITH EXPLICIT CONDITIONS (orphan hold after a pre-fence
crash; settlement after a mid-settlement crash needs authorized follow-up).
See [F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).
