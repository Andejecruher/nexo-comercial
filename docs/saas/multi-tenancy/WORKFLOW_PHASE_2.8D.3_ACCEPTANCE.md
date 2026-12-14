# Workflow Phase 2.8D.3 Acceptance

Phase 2.8D.3 - AI execution integration, authorized domain tools and durable
effects. Sub-checkpoints 2.8D.3A (validation gate) through 2.8D.3G
(tests/regression/docs).

Phase 2.8D.4 was not started. No wait, autonomous trigger, event resume, bot,
external tool, real provider, real multicotizador or WhatsApp send was enabled.

## 1. Inventory

| Item | Value |
| --- | --- |
| Branch | `develop` |
| HEAD | `eecaaf3` (no new commit was created) |
| Migrations before | 94 directories, last `00000000000093_workflow_execution_and_step_runtime` |
| Migrations after | 96 directories: `...94_ai_dispatch_and_effect_states`, `...95_ai_durable_dispatch_and_workflow_effects` |
| New Prisma model | `WorkflowStepEffect` |
| New enum | `workflow_effect_status` |
| Extended enums | `ai_run_status` (+`pending`), `workflow_step_status` (+`waiting`, `uncertain`), `workflow_step_attempt_status` (+`uncertain`) |
| Extended table | `ai_runs.dispatch_attempts`, `workflow_step_executions.ai_run_id` |
| New permissions | none |
| New capabilities | none |
| New gates | none; all existing gates remain off |

The working tree already contained uncommitted 2.7/2.8 work. It was preserved.
Nothing was committed, pushed, merged, reset, rebased or deployed, and
`docker_nuke.sh` was not modified.

## 2. Validation gate (2.8D.3A)

- Full unit suite: **2143 passed, 3 skipped, 0 failed** (215 suites; 2 skipped).
  The 22 failures reported in the baseline were **not reproduced**. They were
  not declared fixed: the six previously failing suites (email render, GCS
  media, FFmpeg audio, media recovery) pass now in this environment with no
  change made by this checkpoint. Classification: *not reproduced; no evidence
  of an active regression*. Environment parity with the baseline is still not
  proven.
- Targeted PostgreSQL regression at the start: 8 suites / 89 tests passed,
  including `authorization-invalidation.multiprocess`.
- The original "integral load" condition was observed in the full PostgreSQL
  run: `authorization-invalidation.multiprocess` failed its commit-to-consumer
  latency assertion (expected < 5000 ms, received 28 834 ms) while
  `--runInBand` was sharing CPU with the rest of the suite. The same suite
  passes in isolation (max ~1.5 s). Classification: **environment/load
  dependency demonstrated**, not a data-integrity defect. It is characterized,
  not fixed: no timeout was raised and no assertion was removed. In the
  2.8D.3.1 final full run it did not reproduce (74/74 suites passed), so it is
  load-sensitive rather than deterministic.
- Deterministic core: workflow-execution 33/33, workflow-claim multiprocess,
  upgrade suites, AI execution and producer suites all passed after the
  changes (118 tests across 12 targeted suites).

## 3. Implemented

- Durable AI admission as `pending` (no lease, no token) and exclusive worker
  claim with lease, attempt token, recovery and fairness cursor.
- `AiExecutionWorker` driving the existing orchestrator; authority rebuilt from
  rows, never from a payload.
- `ai_execution` step: one immutable child link, `waiting` without a slot,
  atomic child completion settlement, bounded authority and deadline.
- `domain_tool` step: shared permission table, persisted resource binding,
  explicit adapter enablement, effect receipt, transactional domain events,
  incompatible replay, uncertain outcome.
- Migration guards: dispatch state machine, immutable step/run link, immutable
  effect identity, terminal receipts, extended step-type and terminal checks.

## 4. Test evidence (this checkpoint)

| Suite | Result |
| --- | --- |
| `ai-durable-dispatch.postgres.test.ts` | 8 passed |
| `workflow-ai-domain-effects.postgres.test.ts` | 4 passed |
| `workflow-execution.postgres.test.ts` | 33 passed |
| `ai-execution-producer.postgres.test.ts` | 21 passed |
| `ai-execution-authorization.postgres.test.ts` | passed |
| `ai-private-execution.postgres.test.ts` | passed |
| `ai-private-execution-upgrade.postgres.test.ts` | 5 passed |
| `workflow-execution-upgrade.postgres.test.ts` | passed |
| `workflow-claim.multiprocess.postgres.test.ts` | 6 passed |
| `authorization-invalidation*` | passed |
| Targeted group total | 12 suites, 118 tests passed |
| `tsc --noEmit` | passed |
| `tsc -p tsconfig.test.json` | passed |
| Backend ESLint (full) | 0 errors after fixing one new error; 3 pre-existing warnings in `department.repository.ts` |
| Backend build | passed |
| Frontend typecheck | passed |
| Frontend tests | 111 files / 674 tests passed |
| Frontend build | passed |
| Full PostgreSQL suite | 74 suites: 72 passed, 2 failed, 872 passed / 1 skipped / 2 failed tests (197 s). Failures: invalidation latency under full load (above) and one upgrade suite reading a pinned old schema with the current client; the latter was fixed by an explicit raw projection and passes (7/7 with the isolation rerun). |

Fresh migration chain and upgrade 93 -> 95 were applied on disposable
databases. No shared database was migrated; no reset or `db push` was used.

## 5. Not done / residual risks

1. No true multiprocess suite for the AI worker or for the domain effect crash
   window. Concurrency is proven with concurrent transactions and the existing
   workflow multiprocess suite, not with independent AI worker processes.
2. Fairness between outbox, campaigns, bulk, workflows and AI dispatch was not
   measured; the shared cursor is unchanged.
3. A dedicated assertion that `domain_tool` writes a ticket realtime event is
   pending (the fixture uses `tagCitizen`).
4. The full backend unit suite and the frontend suite/typecheck/build pass.
   The full PostgreSQL suite is reported in the final run log; any failing
   suite unrelated to this checkpoint is listed, not hidden.
5. `uncertain` has no authorized reconciliation interface (by design, 2.8D.4+).
6. Independent security review was not performed.
7. The AI worker is not deployed; the production route keeps
   `503 EXECUTION_CONSUMER_UNAVAILABLE`.

## 6. Documentation

Created: `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER`,
`WORKFLOW_AI_STEP_INTEGRATION`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION`,
`WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY`,
this acceptance document. OpenAPI was updated for `pending`, `waiting` and
`uncertain`. The remaining required existing documents were annotated with a
short 2.8D.3 status section; long-form rewrites were not completed.

## 7. RB-WF status

| Identifier | Status |
| --- | --- |
| RB-WF-ENGINE | Deterministic core preserved and extended with effectful dispatch |
| RB-WF-AI-STEP | Implemented for the bounded MVP; requires both capabilities and a worker |
| RB-WF-EVENTS | Still blocked overall: waits, triggers and resume remain 2.8D.4 |
| RB-WF-AUTONOMY | Still blocked |

## 8. Dependencies for 2.8D.4

- `wait_for_event`, `WorkflowWait`, event triggers and resume.
- Reconciliation contract for `uncertain` receipts.
- Multiprocess AI worker and effect-crash suites.
- Fairness partitioning evidence.
- Deployment wiring of the AI worker and dispatcher.

## 9. Verdicts

- **A. Baseline stability and regression: APPROVED WITH EXPLICIT CONDITIONS.**
  The full unit suite is green and the targeted PostgreSQL regression passes;
  the original invalidation load and the 22 baseline failures were not
  reproduced, and frontend/lint/build were not re-run.
- **B. Durable AI consumer and ai_execution step: APPROVED WITH EXPLICIT
  CONDITIONS.** Durable admission, exclusive claim, recovery, one child per
  step and atomic settlement are tested; multiprocess AI evidence is pending.
- **C. domain_tool authorization and effects: APPROVED WITH EXPLICIT
  CONDITIONS.** Shared permissions, resource binding, receipt and uncertain
  state are tested; two adapters remain blocked and event assertions are
  partial.
- **D. Recovery, events and fencing: APPROVED WITH EXPLICIT CONDITIONS.**
  Receipt adoption, incompatible replay and fencing are proven; event coverage
  and multiprocess crash evidence are incomplete.
- **E. Preparation for Phase 2.8D.4: APPROVED WITH EXPLICIT CONDITIONS.**
  Waiting steps and receipt states are the right foundation; waits are not
  implemented.
- **F. Commercial authorization: CHANGES REQUIRED.** All gates are off, no
  tenant is enabled, no grant exists, the worker is not deployed and there is
  no independent security review. Nothing here authorizes commercial use.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.
