# Workflow Durable Waiting (Phase 2.8D.4)

Status: implemented for `wait_for_event` with a conversation-bound, tenant-owned
event. No autonomous trigger starts a workflow.

## 1. Two different durable dependencies

| Concept | Meaning | Identity | Holds a lease? |
| --- | --- | --- | --- |
| Step `waiting` (2.8D.3) | A child `AiRun` or a domain effect was durably admitted and is in progress | `workflow_step_executions.ai_run_id` / effect receipt | No |
| `WorkflowWait` (2.8D.4) | The workflow needs a **business event** from outside the engine | `workflow_waits` row, one per logical step | No |

They share the word "waiting" but not the mechanism. A child AI run is settled by
the AI worker; a business wait is settled by a validated event. Neither occupies
a concurrency slot while it is open.

## 2. `WorkflowWait` fields

| Field | Why it exists |
| --- | --- |
| `id` | Stable wait identity; the HTTP surface exposes it, the repository never treats it as authorization. |
| `tenant_id` | Explicit owner. Composite FKs make a foreign step or execution impossible. |
| `execution_id` | The aggregate the wait belongs to. |
| `step_execution_id` | The **logical** step instance. Partial unique index `(step_execution_id) WHERE status = 'waiting'` means a retry reuses the wait instead of creating a second live one. |
| `step_id` | Denormalized logical graph id for identity and diagnostics; a trigger requires the step row to match. |
| `event_type` | Closed catalogue value. It is not a free string chosen by a model or a user. |
| `resource_kind` / `resource_id` | The tenant-owned resource the event must target. The MVP admits `conversation` only, bound to the execution's source message. |
| `correlation_key` | Canonical SHA-256 of tenant + execution + step + event type + resource. It never derives from a phone number or a display name. Unique per tenant. |
| `expected_schema` | Bounded JSON schema snapshot: the definition's `inputSchema` or the catalogue default. It is validated again at consumption. |
| `not_before_at` | First claim of the logical step. Older events are historical and never consumed. |
| `status` | Closed one-way state machine (§3). |
| `consumed_event_id`, `payload`, `payload_hash`, `consumed_at` | Immutable evidence of the one consumed event and its validated payload. |
| `stop_reason` | Why the wait ended without an event (`expired`, `cancelled`, `revoked`). |
| `resumed_by_user_id` | Evidence of a manual actor. It never transfers authority. |
| `created_at`, `expires_at`, `updated_at` | Bounded lifetime. `expires_at` never exceeds the execution deadline. |

## 3. Closed state machine

```
waiting -> consumed
        -> expired
        -> cancelled
        -> revoked
```

- A consumed wait never returns to `waiting`, and its event, payload and
  timestamp are immutable (guard trigger).
- An expired wait is never reactivated automatically; a late event is kept as
  evidence but cannot revive it.
- A cancelled wait accepts no new event.
- A revoked wait keeps no authority. Terminal waits cannot be updated at all,
  and no wait or event row can be deleted.
- `uncertain` is not a wait state: an uncertain effect is a step/execution
  outcome that blocks the workflow; a wait is then closed as cancelled and never
  resumes the uncertain step.

## 4. Suspension is one transaction

When a worker claims a `wait_for_event` step, `suspendOnWait` commits together:

1. the `WorkflowWait` row (idempotent on the active step identity);
2. the step status `running -> waiting`;
3. the attempt `running -> abandoned` (no failure, no retry budget consumed);
4. the release of the claim/lease.

The execution stays `running`. No transaction is held open during the wait, no
heartbeat runs, and the worker immediately claims other eligible work. A crash
before this commit leaves the claim recoverable; a crash after it leaves a
durable wait that a later worker can match.

## 5. DAG semantics

The wait is an ordinary node: successors stay `pending` until it is settled,
while unrelated branches may continue. There is no cycle representing a wait and
no ambiguous "pause the whole graph" rule. If a branch finishes while another
branch waits, the finish can only succeed the execution if the DAG policy says
so; a terminal execution closes open waits as `cancelled`.

## 6. Bounds

- Execution deadline: 15 minutes by default, 60 maximum. A wait is capped by
  `min(now + timeoutSeconds, deadline_at)`; the deadline is never extended by a
  wait or a resume.
- Step timeout: 1 to 86 400 seconds at the definition, still capped by the
  deadline.
- Payload: 16 KiB durable, 32 KiB step output.
- Open executions per tenant (25) already bound the number of executions; each
  execution has at most 50 logical steps, so waits are bounded without a second
  admission counter. No accepted wait is deleted under saturation.
- Human waits longer than 60 minutes need a later, explicitly approved
  extension; this checkpoint does not silently suspend the deadline.
