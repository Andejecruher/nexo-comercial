# Workflow Wait Expiration and Recovery (Phase 2.8D.4E)

Status: implemented and verified in real PostgreSQL, including independent Node
processes.

## 1. Clocks and deadlines

| Clock | Owner | Can a wait extend it? |
| --- | --- | --- |
| Lease | `workflow_step_attempts.lease_expires_at` (PostgreSQL clock) | No: a wait has no lease. |
| Step deadline | execution `deadline_at` | No. |
| Execution budget | `max_step_attempts`, deadline | No: suspension abandons an attempt without a failure. |
| Wait expiration | `workflow_waits.expires_at` | No: capped by the execution deadline. |
| Workflow lifetime | execution row | No. |

Resuming never resets the deadline or the attempt counters. A workflow whose
deadline passed cannot start an effect even if the poller has not marked it yet:
consumption and preflight check `deadline_at <= clock_timestamp()` themselves.

## 2. Expiration

`expireWaits(limit)` runs in the worker loop and in bounded batches:

1. candidates: `status = 'waiting' AND expires_at <= clock_timestamp()`;
2. per candidate: lock the execution first, then the wait (the same order as
   cancellation and consumption, so no deadlock);
3. re-check the state under lock and the PostgreSQL clock;
4. if the execution is alive: wait `expired` (`wait_expired` or
   `deadline_exceeded`), step `failed`, DAG reconciled with the matching stop
   reason;
5. if the execution is terminal: wait `cancelled` (`execution_terminal`);
6. a concurrent event consumption or cancellation wins or loses atomically by
   the row lock; exactly one transition commits.

Expiration is **poll-driven**, not immediate. The HTTP resume path checks the
expiry authoritatively, so a late poller never lets an expired wait resume.

## 3. Cancellation and revocation

- Authorized cancellation locks the execution, terminalizes steps, attempts
  and open waits (`cancelled`), stops pending child runs, and preserves
  checkpoints and confirmed effects. A consumed wait is evidence and is never
  reversed.
- Authority loss (tenant, membership, user, permission, capability, definition,
  gate) revokes open waits in the same transaction that revokes the execution.
- A deadline marks open waits `expired` and the execution `failed`.
- An uncertain effect blocks the execution and closes waits as `cancelled`; it
  never reactivates an uncertain step.

## 4. Recovery

The worker loop performs, in order: `expireDeadlines`, `expireWaits`,
`recoverExpired`, `recoverWaitingChildren`, `recoverWaits`,
`matchPendingEvents`, then claim. `recoverWaits` repairs a wait whose parent or
step settled while no process noticed: it locks execution then wait, re-checks,
and closes without touching a consumed wait.

A crash before the wait commit leaves a recoverable lease. A crash after the
wait commit leaves a waiting row. A crash inside event consumption rolls the
whole transaction back (verified by killing a child process blocked on the
execution row). A crash after consumption leaves the checkpoint and the event
already consumed; a later consumer does nothing.

## 5. Multiprocess evidence

`workflow-waits.postgres.test.ts` spawns independent Node processes with their
own Prisma connections:

- two consumers race for one event: exactly one consumes it;
- a consumer is killed while blocked inside the consumption transaction: no
  partial consumption, then one surviving consumer commits;
- a consumer started after the commit creates no second checkpoint.

## 6. Retention

Waits and events are durable evidence. Database triggers forbid deleting them,
and a consumed event is immutable. A future retention policy must keep the
consumption receipt and correlation identity long enough to prevent replay;
legal periods are not decided here. Maintenance never allows a processed event
to be consumed again.
