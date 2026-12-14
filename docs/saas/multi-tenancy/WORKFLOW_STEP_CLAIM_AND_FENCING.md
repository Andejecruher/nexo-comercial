# Workflow Step Claim and Fencing (Phase 2.8D.2)

Status: implemented with PostgreSQL coordination and multi-process evidence.

## 1. Claim protocol

A worker claims one step in a single transaction:

```sql
WITH candidate AS (
  SELECT s.id
  FROM workflow_step_executions s
  JOIN workflow_executions e ON e.id = s.execution_id
  JOIN tenants tn ON tn.id = e.tenant_id AND tn.status = 'active'
  LEFT JOIN tenant_work_scheduler t ON t.tenant_id = e.tenant_id
  WHERE s.status = 'ready'
    AND e.status IN ('pending', 'running')
    AND (e.deadline_at IS NULL OR e.deadline_at > clock_timestamp())
    AND (t.deferred_until IS NULL OR t.deferred_until <= clock_timestamp())
    AND (SELECT count(*) ... running steps of the tenant) < :limit
  ORDER BY COALESCE(t.last_served_at, to_timestamp(0)) ASC, e.tenant_id, s.id
  FOR UPDATE OF s SKIP LOCKED
  LIMIT 1
)
UPDATE workflow_step_executions s SET status = 'running',
  attempt_count = attempt_count + 1, ...
FROM candidate c WHERE s.id = c.step_id
RETURNING ...;
```

Then, in the same transaction:

1. the execution moves to `running` (or aborts the claim if it became
   terminal);
2. an attempt row is inserted with `attempt_token = gen_random_uuid()` and
   `lease_expires_at = clock_timestamp() + interval`;
3. the fairness cursor records the tenant as served.

`SKIP LOCKED` plus the partial unique index on running attempts is the physical
exclusion: two processes can never own the same step. No in-process lock is
treated as a distributed guarantee, and no transaction stays open during step
processing (the claim commits before execution).

## 2. Leases and fencing

- Leases use the PostgreSQL clock (`clock_timestamp()`), never the worker clock.
- The attempt token is a UUID, not a timestamp. Timestamps are evidence, not the
  fencing token.
- Renewal is conditional on `status = 'running'`, the token and a still-valid
  lease.
- Confirmation locks attempt, step and execution, then requires: token match,
  attempt still running, lease still valid, execution still non-terminal.
- A late writer that lost its lease or whose attempt was expired/replaced gets
  `fenced` and cannot write a checkpoint. The stale attempt is preserved.

## 3. Recovery of abandoned attempts

`recoverExpired` processes a bounded batch of `running` attempts whose lease
expired:

1. mark the attempt `expired` (evidence, no deletion);
2. lock its step and execution;
3. if the execution is terminal, cancel a non-terminal step and stop;
4. if the step already has a confirmed checkpoint, do nothing;
5. otherwise, if the attempt budget is exhausted, fail the step and the
   execution;
6. otherwise return the step to `ready` without resetting `attempt_count`,
   `max_attempts`, deadline or failure counters.

A deterministic step has no external effect, so it is safely recalculable. An
effectful tool recovery belongs to 2.8D.3.

## 4. Fairness

The existing `TenantWorkScheduler` cursor is shared, not duplicated. It is a
round-robin cursor keyed by tenant, so a workflow claim rotates tenants exactly
like outbox work. A deferred tenant is delayed, never deleted. A suspended
tenant is excluded from the candidate query.

The cursor is intentionally **not** partitioned per work class in this
checkpoint: one cursor per tenant is the smallest correct unit and a second
cursor without evidence of interference would be a parallel scheduler. If
workflow and outbox traffic starve each other in production, partitioning the
cursor by class is the documented next step.

## 5. Backpressure and concurrency

- Admission: bounded open executions per tenant (`maxOpenExecutionsPerTenant`,
  default 25). A saturated tenant gets `429 WORKFLOW_EXECUTION_BACKPRESSURE`;
  accepted work is never deleted.
- Claim: bounded concurrently running steps per tenant
  (`maxRunningStepsPerTenant`, default 5).
- Execution: deadline and per-step attempt budget.
- Normal deferrals (lease loss, no ready work) do not consume the failure
  budget; only failed step outcomes increment `failure_count`.
- There is no busy loop: the worker claims one step per iteration and stops when
  there is nothing ready.

## 6. Revocation and cancellation

Before a step runs, the runner revalidates tenant status, membership, user,
permission, capability, definition and the global gate. A failure revokes the
execution. The checkpoint repeats the check under lock, so a revocation from
another connection cannot be overwritten by a worker that already executed.

Cancellation locks the execution, moves it to `cancelled`, cancels pending /
ready / running steps and abandons running attempts. A stale attempt cannot
overwrite a cancelled step. Already confirmed results are never reversed.

## 7. Multi-process evidence

`workflow-claim.multiprocess.postgres.test.ts` spawns independent Node
processes with their own Prisma connections and demonstrates:

- exactly one of two processes claims the same ready step;
- a crash before the checkpoint is recovered with attempt 2 (attempt 1 stays
  `expired`);
- a checkpoint confirmed before a crash persists and its late replay is fenced;
- a late writer is fenced after lease recovery while the fresh attempt confirms;
- a process holding a claim is fenced when the execution is cancelled
  concurrently;
- asymmetric tenant demand is served by two draining processes with no step
  confirmed twice.
