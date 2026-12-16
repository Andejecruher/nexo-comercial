# AI Phase 2.8F.2 Acceptance

**Scope:** resource budgets, durable reservations, settlement, append-only usage
ledger, verifiable projections, uncertainty/overage and quotation fairness
(E6-F04).

**Not in scope:** billing, subscriptions, prices, payments, real AI providers,
productive Secret Manager, IAM, PDF parser, real OCR, real multicotizador,
browser automation, external tools, universal administrative reconciliation,
legal retention and commercial autonomy.

---

## 1. Baseline verified

| Item | Expected | Effective before this phase |
| --- | --- | --- |
| Prisma models | 99 | 99 |
| Enums | 70 | 70 |
| Migration directories | 103 (last 102) | 103 |
| Backend suite | 2305 passed, 3 skipped | confirmed |
| Credentials PostgreSQL | 9 | 9 |
| Quotation/campaign regression | 63 | 36 quotation/fairness tests re-run green; campaign suites were not re-run in this session |

After migration 103: **103 models, 75 enums, 104 migration directories**.

Fresh and upgrade were verified on disposable databases:

- fresh: all migrations, including 103, applied;
- upgrade with data: deploy through 101, insert a tenant, deploy 102 and 103,
  tenant preserved, `provider_credentials` and `resource_budget_policies`
  present.

No shared database was migrated. No previous migration was edited.

## 2. Validation gate defect fixed

The gate asked for a concurrent revocation while the SecretStore resolves a
secret. `CredentialResolver` resolved the secret and then returned the lease
without re-reading the version. A revocation committing during `access()` could
therefore be delivered.

Fix: after the store await, the resolver revalidates the exact version
(`active`, `revokedAt = null`, `retiredAt = null`) and the owner before building
the lease; a failed revalidation clears the cache entry and denies.

Evidence: `credential-resolver.test.ts` uses a `BlockingFakeSecretStore`; the
test revokes the version while `access()` is blocked, releases it, and the
resolution rejects with `version_not_active`. 12/12 credential unit tests and
9/9 credential PostgreSQL tests pass.

This is internal revocation. It does not revoke a request already sent to a
provider.

## 3. Implemented artifacts

- Migration `00000000000103_resource_budgets_usage_ledger_and_quotation_fairness`.
- `ResourceBudgetPolicy`, `ResourceBudgetPeriod`, `UsageReservation`,
  `UsageLedgerEvent`; enums for unit, period kind, policy status, reservation
  status and ledger event kind.
- `quotation` in the closed work-class catalogue and its database CHECK.
- `ResourceBudgetService` and the closed catalogue in
  `backend/src/services/budgets/`.
- Fair quotation claim in `QuotationRepository.claimNext`, reusing
  `TenantWorkScheduler`; per-tenant in-flight bound.
- Permission catalogue rows only: `tenant.providers.budgets.read`,
  `tenant.providers.usage.read`, `tenant.providers.budgets.manage`.
- No route or OpenAPI change: no HTTP contract exists in this phase.

## 4. Mandatory test mapping

Evidence levels: DIRECT (executed against real PostgreSQL or the real code),
PARTIAL (a bounded sample or an adjacent guarantee), PENDING (not executed).

| # | Required case | Evidence | Level |
| --- | --- | --- | --- |
| 1 | Budget ownership | cross-tenant reserve/settle tests, composite FKs | DIRECT |
| 2 | Missing policy | `policy_missing` | DIRECT |
| 3 | Disabled policy | `policy_disabled` | DIRECT |
| 4 | Gate off | no separate budget flag; absence of an active policy is the gate | PARTIAL |
| 5 | Incompatible unit | service catalogue + period/reservation trigger | DIRECT |
| 6 | Invalid quantity | zero/negative service + database CHECK | DIRECT |
| 7 | Authorized reservation | reserve test | DIRECT |
| 8 | Insufficient budget | denial test | DIRECT |
| 9 | Concurrent reservation | two parallel transactions, one admitted | DIRECT (bounded) |
| 10 | Multi-unit atomicity | rollback leaves no row | DIRECT |
| 11 | Compatible replay | same ids, one hold | DIRECT |
| 12 | Incompatible replay | rejected | DIRECT |
| 13 | Settlement | consumed amount | DIRECT |
| 14 | Duplicate settlement | replay, one event | DIRECT |
| 15 | Release | evidence required | DIRECT |
| 16 | Unknown consumption | `uncertain` | DIRECT |
| 17 | Timeout | timeout evidence; release rejected | DIRECT |
| 18 | Uncertain | hold retained, settlement blocked | DIRECT |
| 19 | Consumption above hold | overage recorded | DIRECT |
| 20 | Period change | settlement stays in original period | DIRECT |
| 21 | Revocation | credential revocation barrier fixed; budget policy disable | DIRECT / PARTIAL |
| 22 | Cancellation | release evidence; no budget link in quotation cancel | PARTIAL |
| 23 | Fencing | identity immutable, terminal status cannot change | DIRECT (state) / PARTIAL (attempt token) |
| 24 | Crash | no process-kill test | PENDING |
| 25 | Obsolete worker | concurrent settlement conflict, no process crash | PARTIAL |
| 26 | Ledger immutable | direct UPDATE/DELETE rejected | DIRECT |
| 27 | Projection reconstructible | read-only rebuild matches; tamper detected | DIRECT |
| 28 | DTO redaction | status DTO allowlist | DIRECT |
| 29 | Log redaction | credential sentinel test; no budget logging | PARTIAL |
| 30 | E6-F04 before/after | legacy SQL reproduced vs fair claim | DIRECT |
| 31 | Quotation fairness | 20 vs 10 backlog, difference ≤ 1 | DIRECT (bounded) |
| 32 | No class interference | outbox cursor unchanged | DIRECT for outbox; PARTIAL for every class |
| 33 | Suspended tenant | not eligible | DIRECT |
| 34 | Backpressure | in-flight cap test | DIRECT |
| 35 | No real providers | fake adapter only; no provider call | DIRECT (code path) |
| 36 | Fresh and upgrade | disposable databases, upgrade with data | DIRECT |

## 5. Regression record

| Command | Result |
| --- | --- |
| `prisma validate` | valid |
| `prisma generate` | generated |
| `tsc --noEmit` | pass |
| `tsc --noEmit -p tsconfig.test.json` | pass |
| `npm test` (backend) | 2306 passed, 3 skipped, 0 failed |
| Budget PostgreSQL suite | 24/24 |
| Quotation fairness PostgreSQL suite | 8/8 |
| Quotation/fairness regression | 36/36 |
| Credential unit suite | 12/12 |
| Provider credentials PostgreSQL | 9/9 |
| Fresh migrations | pass |
| Upgrade 101 → 102 → 103 with data | pass |
| Full PostgreSQL suite | 1092 passed, 1 failed, 1 skipped. The failure was the multiprocess authorization-invalidation p95 latency assertion (102585 ms) while frontend tests, typecheck and lint ran concurrently. Re-run alone without contention: 2/2 pass, p95 1476 ms. A complete green re-run has not been done. |
| Full frontend suite | 111 files, 674 tests passed |
| Frontend typecheck | pass |
| Lint / build | backend lint 0 errors (3 pre-existing warnings in department.repository), backend build pass, frontend build pass |

A full PostgreSQL and frontend run is not declared green until it completes.
Assertions were not weakened.

## 6. Verdicts

### A. Validation gate of 2.8F.1

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: the full PostgreSQL suite must finish green (recorded in §5); the
productive Secret Manager and per-workload identities remain unavailable; the
revocation barrier covers internal revocation only.
### B. Budget ownership and policies

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: no tenant policy exists and none is auto-created; the three
permissions are catalogue rows with no grant; there is no tenant-facing HTTP
API; policy administration is not yet an audited product surface.

### C. Reservations, concurrency and admission

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: the concurrency evidence is a two-way race, not the plan's 50-way
race; a reservation is not a provider-side hard maximum; crash-before/after-call
recovery is not exercised by process kill.

### D. Settlement, ledger and projections

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: no productive rebuild or repair job; retained-row policy is
`D-RET` open; a monotonic divergence cannot be auto-repaired.

### E. Integration with AI, documents and quotations

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: AI and document runtimes do **not** yet consume the budget service;
quotation is integrated only for fair claiming, not for budget settlement. Real
tokenizer, OCR pages, document pages and provider usage remain unintegrated.
The service boundary and fair quotation claim are implemented and tested.

### F. Uncertain consumption and recovery

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: `uncertain` is terminal in this phase; reconciliation and human
approval are Phase 2.8F.4; there is no automated stale-hold recovery job.

### G. E6-F04 and quotation fairness

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: the in-flight default is conservative, not a production-approved
limit; a finite experiment does not prove universal absence of starvation;
per-provider capacity is out of scope.

### H. Adversarial security, privacy and regression

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: the full PostgreSQL and frontend regression must complete; log
redaction for budget paths is limited because the service does not log usage
payloads; independent review (`D-REVIEW`) is still absent.

### I. Preparation for Phase 2.8F.3

**APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: no effect row yet links to a budget reservation (2.8F.3 must add the
reference additively); external tools remain blocked; no provider is enabled.

### J. Commercial authorization

**BLOCKED BY INSUFFICIENT EVIDENCE.**

No real provider, price, contract, SLA, capacity evidence or commercial
authorization exists. Fake/simulated consumption is never presented as real.

## 7. Open blockers

`RB-INV`, `RB-IDENTITY`, `RB-LIMITS` (partial), `RB-CAPACITY`, `D-REVIEW`,
`D-RET`, `D-REC`, `RB-WF-EVENTS`, `RB-WF-AUTONOMY`, real PDF parser, productive
OCR, real private AI provider and real multicotizador remain open or blocked.
