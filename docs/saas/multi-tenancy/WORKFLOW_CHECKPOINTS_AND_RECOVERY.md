# Workflow Checkpoints and Recovery (Phase 2.8D.2)

Status: implemented for deterministic steps. Effectful-tool recovery is 2.8D.3.

## 1. Checkpoint transaction

A successful step commits, in one transaction:

1. the attempt becomes `succeeded` (conditional on token, running state, lease);
2. the logical step becomes `succeeded` with its output, output hash and, for a
   condition, the persisted branch decision;
3. the DAG is re-evaluated under the execution lock and successors move to
   `ready`, `skipped` or `blocked`;
4. if a `finish` step succeeded, the execution becomes `succeeded` and stores
   the authorized result and its hash.

There is no partial checkpoint: either every item commits or none does.

### Physical enforcement

Two deferred constraint triggers close the gap between "attempt says success"
and "step says success":

- a `succeeded` attempt requires the same transaction to have persisted a
  `succeeded` step with an output;
- a `succeeded` step requires a `succeeded` attempt.

A late writer cannot produce a checkpoint because it cannot update the attempt
(token, lease and status are rechecked under `FOR UPDATE`).

## 2. Successors are never created

All logical step rows exist from admission. "Enabling a successor" is a state
transition on an existing row guarded by `UNIQUE(execution_id, step_id)`, so a
recovery cannot create a duplicate successor. The step table has exactly one row
per graph node for the whole life of the execution.

## 3. Recovery matrix

| Situation | Action |
| --- | --- |
| Attempt running, lease valid | Nothing |
| Attempt running, lease expired, no checkpoint | Attempt `expired`; step `ready` if budget remains, else failed |
| Attempt running, lease expired, step already succeeded | Attempt `expired`; checkpoint kept |
| Step terminal | Never re-run, never reset |
| Execution cancelled | Steps cancelled; attempts abandoned |
| Execution revoked | Steps cancelled; attempts abandoned |
| Budget exhausted | Step failed; execution failed (`attempt_budget_exhausted`) |
| Result uncertain | Not represented for deterministic steps; 2.8D.3 must model it |

Recovery never resets the deadline, the attempt counter or the failure counter,
and never revives a terminal execution.

## 4. Idempotency and replay

- Admission idempotency is `(tenant, actor, definition, idempotency key)` with a
  canonical request hash. Same hash -> same execution; different hash -> 409.
- A recovered job is the same execution, never a new one.
- A confirmed checkpoint is recognized and not repeated.
- A stale attempt cannot overwrite a newer or terminal state.

## 5. Cancellation and revocation

Cancellation is authorized (`tenant.workflows.execution.cancel`), tenant-scoped
and idempotent. It stops new steps and fences a running attempt. It does not
promise to reverse confirmed outputs.

Revocation is detected by live revalidation, not by a persisted snapshot. It is
distinct from cancellation (`revoked` vs `cancelled`) and carries the cause in
`stop_reason` (`permission_revoked`, `membership_inactive`, `capability_disabled`,
`global_gate_disabled`, ...).

## 6. Deadline and budget

The deadline is fixed at admission and immutable. An execution past its deadline
is failed with `deadline_exceeded`; its non-terminal steps are blocked and its
running attempts failed. The attempt budget is per step and preserved across
recovery.

## 7. Evidence

- `workflow-execution.postgres.test.ts`: checkpoint confirmation, stale token,
  lease loss, recovery, no duplicate successors, cancellation race, revocation,
  deadline, budget preservation.
- `workflow-claim.multiprocess.postgres.test.ts`: crash before/after checkpoint,
  late writer, restart, concurrent cancellation across processes.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 update

- Event consumption is a checkpoint: event consumed, wait consumed, step succeeded and
  DAG reconciliation commit in one transaction.
- Deferred constraint triggers require a consumed wait to have a succeeded step and a
  succeeded `wait_for_event` step to be backed by a consumed wait.
- A killed consumer rolls back completely (real multiprocess evidence); a duplicate
  event after commit finds no active wait and creates no second checkpoint.
- Recovery sweeps repair waits whose parent or step settled, and match events that
  committed before their wait.
