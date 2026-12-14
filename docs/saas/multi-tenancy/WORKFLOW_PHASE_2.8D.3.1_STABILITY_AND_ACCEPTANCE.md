# Workflow Phase 2.8D.3.1 Stability and Acceptance

Phase 2.8D.3.1 stabilizes and verifies Phase 2.8D.3. Phase 2.8D.4 was not
started: no wait, autonomous trigger, `WorkflowWait` or event resume exists.

## 1. Inventory

| Item | Value |
| --- | --- |
| Branch | `develop` |
| HEAD | `eecaaf3` (no new commit) |
| Working tree before | 90 modified, 2 deleted, 88 untracked |
| Last migration | 95 (`00000000000095_ai_durable_dispatch_and_workflow_effects`) |
| New migrations here | none |
| Models / enums | 79 / 52 |

The two deleted files are `backend/src/controllers/admin-ai.controller.ts` and
`backend/src/repositories/admin-ai.repository.ts`. They were already absent
from the working tree in the reported baseline; they were not restored or
removed by this checkpoint. `docker_nuke.sh` was not modified.

## 2. Validation gate

Re-verified with the real PostgreSQL runner:

| Suite | Result |
| --- | --- |
| `ai-durable-dispatch.postgres` | 17 passed (9 single-process + 8 multiprocess) |
| `workflow-ai-domain-effects.postgres` | 10 passed (5 single-process + 4 effect multiprocess + ticket events) |
| `ai-execution-producer.postgres` | 21 passed |
| `workflow-execution.postgres` | 33 passed |
| `workflow-claim.multiprocess.postgres` | 6 passed |
| `ai-private-execution*.postgres` | passed |
| `workflow-execution-upgrade.postgres` | passed |
| Fresh chain and upgrade 93 -> 95 | applied on disposable databases |

The upgrade suite that used the current Prisma client against a database
pinned at an older migration was corrected with an explicit raw projection;
that is a test/client mismatch, not a product defect.

## 3. P0 results

### Heartbeat
`renewLease` is token-fenced, uses the PostgreSQL clock, clamps to the absolute
deadline and never touches counters. The worker renews at `lease/3`, aborts on
failure and clears the timer in `finally`. A long call completes only with the
heartbeat; without it the run is fenced. See
`AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`.

### Multiprocess AI worker
Eight scenarios run in independent Node processes (exclusive claim, crash after
claim, prolonged call, killed worker, late worker, cancellation, revocation,
deadline). See `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

### Multiprocess effect crash
Four scenarios run in independent processes: crash before the effect, crash
between confirmed receipt and checkpoint, confirmed checkpoint, and a late
writer fenced after another process recovered. No domain mutation was
duplicated; identity and request hash were preserved.

### Ticket events
A `domain_tool` `closeTicket` writes the ticket closed event through the
transactional notifier in the same transaction as the ticket update and the
receipt. Replay adopts the receipt and writes no second event. Tenant and
conversation ownership are asserted.

### Parent-child
The in-process suite proves a pending child is cancelled with the parent, the
step is cancelled and the worker then finds no work. AI multiprocess tests
prove cancellation/revocation during a long call and that a late worker cannot
renew or invoke tools. A dedicated multiprocess parent-interrupted/child-
completed scenario is still pending.

## 4. P1 results

| Area | Result |
| --- | --- |
| Invalidation under load | Reproduced once: 28 834 ms vs 5 000 ms under full-suite load; passes in isolation (max ~1.5 s) and passed the final full run. Classification: load-sensitive flake / environment contention, not a data-integrity defect. Authoritative checks still deny revoked operations. No timeout was raised and no assertion removed. |
| Fairness across classes | **Not measured.** The shared cursor is unchanged and no global fairness is claimed. |
| Adversarial matrix | Partially covered: foreign resources, unbound/disabled tools, incompatible replay, schema/credential rejection, cancellation and revocation. A full malicious-model matrix (tenant switch, arbitrary code, prompt injection continuation) is not complete. |
| Uncertain state | Terminal, non-reactivatable, no successor, evidence preserved; direct SQL cannot revive a settled receipt (guard trigger). No reconciliation UI. |

## 5. Regression (this run)

| Command | Result |
| --- | --- |
| `prisma validate` / `generate` | exit 0 |
| Backend typecheck / test typecheck | exit 0 |
| Full backend unit suite | 213/215 suites passed, 2 skipped; 2145 passed, 3 skipped, 0 failed |
| Full PostgreSQL suite | 74/74 suites passed; 889 passed, 1 skipped, 0 failed |
| Backend lint | exit 0; 0 errors, 3 pre-existing warnings |
| Backend build | exit 0 |
| Frontend typecheck | exit 0 |
| Frontend suite | 111 files, 674 tests passed |
| Frontend build | exit 0 |

Numbers are only those of this run; no previous checkpoint figure is reused.
The invalidation-under-load failure was reproduced once earlier in this
checkpoint and did **not** reproduce in the final full PostgreSQL run, so it is
classified as a load-sensitive flake, not a deterministic product defect. No
timeout was raised and no assertion was removed.

## 6. RB-WF status

| Identifier | Status |
| --- | --- |
| RB-WF-ENGINE | Preserved; effectful steps integrated |
| RB-WF-AI-STEP | Bounded MVP with heartbeat and multiprocess evidence |
| RB-WF-EVENTS | Still blocked overall: waits, triggers and resume are 2.8D.4 |
| RB-WF-AUTONOMY | Still blocked |

## 7. Residual risks

1. Fairness across work classes is unmeasured.
2. The invalidation latency under full load is characterized but not fixed.
3. The adversarial matrix is incomplete.
4. Parent-child multiprocess interruption is partially covered.
5. Uncertain outcomes have no authorized reconciliation yet.
6. No independent security review.
7. The AI worker and dispatcher are not deployed; all gates remain off.

## 8. Verdicts

- **A. AI worker stability:** APPROVED WITH EXPLICIT CONDITIONS. Heartbeat,
  fencing, late-writer rejection and multiprocess claims are proven; a
  provider-specific cancellation contract remains local-only.
- **B. Distributed effect atomicity and recovery:** APPROVED WITH EXPLICIT
  CONDITIONS. Real processes prove no duplicate mutation and receipt adoption;
  uncertain outcomes are tested in-process only.
- **C. Domain events and authorization:** APPROVED WITH EXPLICIT CONDITIONS.
  Ticket events commit with the effect and are not duplicated; the broader
  event matrix and parent-child multiprocess case remain partial.
- **D. Regression, fairness and invalidation:** APPROVED WITH EXPLICIT
  CONDITIONS / fairness BLOCKED BY INSUFFICIENT EVIDENCE. Regression is
  documented; fairness is unmeasured; invalidation is contained.
- **E. Preparation for Phase 2.8D.4:** APPROVED WITH EXPLICIT CONDITIONS.
- **F. Commercial authorization:** CHANGES REQUIRED. All gates off, no worker
  deployed, no security sign-off.
