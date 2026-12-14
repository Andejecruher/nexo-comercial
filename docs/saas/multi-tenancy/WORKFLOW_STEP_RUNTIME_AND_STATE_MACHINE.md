# Workflow Step Runtime and State Machine (Phase 2.8D.2)

Status: implemented. Only deterministic step types execute in this checkpoint.

## 1. Three identities, three state machines

| Aggregate | Identity | Terminal states |
| --- | --- | --- |
| `WorkflowExecution` | one admitted run of a pinned version | `succeeded`, `failed`, `cancelled`, `revoked`, `blocked` |
| `WorkflowStepExecution` | one **logical** graph node per execution | `succeeded`, `skipped`, `failed`, `blocked`, `cancelled` |
| `WorkflowStepAttempt` | one physical claim/lease | `succeeded`, `failed`, `expired`, `abandoned`, `cancelled` |

A retry creates another **attempt**, never another logical step. There is exactly
one step row per graph step id (`UNIQUE(execution_id, step_id)`), created at
admission from the pinned graph, so a worker cannot re-type or duplicate it.

### Execution

```
pending -> running -> succeeded
                   -> failed
                   -> blocked
pending/running -> cancelled   (authorized cancellation)
pending/running -> revoked     (authority disappeared)
```

Terminal states never return to a non-terminal state (trigger-enforced).

### Step

```
pending -> ready -> running -> succeeded
                          -> failed -> ready (retry, budget left)
                          -> failed (budget exhausted)
pending -> skipped   (branch not selected / all dependencies skipped)
pending -> blocked   (dependency failed or selected branch has no data)
pending/ready/running -> cancelled (execution cancelled/revoked)
```

`skipped` is **not** `succeeded`. It settles control flow but provides no data.

### Attempt

```
running -> succeeded | failed | expired | abandoned | cancelled
```

At most one `running` attempt per step exists physically (partial unique index).
Attempt numbers are monotonic per step and never restart after recovery.

## 2. Semantics of each state

- `blocked` execution: no step can progress and there is no terminal success or
  failure (deadlock or no selected finish). It is not success.
- `revoked`: tenant, membership, permission, capability, definition or global
  gate disappeared while the execution was alive.
- `expired` attempt: the lease was lost. The attempt is evidence; the step may be
  recovered under its logical identity.
- `uncertain`: not a persisted state in this checkpoint. A deterministic step has
  no external effect, so a lost lease is always recalculable. Effectful tools
  (2.8D.3) need an explicit uncertain outcome.

## 3. Executable step types

| Type | Behavior |
| --- | --- |
| `validate_input` | Validates the entry input (start) or the `{input, steps}` document against the published bounded schema. Strict: unknown properties are rejected. |
| `transform_data` | Declarative `set`/`copy`/`default` on safe dotted paths. Missing `copy` source is a no-op; a later `default` can fill it. |
| `condition` | Closed operator grammar (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `and`, `or`, `not`, `exists`, `isEmpty`). The decision is persisted before successors are enabled. |
| `finish` | Resolves `outputPath`, validates the published output schema and persists the authorized result. |

Blocked in this checkpoint and rejected at admission:
`ai_execution`, `domain_tool`, `wait_for_event`, `external_tool`.

### Absent fields

A comparison with a missing operand is `false` for every operator, including
`neq`. `exists` and `isEmpty` are the explicit way to branch on absence.
Incompatible operand types fail the step with `WORKFLOW_CONDITION_INVALID`
instead of silently choosing a branch.

## 4. Determinism and safety

- No `eval`, `Function`, dynamic import, shell, filesystem, network or
  environment access.
- Paths are at most 8 segments and reject `__proto__`, `constructor` and
  `prototype`. Persisted documents are also checked for reserved keys.
- Bounded output per step (32 KiB), cumulative per execution (256 KiB) and final
  result (64 KiB).
- The step document is `{ input, steps }`: `steps` only contains outputs of the
  step's direct dependencies that succeeded. A skipped branch has no output.
- A worker cannot change the step type: the runner compares the persisted row
  with the pinned graph and fails on mismatch.

## 5. DAG evaluation policy

The graph is frozen by the published version. Evaluation is deterministic over
persisted states:

1. A step is **pending** while any dependency is non-terminal.
2. A step is **blocked** if a dependency is `failed`, `blocked` or `cancelled`.
3. A branch target is **skipped** when the condition decided the other branch.
4. `dependsOn` is an **inclusive join**: a step runs when every dependency is
   settled AND at least one succeeded. All-skipped dependencies produce
   `skipped`, never success.
5. A selected branch target whose dependencies were all skipped is **blocked**
   (`dependency_skipped`): the branch was chosen but its data does not exist.
6. If pending work remains, nothing is ready and nothing is running, the
   execution becomes `blocked` (`dag_deadlock`).
7. Success requires a `finish` step to succeed. "No more ready steps" is never
   success (`no_selected_finish`).

Condition steps persist `{ branch, selectedStepId, result }`. A recovery reads
the persisted decision and cannot choose another branch.

## 6. Limits

Existing definition limits are preserved (50 steps, 100 edges, depth 25,
64 KiB graph). New runtime limits (`workflow-data.ts`) are bounded and
configurable by explicit injection: 64 KiB input, 32 KiB step output, 256 KiB
cumulative output, 64 KiB result, 5 attempts default (max 20), 15 min default
deadline (max 60 min), 25 open executions per tenant and 5 running steps per
tenant. They are technical controls, not commercial plans.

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
## Phase 2.8D.4 update: `wait_for_event`

- `wait_for_event` is now a runnable step type. The runner suspends it through
  `suspendOnWait` instead of executing code.
- Step `waiting` has two documented causes: an internal child/effect (2.8D.3) and a
  business `WorkflowWait` (2.8D.4). A business wait is resumed to `succeeded` by the
  consumed event, not by a running attempt; the deferred checkpoint trigger accepts
  a succeeded `wait_for_event` step only when its wait is consumed.
- A wait step never consumes its retry budget while waiting. Suspension marks the
  attempt `abandoned`.
- Terminal execution states close open waits; a consumed wait is never reopened.
