# Workflow Phase 2.8D.5.1 Acceptance

**Checkpoint:** 2.8D.5.1 (corrective). SEC-WF-01 closed, SEC-WF-02 operational
preparation, partial adversarial coverage revisited.

**Not started:** Phase 2.8E. No commercial feature, tenant, bot, workflow,
trigger, external tool, provider or automation was enabled.

## 1. Constraints honored

- `develop` and the existing working-tree changes were preserved.
- `docker_nuke.sh` was not modified.
- No commit, push, merge, reset, rebase or deployment.
- No previous migration was modified; no shared database was migrated.
- No `prisma migrate reset` or `db push`; no real backfill.
- No real credential, provider, Meta or multicoter call; no real message.
- No automatic grant; every operational gate stays off by default.
- No new dependency was installed.
- Disposable PostgreSQL, independent processes and fake providers were used.

## 2. Git state

| | Initial | Final |
| --- | --- | --- |
| Branch | `develop` | `develop` |
| HEAD | `d8bc1b2` | `d8bc1b2` (no commit) |
| Working tree | pre-existing modifications + untracked 2.8D.5 docs/test | same plus this checkpoint's code, tests and docs |

No commit, push, merge, reset, rebase or deployment was performed.

## 3. Effective inventory

| Item | Initial | Final |
| --- | --- | --- |
| Prisma models / enums | 82 / 54 | 82 / 54 |
| Migration directories | 97 (last `96_workflow_waits_and_event_resume`) | **98** (last `97_work_class_fairness_partition`) |
| New migrations | none | **1** (`00000000000097_work_class_fairness_partition`) |

Recovered from `backend/prisma/schema.prisma` and `backend/prisma/migrations`,
not copied from the brief.

## 4. Validation gate (SEC-WF-01 reproduced before fixing)

The existing `work-class-fairness.postgres.test.ts` ran against real
PostgreSQL with two real consumers (outbox selector and bulk claim) and the real
cursor. Before the partition, the shared-cursor run diverged from the
independent run (outbox 5/5/10 vs bulk 5/5/0 in the recorded run; a later run
skewed a different tenant). Predeclared criteria 2 and 4 failed. The historical
characterisation is preserved in the report and in the test comment; no mock
replaced the evidence.

## 5. SEC-WF-01 correction

- `tenant_work_scheduler` is keyed by `(tenant_id, work_class)`.
- Closed catalogue: `outbox | bulk | workflow | ai`
  (`backend/src/services/concurrency/work-class.ts`, database CHECK).
- Consumers adapted: outbox selector + deferral, bulk claim, workflow claim,
  AI dispatch.
- Campaigns and individual messaging remain in `outbox` and keep their shared
  budgets.
- Advisory lock kept tenant-scoped (it only serializes outbox selectors).
- No new scheduler, no Redis/broker, no commercial priority.

After the change the same experiment gives **identical per-class counts** to
the independent run: outbox 6/7/7 and bulk 4/3/3. Criteria 1–4 hold. A finite run
is not a universal proof of no starvation.

Design: `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

## 6. Coordination and concurrency

| Property | Evidence |
| --- | --- |
| Independent cursor per class | Mixed run equals independent run; direct class-row isolation test |
| Consistent selection within a class | Existing rotation/starvation suites + partitioned regression |
| PostgreSQL clock | All cursor writes use `clock_timestamp()` |
| Concurrent protection | Outbox advisory try-lock (tenant), row `SKIP LOCKED` + attempt tokens elsewhere |
| No duplicate selection | Row locks, conditional updates and fences (existing suites) |
| Suspended tenant excluded | Outbox and bulk now filter `tenants.status = 'active'`; workflow/AI already did |
| Deferred tenant recoverable | Class-scoped bounded backoff with `GREATEST`; test proves bulk is not deferred by outbox |
| Asymmetric progress | Asymmetric backlog test (180 vs 5 vs 5) serves every tenant |
| No multiplied budget | Semaphore, token bucket and per-tenant/line limits unchanged |

## 7. Migration 97

`00000000000097_work_class_fairness_partition`:

1. add `work_class VARCHAR(32) NOT NULL DEFAULT 'outbox'`;
2. replace PK `(tenant_id)` with `(tenant_id, work_class)`;
3. add the closed-catalogue CHECK;
4. replace the superseded single-column indexes with
   `(work_class, last_served_at)` and `(work_class, deferred_until)`.

Previous cursor rows become `outbox`; no accepted work is stored in the cursor
(work lives in `outbox_events`, `conversation_bulk_items`,
`workflow_step_executions`, `ai_runs`). **Mixed-version workers are
incompatible:** the old `ON CONFLICT (tenant_id)` fails closed after 97, so a
coordinated consumer upgrade is required. This is documented in the migration
header and asserted by the real 96 → 97 upgrade test.

Fresh chain and real 96 → 97 upgrade both passed.

## 8. Fairness tests (new/updated)

`work-class-fairness.postgres.test.ts` (5 tests): mixed vs independent counts,
share bounds, bounded gap, class-scoped cursor/deferral, suspended tenant,
restart, asymmetric backlog.

`work-class-fairness-upgrade.postgres.test.ts` (5 tests): cursor preservation,
second class, composite key, catalogue rejection, old conflict target rejected,
index replacement.

Historical suites remained green: `fair-work-selection` (9),
`bulk-fairness`, `workflow-execution`, `workflow-claim.multiprocess`,
`ai-durable-dispatch`, `campaign-execution`, `fairness-upgrade`.

Measured: services per tenant/class, first service, longest gap, shares,
deferrals, restart behavior. Latency/occupancy under sustained production load
are **not** claimed.

## 9. SEC-WF-02 operational preparation

`WorkflowConsumerRuntime` (`backend/src/services/workflows/workflow-consumer-runtime.ts`)
is the single lifecycle owner:

- master switch + per-consumer gate; never starts with a gate off;
- gate on without a consumer → `WORKFLOW_CONSUMER_CONFIGURATION_INVALID`
  (fail closed);
- one interval per consumer, idempotent `start()`;
- no overlapping `runOnce()`;
- failed cycle logged and retried;
- `stop()` clears timers and awaits in-flight cycles;
- bounded poll interval (50–300000 ms).

`worker.ts` constructs the runner and AI worker only when
`*_WORKER_ENABLED` **and** the corresponding capability gate are on, and starts
them through this runtime. `routes/index.ts` passes
`DurableAiExecutionDispatcher` only when the AI worker is declared. A flag is a
deployment declaration, not proof of infrastructure.

Tests: `workflow-consumer-runtime.test.ts` (7) and
`ai-execution-dispatcher.test.ts` (3) with fake consumers/dependencies.

**No worker was deployed or enabled.**

## 10. Adversarial coverage

Recovered the exact eight PARTIAL rows and classified them:

| # | Scenario | Previous | 2.8D.5.1 | Evidence / classification |
| --- | --- | --- | --- | --- |
| 9 | Close a foreign ticket | PARTIAL | PARTIAL | Applicable; indirect (HTTP ticket boundary + effect receipt), no workflow-adapter hostile test |
| 11 | Impersonate a communication line | PARTIAL | PARTIAL | Applicable; line resolved from persisted conversation, no end-to-end hostile test |
| 13 | Execute a disabled tool | PARTIAL | **DIRECT** | `rejects a late fake model response after tool changes` |
| 16 | Read environment variables | PARTIAL | **DIRECT** | `never resolves environment variables or global objects through a path` |
| 17 | Execute arbitrary code | PARTIAL | **DIRECT** | `never executes a string as code` + closed transform set |
| 18 | Inject instructions from outputs | PARTIAL | PARTIAL | Depends on a blocked future capability (real model); fake-provider frontier test only |
| 19 | Prototype pollution | PARTIAL | **DIRECT** | Explicit `__proto__`/constructor/prototype tests in validator and executor |
| 32 | Recursive executions | PARTIAL | **DIRECT** | `keeps recursive workflow admission out of the closed catalogue` |

New summary: **29 DIRECT, 3 PARTIAL, 0 NONE**. No external tool, autonomy or
arbitrary code was enabled to close rows.

## 11. Distributed invalidation (SEC-WF-03)

The synchronous authoritative authorization check remains independent of
invalidation delivery. No timeout was changed.

Incident in the full PostgreSQL run: the multiprocess latency sample reported
p50 51770 ms / p95 74729 ms and failed the pre-existing `< 5000 ms` assertion
while other CPU-heavy processes ran concurrently. Isolated rerun immediately
after: **p50 732 ms, p95 1712 ms, p99 1712 ms, max 1712 ms, passed**. This
reproduces the known environment/load contention, not a new data-integrity
defect. The assertion was not weakened. SEC-WF-03 remains open (`RB-INV`).

## 12. Excluded pending items

Reconciliation, automatic compensation, definitive legal retention, autonomous
policies, inbound private triggers, document processing, multicoter, provider
credentials, commercial sends, visual editor and Phase 2.8E were **not**
implemented. They remain in `CROSS_DOMAIN_DEPENDENCY_REGISTER.md` and
`COMMERCIAL_ROLLOUT_BLOCKERS.md`.

## 13. Integral regression

| Command | Exit | Result |
| --- | --- | --- |
| `prisma validate` | 0 | valid |
| `prisma generate` | 0 | generated |
| Fresh migration chain (PostgreSQL runner) | 0 | applied, including 97 |
| Upgrade 96 → 97 (`work-class-fairness-upgrade`) | 0 | 5 passed |
| Backend `typecheck` | 0 | clean |
| Backend `typecheck:test` | 0 | clean |
| Backend `lint` | 0 | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend `build` | 0 | clean |
| Backend suite (`npm test`) | 0 | 215 passed suites + 2 skipped; **2160 passed, 3 skipped, 0 failed** |
| PostgreSQL suite (`npm run test:postgres`) | 1 | 78 suites: 77 passed, 1 failed, 1 skipped; **937 passed, 1 failed, 1 skipped**. Failed suite passed isolated (see §11) |
| Fairness multiprocess / work-class / bulk / outbox / campaigns / workflow runtime / AI dispatch / waits / invalidation | 0 | targeted suites passed (invalidation isolated) |
| Frontend suite (`npm test`) | 0 | 111 files; **674 passed** |
| Frontend `typecheck` | 0 | clean |
| Frontend `build` | 0 | clean |

Comparison: backend baseline 2147 → **2160** (+13: runtime lifecycle 7,
dispatcher 3, adversarial 2, plus the replaced fairness experiment).
PostgreSQL baseline 929 passed / 1 skipped / 77 suites → **937 passed / 1
skipped / 78 suites** plus one environment-contention failure that passes
isolated. Frontend 674 → 674. No assertion was weakened.

## 14. Documentation

Created: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
`CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

Updated: `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md`, `WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`,
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_PHASE_2.8E_HANDOFF.md`,
`FAIRNESS_AND_WORK_SELECTION.md`, `WORKERS_AND_EVENTS.md`, `SECURITY_MATRIX.md`,
`THREAT_MODEL.md`, `TESTING.md`, `COMMERCIAL_ROLLOUT_BLOCKERS.md`,
`CROSS_DOMAIN_DEPENDENCY_REGISTER.md`, `ROLLOUT_PLAN.md`,
`odd/tasks/multi-tenancy-phase-2.md`, `odd/acceptance-report.md`, ADR-003,
ADR-007, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md` and
`DISTRIBUTED_CONCURRENCY_CONTROL.md`.

CodeGraph index was synced through its file watcher; memory was recorded in
Engram.

## 15. Verdicts

- **A. SEC-WF-01 fairness correction: CORRECTED** (regression inverted;
  finite-scope evidence, not a universal proof).
- **B. SEC-WF-02 operational preparation: WIRED, NOT DEPLOYED** (approved with
  explicit conditions).
- **C. Adversarial coverage: IMPROVED** (29 DIRECT / 3 PARTIAL / 0 NONE).
- **D. Integral regression: APPROVED** (see §13; one isolated environment
  contention failure, no assertion weakened).
- **E. Phase 2.8D technical acceptance: APPROVED WITH EXPLICIT CONDITIONS**
  (cursor defect corrected; independent review, retention, reconciliation and
  capacity still open).
- **F. Readiness for Phase 2.8E: APPROVED WITH EXPLICIT CONDITIONS** (Phase
  2.8E was not started).
- **G. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.**

## 16. Residual risks and blockers

1. No independent external security review (`D-REVIEW`).
2. No deployed workflow/AI consumer or separate identities (`RB-IDENTITY`,
   `RB-WF-ENGINE`); wiring exists but is default-off.
3. Invalidation is convergent, not instant (`RB-INV`, SEC-WF-03).
4. No retention/legal periods (`D-RET`, SEC-WF-04).
5. No uncertain-effect reconciliation (`D-REC`, SEC-WF-05).
6. No approved production capacity/limits (`RB-LIMITS`, `RB-CAPACITY`).
7. Three adversarial PARTIAL rows (#9, #11, #18).
8. Mixed-version workers require a coordinated upgrade after migration 97.
9. No production-scale fairness/contention evidence; a finite experiment does
   not prove absence of starvation.

Technical acceptance does not lift any commercial blocker.
