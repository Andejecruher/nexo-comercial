# Workflow Phase 2.8D.2 Acceptance

Phase 2.8D.2 - durable workflow execution and step runtime. Sub-checkpoints
2.8D.2A (validation gate) through 2.8D.2G (tests, regression, docs).

Phase 2.8D.3 was not started. No AI step, domain tool, wait, trigger, external
tool, bot, send or private AI execution was enabled.

## 1. Inventory

| Item | Value |
| --- | --- |
| Branch | `develop` |
| Last migration before this checkpoint | `00000000000092_workflow_configuration_and_versioning` |
| Migration directories | 93 before, 94 after (`00000000000093_workflow_execution_and_step_runtime`) |
| New tables | `workflow_executions`, `workflow_step_executions`, `workflow_step_attempts` |
| New enums | `workflow_principal_kind`, `workflow_execution_status`, `workflow_step_status`, `workflow_step_attempt_status`; one value added to `tenant_capability_key` |
| New permissions | `tenant.workflows.execution.start`, `.read`, `.cancel` (catalogue only) |
| New capability | `workflows_execution` (disabled everywhere) |
| New global gates | `TENANT_WORKFLOW_EXECUTION_ENABLED=false`, `WORKFLOW_EXECUTION_WORKER_ENABLED=false` |

The working tree already contained uncommitted Phase 2.7/2.8 work before this
checkpoint. It was preserved. Nothing was committed, pushed, merged, reset,
rebased or deployed, and `docker_nuke.sh` was not modified.

## 2. Validation gate (2.8D.2A)

`authorization-invalidation.multiprocess` was run **ten** times against a
disposable PostgreSQL database in this environment:

| Run | Result |
| --- | --- |
| 1-10 | `2 passed, 2 total`, exit 0 |

The failure reported in the baseline ("under integral load") was **not
reproducible** here, neither in isolation nor in ten repetitions. No timeout was
increased and no assertion was removed. `authorization-invalidation.postgres`
also passes. The multi-process invalidation scenario uses real processes and
durable invalidation events; no evidence of a product defect was found in this
checkpoint.

Residual condition: the "integral load" combination of the baseline was not
fully recreated, so the original failure cannot be declared fixed, only not
reproduced.

## 3. Migrations (2.8D.2B)

- Fresh (all migrations on a disposable database): applied successfully.
- Upgrade 92 -> 93: `3 passed` in
  `workflow-execution-upgrade.postgres.test.ts`:
  - configuration evidence preserved;
  - execution tables empty, permissions catalogue-only, no capability row;
  - an execution against the pre-upgrade published version is admitted and a
    digest mismatch is rejected.
- No previous migration was modified. No `migrate reset`, no `db push`, no real
  backfill, no shared database migrated.

## 4. Test evidence

Commands (from `backend/`, `DATABASE_URL` pointing at local disposable
PostgreSQL):

| Suite | Result |
| --- | --- |
| `workflow-execution.postgres.test.ts` | **33 passed** |
| `workflow-execution-upgrade.postgres.test.ts` | **3 passed** |
| `workflow-claim.multiprocess.postgres.test.ts` | **6 passed** |
| `workflow-step.executors.test.ts` (unit) | **13 passed** |
| `workflow-dag.runtime.test.ts` (unit) | **9 passed** |
| `authorization-invalidation.multiprocess` x10 | **2 passed** each |
| `authorization-invalidation.postgres` | passed |
| `tenant-capabilities.postgres` | **12 passed** (after updating the snapshot expectation for the new capability key) |
| `workflow-configuration.postgres` | passed |
| `workflow-concurrency.postgres` | passed |
| `ai-execution-producer.postgres` | passed |
| Backend `tsc --noEmit` | passed |
| Backend test typecheck (`tsc -p tsconfig.test.json`) | passed |
| Backend build | passed |
| ESLint on every changed file | 0 errors |

The **full** unit run in this container reports 2121 passed, 3 skipped and 22
failed in 6 suites unrelated to this checkpoint (email template rendering, GCS
media storage, FFmpeg audio, media recovery). They touch no file changed here
and the baseline report claims them green, so this environment differs from the
baseline environment. They are reported, not hidden, and are **not** counted as
passing.

## 5. Required PostgreSQL demonstrations

| # | Guarantee | Evidence |
| --- | --- | --- |
| 1 | Own execution admitted | `admits an owned published version durably...` |
| 2 | Default-off | `is default-off without the capability or the global gate` |
| 3 | Owner without permission refused | `refuses an owner or configuration-only member...` |
| 4 | Configuration permission is not execution | same |
| 5 | Foreign workflow refused | `makes a foreign workflow or version unreachable` |
| 6 | Foreign version refused | same |
| 7 | Draft version refused | `rejects a draft version` |
| 8 | Published version pinned | `pins the admitted version...` |
| 9 | New publication does not change an active execution | same |
| 10 | Identity and owner immutable | `keeps execution identity immutable physically` |
| 11 | Compatible replay | `replays a compatible request and rejects an incompatible one` |
| 12 | Incompatible replay (409) | same |
| 13 | Concurrent admission without duplication | `does not duplicate an execution under concurrent admission` |
| 14 | Exclusive claim | `grants an exclusive claim`; multiprocess claim test |
| 15 | Lost lease | `fences a late writer whose lease was lost`; multiprocess late writer |
| 16 | Obsolete attempt token | `rejects an obsolete attempt token...` |
| 17 | Confirmed checkpoint | multiprocess `keeps a checkpoint confirmed by a crashed process...` |
| 18 | Recovery without duplicate successors | `never duplicates successors during recovery` |
| 19 | Non-selected branch never runs | `runs the synthetic quote workflow...` (skipped step has 0 attempts) |
| 20 | Join completes | same (positive and negative branch) |
| 21 | Missing output blocks access | `fails a finish whose authorized output does not exist` |
| 22 | Revocation during execution | `revokes an execution when permission disappears from another connection` |
| 23 | Concurrent cancellation | `stops a concurrent cancellation and fences the running attempt`; multiprocess |
| 24 | Deadline | `fails an execution past its deadline` |
| 25 | Budget preserved | `keeps the attempt counter across recovery` |
| 26 | Tenant fairness | `serves two tenants in round-robin order`; multiprocess asymmetric demand |
| 27 | Backpressure | `enforces execution backpressure...`; `limits concurrent running steps per tenant` |
| 28 | Foreign result invisible | `hides foreign executions, steps and results` |
| 29 | Foreign step invisible | same |
| 30 | Blocked operational types | `blocks step types that are not executable...`; unit `blocked step types` |
| 31 | Fresh and upgrade | every PostgreSQL suite (fresh) + upgrade suite |
| 32 | No automatic grants | `keeps execution permissions catalogue-only...`; upgrade suite |

Physical integrity additionally proven: succeeded attempt without checkpoint,
succeeded step without attempt, cross-tenant attempt FK, published-version and
digest trigger, immutable identity trigger.

## 6. AI execution consumer contract (2.8D.2C/2.8D.3 boundary)

`AiExecutionProducer` already refuses admission without an `AiExecutionDispatcher`
(`consumer_unavailable`) and the production route passes `undefined`. This
checkpoint does **not** integrate it:

- `WorkflowExecution` is never reused to hide an independent `AiRun`;
- no fictional message or conversation is created;
- `UNIQUE(source_message_id)` is untouched;
- no real tool runs and `executionDispatcher` stays disabled;
- the AI producer is not declared functional because a fake dispatcher exists.

The durable contract is: a dispatcher must persist an addressable `AiRun`
execution record and a worker must discover it from PostgreSQL, exactly like the
workflow start step. Because a safe AI consumer needs tool authorization
integration (ADR-006), its implementation moves to 2.8D.3 and
`503 EXECUTION_CONSUMER_UNAVAILABLE` is preserved.

## 7. RB-WF status

| Identifier | Status |
| --- | --- |
| RB-WF-ENGINE | Deterministic engine core implemented (admission, claim, checkpoint, recovery, cancel, revoke) |
| RB-WF-AI-STEP | Still blocked: no AI step executes |
| RB-WF-EVENTS | Still blocked: no wait, no trigger, no WorkflowWait |
| RB-WF-AUTONOMY | Still blocked: no autonomous trigger, bot or send |

## 8. Residual risks

1. The original "integral load" invalidation failure was not reproduced; the
   exact combined load remains unverified.
2. Six unrelated unit suites fail in this container; the baseline report says
   they pass elsewhere. Environment parity is not proven.
3. The full PostgreSQL suite was not run end to end; targeted workflow,
   authorization, capability and AI-producer suites were.
4. Fairness shares one cursor per tenant with outbox work. Partitioning by work
   class is documented but not implemented.
5. `uncertain` attempt outcomes are not modeled: deterministic steps do not need
   it, but effectful tools will.
6. No independent security review sign-off was performed in this checkpoint.
7. Deadline expiry is driven by worker polling (`expireDeadlines`), not a
   database clock event: if no worker runs, an expired execution stays open
   until one does.

## 9. Dependencies for Phase 2.8D.3

- `AiExecutionDispatcher` durable implementation and its worker.
- `domain_tool` step type: tool authorization, idempotency of effects and the
  `uncertain` outcome.
- AI step consumer that does not reuse `WorkflowExecution` for an `AiRun`.
- Partitioned fairness cursor if workflow and outbox traffic interfere.
- Effectful attempt recovery and compensating policy.

## 10. Verdicts

- **A. Baseline stability: APPROVED WITH EXPLICIT CONDITIONS.** Ten of ten
  multiprocess invalidation runs passed in isolation; the original combined-load
  failure was not reproduced. Unrelated unit-suite failures are environmental
  and documented.
- **B. Admission and execution ownership: APPROVED.** Tenant ownership,
  version pinning, idempotency, principal and physical integrity are proven.
- **C. Deterministic runtime and recovery: APPROVED.** DAG policy, branches,
  joins, checkpoints, fencing, recovery, cancellation, revocation, deadline,
  fairness and backpressure are covered by real PostgreSQL and multiprocess
  tests.
- **D. Preparation for Phase 2.8D.3: APPROVED WITH EXPLICIT CONDITIONS.** The
  engine core and the AI consumer contract are ready; the AI consumer, tool
  execution and uncertain outcomes are deliberately not implemented.
- **E. Commercial authorization: CHANGES REQUIRED.** Gates are off, no grants
  exist, no tenant is enabled, and independent security review plus rollout
  approval are still pending. Nothing here authorizes commercial use.
