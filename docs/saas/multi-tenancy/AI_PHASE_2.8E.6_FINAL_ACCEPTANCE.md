# Phase 2.8E.6 Final Acceptance - Conversational and Document Integration Security

Date: 2026-12-14. Branch: `develop` (ahead of `origin/develop`, uncommitted
working tree preserved; no commit, push, merge or deploy was made).

## 1. Inventory verified

| Item | Reported | Effective |
| --- | --- | --- |
| Prisma models | 96 | 96 |
| Enums | not fixed | 64 |
| Migration directories | 102 | 102 (`ls` shows 103 entries incl. `migration_lock.toml`) |
| Last migration | `00000000000101_durable_quotation_cases` | confirmed |

No new migration was needed: no physical defect was confirmed in this phase.

## 2. Regression evidence (re-run in this phase)

Environment: local disposable PostgreSQL 16 (Docker), synthetic fixtures, fake
storage and fake providers. No shared database was migrated; no real customer
document or credential was used.

| Check | Command | Result |
| --- | --- | --- |
| Prisma validate | `npx prisma validate` | PASS |
| Prisma generate | `npx prisma generate` | PASS |
| Fresh migrations (102) | `prisma migrate deploy` on an empty DB | PASS (102 applied) |
| Upgrade 100 -> 101 | deploy at 100, then deploy 101 | PASS |
| Backend typecheck | `npx tsc --noEmit` | PASS |
| Backend test typecheck | `npx tsc --noEmit -p tsconfig.test.json` | PASS |
| Backend lint | `npx eslint "src/**/*.{ts,tsx}"` | 0 errors, 3 pre-existing warnings |
| Backend build | `npm run build` | PASS |
| Backend unit suite | `jest --runInBand` | 2277 passed, 3 skipped, 0 failed (2280; 227 suites + 2 skipped; 57.0 s) |
| PostgreSQL suite | `jest --config=jest.postgres.config.js --runInBand` | 1052 passed, 1 skipped, 0 failed (88 suites; 338.0 s) |
| Frontend suite | `npm test` in `frontend` | 674 passed (111 files; 23.8 s) |
| Frontend typecheck | `npx tsc --noEmit` | PASS |
| Frontend build | `npm run build` | PASS |

Baseline comparison: backend 2275 -> 2277 passed because two unit tests were
added for the quotation consumer binding; PostgreSQL 1051 -> 1052 because one
recovery test was added; frontend 674 unchanged. No assertion was weakened.
The final unit and PostgreSQL runs were executed after the last source change.

## 3. Corrected defect

**E6-F01**: `QUOTATION_REQUEST_WORKER_ENABLED` declared a durable consumer that
was never constructed; `QuotationService.processNext` had no production caller.
A quotation request could therefore be admitted with nothing to execute it.
A quotation consumer is now constructed in `backend/src/worker.ts` behind
`QUOTATION_REQUEST_WORKER_ENABLED && TENANT_QUOTATION_CASES_ENABLED &&
QUOTATION_SIMULATED_ADAPTER_ENABLED`, registered as `quotation-worker` in
`WorkflowConsumerRuntime`, which fails closed when a gate is on without a
consumer. Two unit tests were added. All gates remain default-off.

**E6-F02** (verified, not changed): `confirmField` uses a conditional
`updateMany` with `decidedAt: null`; two concurrent confirmations cannot both
win, and the loser changes nothing. Covered by PostgreSQL tests.

**E6-F11**: `QuotationRepository.recoverExpired` and `expireDeadlines` had no
production caller, so an expired quotation lease stayed `running` and an
overdue pending request never became terminal. The quotation consumer cycle now
runs `expireDeadlines()` and `recoverExpired({ maxAttempts: 3 })` before
`processNext`, mirroring the AI, workflow, document and extraction workers. A
PostgreSQL test covers lease recovery, deadline expiry and non-reactivation.

## 4. Evidence map (summary)

| Guarantee | Level | Source |
| --- | --- | --- |
| Authenticated inbound, resource binding | DIRECT | `inbound-workflow-resume`, `conversational-ticket-binding` |
| WorkflowWait, manual and inbound resume | DIRECT | `workflow-waits`, `quotation-workflow`, `inbound-workflow-resume` |
| Handover containment | DIRECT | `conversational-ticket-binding`, `workflow-waits` |
| Attachment ownership, document processing | DIRECT | `document-processing` |
| Extraction, schema pinning, evidence, confirmation | DIRECT | `structured-extraction`, `structured-extraction-http` |
| QuotationCase, readiness, request, fake adapter | DIRECT | `quotation-cases` |
| Fencing, recovery, cancellation, uncertain | DIRECT | `quotation-cases`, `document-processing`, `structured-extraction` |
| Cross-tenant isolation | DIRECT | the same suites, two tenants each |

Details, including `PARTIAL` rows, are in
`AI_DOCUMENT_QUOTATION_END_TO_END_VERIFICATION.md`. `PARTIAL` is never
reported as DIRECT.

## 5. Non-enabled gates, grants and providers

Verified in source: every new env gate defaults to false; every tenant
capability defaults to false; no grant, tenant, agent, bot, workflow or
provider was enabled. The real multicotizador, real AI provider, productive OCR
and native PDF parser remain blocked. No commercial operation is enabled.

## 6. Documents produced

- `AI_PHASE_2.8E.6_FINAL_ACCEPTANCE.md` (this file)
- `AI_CONVERSATIONAL_DOCUMENT_FINAL_SECURITY_REVIEW.md`
- `AI_DOCUMENT_QUOTATION_END_TO_END_VERIFICATION.md`
- `AI_COMMERCIAL_AUTHORIZATION_BOUNDARY_REVIEW.md`
- `AI_DOCUMENT_AND_QUOTATION_OPERATIONAL_READINESS.md`
- `AI_PHASE_2.8F_HANDOFF.md`

The 2.8E.5 commercial verdict was corrected to `BLOCKED BY INSUFFICIENT
EVIDENCE` without changing its technical evidence. The consolidated documents
received a short 2.8E.6 pointer section. OpenAPI was not changed because no
effective contract changed.

## 7. Residual risks

`RB-INV` (invalidation latency), `D-REVIEW` (no independent audit), `D-RET`
(no retention decision), `D-REC` (no uncertain reconciliation), `RB-IDENTITY`,
`RB-LIMITS`, `RB-CAPACITY`, quotation-claim fairness (E6-F04), and `PARTIAL`
variants C, L and M. `TENANT_AWARE_INBOUND_BLOCKED` and
`RB-INBOUND-TENANT` remain open.

## 8. Verdicts

| # | Area | Verdict |
| --- | --- | --- |
| A | Ownership, integrity and resource binding | APPROVED |
| B | HTTP boundaries and commercial authorization | APPROVED WITH EXPLICIT CONDITIONS |
| C | Conversational integration and handover | APPROVED WITH EXPLICIT CONDITIONS |
| D | Document processing and structured extraction | APPROVED WITH EXPLICIT CONDITIONS |
| E | Quotation case and workflow integration | APPROVED WITH EXPLICIT CONDITIONS |
| F | Recovery, idempotency and uncertain | APPROVED WITH EXPLICIT CONDITIONS |
| G | Adversarial security and privacy | APPROVED WITH EXPLICIT CONDITIONS |
| H | Operational preparation and regression | APPROVED WITH EXPLICIT CONDITIONS |
| I | Integral technical acceptance of Phase 2.8E | APPROVED WITH EXPLICIT CONDITIONS |
| J | Preparation for Phase 2.8F | APPROVED WITH EXPLICIT CONDITIONS |
| K | Commercial authorization | BLOCKED BY INSUFFICIENT EVIDENCE |

Conditions behind D-H: parser/OCR/provider approval, `RB-INV` closure, an
independent review, retention, service identities, capacity, quotation-claim
fairness, and the permission-separation rollout requirement. K stays blocked
until real providers, independent review, retention, identities and capacity
exist. Phase 2.8F was not started.
