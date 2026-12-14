# Workflow Phase 2.8D.4 Acceptance

Phase 2.8D.4 implements durable waiting, event correlation and authorized
resume. Phase 2.8D.5 was not started. No autonomous trigger, bot, messaging,
external tool, real multicoter or commercial workflow was enabled.

## 1. Inventory

| Item | Reported baseline | Final effective |
| --- | --- | --- |
| Branch / HEAD | `develop` / `eecaaf3` | `develop` / `eecaaf3` (no commit) |
| Modified | 93 | 94 |
| Deleted | 2 | 2 (`admin-ai.controller.ts`, `admin-ai.repository.ts`, pre-existing) |
| Untracked | 93 | 109 |
| Models / enums | 79 / 52 | 82 / 54 |
| Migration directories | 96 (last 95) | 97 (last 96) |
| New migrations | none | `00000000000096_workflow_waits_and_event_resume` |

`docker_nuke.sh` was not modified. No previous migration was modified. No commit,
push, merge, reset, rebase or deployment was performed.

## 2. Scope delivered (2.8D.4A-F)

- **A. Validation gate:** the 2.8D.3.1 essentials were re-run and the pending
  multiprocess parent-interrupted/child-completed scenario was completed.
- **B. Model and migration:** `WorkflowWait`, `workflow_event_catalog`,
  `workflow_event_inbox`, guard triggers, composite FKs, partial unique indexes,
  deferred checkpoint triggers.
- **C. Durable suspension:** wait row + step `waiting` + abandoned attempt in one
  transaction; no lease, no slot, no retry-budget consumption.
- **D. Events and resume:** closed catalogue, durable inbox, temporal window,
  idempotent correlation, authorized consumption, atomic checkpoint, manual
  resume HTTP with a catalogue-only permission.
- **E. Expiration, cancellation, revocation, concurrency and multiprocess
  recovery.**
- **F. HTTP surface, tests, regression, documentation and OpenAPI.**

## 3. Migration 96

Additive only. It creates the wait and event model, replaces the step-type check
to include `wait_for_event`, replaces the succeeded-step checkpoint assertion so a
consumed wait can back a wait step, and inserts `tenant.workflows.execution.resume`
catalogue-only (no role, membership or Owner grant). It seeds only the closed
catalogue and enables no tenant, capability, workflow or bot. The conceptual
six-table ADR-007 model remains sufficient: the wait is a dependency of a step,
not a second execution aggregate, and the event inbox is the minimal durable
correlation source (the realtime outbox is client transport, not authority).

Fresh chain applied on a disposable database. Upgrade 95 -> 96 verified with real
execution evidence preserved.

## 4. Specific tests (real counts)

| Suite | Tests |
| --- | --- |
| `workflow-waits.postgres.test.ts` | **34 passed** |
| `workflow-waits-upgrade.postgres.test.ts` | **4 passed** |
| Parent-interrupted / child-completed AI multiprocess scenario (`workflow-ai-domain-effects.postgres.test.ts`) | **1 passed** (11 in the file) |
| Workflow unit tests (wait schema, wait/runnable boundary) | **59 passed** in the workflow unit folder |

38 wait/upgrade tests in total (the earlier count of 37 plus the adversarial
uncertain-outcome test added at closure). Every number is from this run.

### Guarantee -> evidence

| # | Guarantee | Evidence |
| --- | --- | --- |
| 1 | Authorized wait | `suspends on a wait...`, reference workflow |
| 2 | Default off | capability/gate paths; `refuses consumption when the operational gate is off`; no grant in upgrade test |
| 3 | Physical ownership | composite FKs, guard triggers; `refuses a wait for a foreign execution or a non-wait step` |
| 4 | Foreign wait rejected | opaque 404 read/resume tests |
| 5 | Foreign event rejected | `rejects an event whose resource is not owned by the tenant` |
| 6 | Same tenant, other resource | `never consumes an event of another conversation...` |
| 7 | Invalid correlation | blocked catalogue, resource binding tests |
| 8 | Invalid payload | `rejects an invalid payload...` |
| 9 | Wait registered once | partial unique index test |
| 10 | Worker and slot released | no running attempt test |
| 11 | Valid event consumed | `consumes a matching event...` |
| 12 | Compatible replay | inbox external-id test, manual resume replay |
| 13 | Incompatible replay | same tests (conflict) |
| 14 | Event before wait | `records an event before the wait commits...` |
| 15 | Event after wait | main consumption tests |
| 16 | Late event | `records a late event but never revives an expired wait` |
| 17 | Duplicate event | replay and no-fanout tests |
| 18 | Two concurrent consumers | multiprocess `two independent consumers...` |
| 19 | Two concurrent events | `does not fan out one event to two waits...` (one wait, one event) |
| 20 | Crash before commit | multiprocess `a consumer killed while blocked...` |
| 21 | Crash after commit | multiprocess `a consumer started after the commit...` |
| 22 | Recoverable checkpoint | same tests + `recoverWaitingChildren` parent scenario |
| 23 | No duplicate successors | post-commit consumer test, duplicate replay |
| 24 | Prior effects not repeated | prepare step attempt count preserved; one `AiRun` |
| 25 | Expiration | timeout 1 s test |
| 26 | Cancellation | `cancels an active wait...` |
| 27 | Revocation | `revokes a wait when authority disappears...` |
| 28 | Original actor without permission | `never transfers authority...` |
| 29 | Unauthorized manual resume | `denies an actor without the resume permission` |
| 30 | DTO without secrets | allowlisted keys test |
| 31 | Deadline not reset | `preserves the execution deadline...` |
| 32 | Budget preserved | same test (attempt/failure counters) |
| 33 | Uncertain not reactivated | `leaves an uncertain step and its blocked execution untouched` |
| 34 | Autonomous triggers blocked | blocked catalogue admission/ingestion; no trigger producer |
| 35 | Fresh and upgrade | wait suite (fresh) + upgrade suite (95 -> 96) |

## 5. Regression (this run)

| Command | Result |
| --- | --- |
| `prisma validate` / `generate` | valid / exit 0 |
| Fresh migration chain | applied |
| Upgrade 95 -> 96 | 4/4 tests passed |
| Backend `typecheck` | exit 0 |
| Backend `typecheck:test` | exit 0 |
| Backend `lint` | exit 0; 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend `build` | exit 0 |
| Backend unit suite (`npm test`) | 213 passed suites (2 skipped); **2147 passed, 3 skipped, 0 failed** |
| PostgreSQL suite (full, final run after the last test addition) | 76/76 suites; **928 passed, 1 skipped, 0 failed** |
| Wait multiprocess scenarios | 3 passed |
| Frontend suite | 111 files, **674 passed** |
| Frontend typecheck | exit 0 |
| Frontend build | exit 0 |

The first backend invocation failed 22 tests only because it was run without the
project's `NODE_OPTIONS=--experimental-vm-modules`; the official `npm test`
command passed. That was an invocation error, not a product defect, and no
assertion was changed.

One pre-existing PostgreSQL test (`ai-durable-dispatch`: deadline while
heartbeating) failed deterministically. Measured cause: an independent ts-node
child needs ~4.7 s to start while the test allowed 1.5 s, so the deadline elapsed
before the child reached its barrier. The timing setup was corrected (deadline
and release after it); every assertion was preserved and the suite now passes.

## 6. RB-WF status

| Identifier | Status |
| --- | --- |
| RB-WF-ENGINE | Preserved |
| RB-WF-AI-STEP | Preserved |
| RB-WF-EVENTS | Partially closed: durable waits, correlation, resume, expiry and cancellation implemented; no autonomous event producer enabled |
| RB-WF-AUTONOMY | **Blocked** |

## 7. Residual risks

1. Fairness across work classes is still not measured.
2. The adversarial matrix is broader but not complete.
3. Uncertain effects still have no authorized administrative reconciliation.
4. Invalidation latency under full load remains a characterized limitation;
   authoritative checks still deny revoked operations.
5. No independent external security review.
6. Workers and the AI dispatcher are not deployed; all gates are off.
7. The enabled event catalogue has one type; inbound providers remain blocked.
8. Retention/legal periods for waits and events are not decided; deletion is
   forbidden until then.

## 8. Verdicts

- **A. Wait ownership and persistence: APPROVED.**
- **B. Correlation and authorized resume: APPROVED.**
- **C. Expiration, cancellation and recovery: APPROVED.**
- **D. Trigger fundamentals and autonomous containment: APPROVED WITH EXPLICIT
  CONDITIONS** (persisted autonomous policy, approval, separation of duties and
  revocation semantics are still design-only; `RB-WF-AUTONOMY` stays blocked).
- **E. Preparation for Phase 2.8D.5: APPROVED WITH EXPLICIT CONDITIONS**
  (fairness measurement, uncertain reconciliation, broader adversarial matrix and
  retention policy remain).
- **F. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.** No tenant,
  workflow, bot, trigger, messaging capability or external tool is enabled;
  commercial rollout needs a separate product decision and independent review.

## 9. Dependencies for Phase 2.8D.5

- Fairness measurement across outbox, campaigns, bulk, workflows and AI.
- Administrative reconciliation of uncertain effects.
- A persisted autonomous trigger policy if any automation is ever approved.
- A broader event catalogue and producer integration (inbound provider, 2.8E).
- Independent security review and retention decisions.
