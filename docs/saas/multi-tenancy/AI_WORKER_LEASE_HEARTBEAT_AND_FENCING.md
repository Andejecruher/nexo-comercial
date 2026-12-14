# AI Worker Lease Heartbeat and Fencing (Phase 2.8D.3.1)

Status: implemented in `AiExecutionAuthorization.renewLease()` and
`AiExecutionWorker.startHeartbeat()`. Gates remain off; no worker is deployed.

## 1. Problem

A durable `AiRun` is claimed with a lease and an attempt token. A model call or
tool call can outlive the lease, and without renewal another worker would
recover the run while the first process is still producing effects.

## 2. Renewal contract

```
UPDATE ai_runs
SET lease_until = LEAST(deadline, clock_timestamp() + bounded_lease)
WHERE id = $run AND attempt_token = $token
  AND status = 'running' AND stop_reason IS NULL
  AND lease_until > clock_timestamp()
  AND deadline > clock_timestamp()
```

- Fenced by the attempt token: a stale worker cannot renew.
- PostgreSQL clock: a skewed worker clock cannot extend anything.
- `LEAST(deadline, ...)`: the absolute deadline is never extended.
- No `steps`, `tool_calls_count`, `dispatch_attempts`, budget or counter is
  touched.
- An expired lease is never revived; a terminal run is never renewed.
- Renewal is a short standalone statement, never a transaction held while the
  model runs.

## 3. Interval and TTL

Default heartbeat interval is one third of the lease (`lease / 3`), bounded to
at least 250 ms. With the default 60 s lease that is 20 s, tolerating two
consecutive misses before expiry. The provider timeout is shorter than the
lease in the supported composition, so a single slow call does not force a
reclaim. Tests inject shorter intervals.

The heartbeat is stopped in a `finally` block on completion, failure,
cancellation, revocation or lost ownership.

## 4. Failure behavior

When renewal returns false (or throws), the worker aborts the local
`AbortSignal`. The orchestrator checks it before and after the model call and
before every tool:

- no new tool is invoked;
- a late model answer cannot produce effects;
- finalization is still fenced by token and lease, so a late update fails.

A local abort does **not** claim to cancel the provider request. It only stops
local production of effects.

## 5. What the heartbeat never restores

Tenant capability, membership, permission, configuration digest, parent
workflow status and deadline are revalidated by `live()`/`guard()` on every
step and tool. A heartbeat that keeps the lease alive cannot restore revoked
authority.

## 6. Evidence

`ai-durable-dispatch.postgres.test.ts`:

- in-process: a long call with a manually shortened lease completes only with
  the heartbeat; without it the run is fenced (`lease_lost`) and not completed;
- multiprocess: a worker holding a barrier call keeps the lease while a second
  independent process finds no work;
- multiprocess: a killed worker stops renewing, and recovery completes the run;
- multiprocess: a late worker cannot renew and cannot invoke a tool;
- multiprocess: cancellation and revocation during a long call stop the run;
- multiprocess: an absolute deadline aborts even while heartbeating, and the
  stored deadline is unchanged.
