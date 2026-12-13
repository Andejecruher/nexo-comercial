# Infrastructure Load Test Report (Phase 2.7H)

**Status:** bounded local experiments executed on disposable PostgreSQL and the
Pub/Sub emulator. **No production infrastructure was contacted.**
These numbers are not SLAs, not production capacity and not Meta limits.

## 1. Experimental configuration

| Item | Value |
| --- | --- |
| Node.js | v24.22.3 |
| PostgreSQL | 16.16, local Docker, `localhost:5432`, disposable databases |
| CPU / RAM | 16 vCPU AMD Ryzen 7 170 / 13 650 MiB |
| OS | Linux 7.2.15-76070215-generic |
| Workers | 4 independent Node processes for semaphore/fairness/rate-limit runs |
| Pool | one Prisma client per process (default pool), no pool tuning |
| Fixtures | synthetic UUIDs and disposable rows only |
| Duration | each experiment bounded by its suite (seconds) |
| Tooling | Jest 29 + existing ts-node child fixtures; no load tool was installed |
| Acceptance | predeclared per experiment: no over-capacity, no tenant absent, no over-budget admission |

## 2. Scenario matrix

| Scenario | Required | Executed evidence | Magnitude | Status |
| --- | --- | --- | --- | --- |
| A. Hot rate limiter | 1/2/4 processes, same line, tenants, exhausted, incompatible config, concurrent cleanup | `distributed-rate-limiter.multiprocess` ×10 (shared budget, restart, skewed clock, 1/2/4 contention); `distributed-rate-limiter.postgres` (config `LEAST`, dimensions); maintenance unit tests (concurrent prune) | 50/100/200 requests | **Partial**: multi-tenant and cleanup concurrency are covered by separate tests, not one combined hot run |
| B. Outbound fairness | Large/moderate/sporadic tenant, continuous demand, rate-limited, suspended | `distributed-concurrency` fairness experiment ×10; `fair-work-selection.postgres` (9) | 3 tenants, 4 processes, 15 rounds | **Executed** for the selection layer; rate-limited/suspended tenants are covered by the fairness unit suite |
| C. Mixed load | Individual + campaign + bulk, same/different line, fake provider latency | `campaign-execution.postgres` shared-budget block; `tenant-outbound-messaging.postgres`; no sustained mixed-load driver | n/a | **Not executed** as a sustained mixed load; the functional shared-budget test is the only cross-class evidence |
| D. Bulk fairness | Asymmetric load, 2/4 processes, revoked actor | `bulk-fairness.postgres` (180/150/50), `bulk-claim.multiprocess` ×10, `tenant-bulk-actions.postgres` revocation tests | 380 items / 5-item claims | **Executed** (fairness) and covered (revocation) |
| E. Backpressure | Production > consumption, slots exhausted, slow provider, partial prep, recovery | `outbox-admission.postgres`; `tenant-outbound-messaging.postgres` saturation cases; `distributed-semaphore.postgres` capacity cases | bounded | **Partial**: admission and slot exhaustion are tested; no long-running producer/consumer load |
| F. Inbox | Authenticated synthetic ingress, parked, two consumers, duplicates, reactivation, concurrent retention | `inbox-execution-parity.postgres` (13), `inbox-retention.postgres` (4), `authorization-invalidation.postgres` parked reactivation | bounded | **Executed** functionally; not a sustained two-consumer load |
| G. Invalidation + realtime | Two gateways, two tenants, revocation under load, Pub/Sub, late/lost event, reconnect | `authorization-invalidation.multiprocess` ×10 (latency), `authorization-invalidation.late-commit.postgres`, `websocket-gateway.adapter.fanout` (real two Socket.IO instances + emulator), `websocket-gateway-invalidation` (5) | 20 samples/run | **Partial**: two real gateways verified for fan-out; the full multi-tenant socket revocation matrix is unit-level |
| H. Maintenance | Terminal accumulation, batch cleanup, active workers, valid leases, protected evidence | `retention-maintenance.postgres` (4), `inbox-retention.postgres` (4), `rate-limit-maintenance` unit tests | bounded batches | **Executed** functionally; no long accumulation run |
| I. Failure/recovery | Crash, restart, lease expiry, late write, PG/Pub/Sub unavailable, uncertain provider | `outbox-fencing.postgres`, `tenant-bulk-actions.postgres` recovery, `distributed-semaphore.postgres` expiry/restart, `authorization-invalidation.postgres` relay failure, `inbox-execution-parity` lease recovery | targeted | **Partial**: each failure is targeted; no crash-during-sustained-load campaign |

Not executed scenarios (C, sustained E/F/I) reduce confidence in capacity and
tail latency only. They do not invalidate the ownership, authorization,
idempotency or fencing guarantees, which are exercised by targeted tests.

## 3. Throughput and latency

### 3.1 Distributed rate limiter (10 repetitions)

| Processes | Requests | Admitted | Denied | p50 | p95 | Duration |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 50 | 50 | 0 | 1.62–2.26 ms | 2.87–10.37 ms | 436–499 ms |
| 2 | 100 | 100 | 0 | 1.92–2.32 ms | 2.59–7.95 ms | 461–539 ms |
| 4 | 200 | 200 | 0 | 2.15–2.56 ms | 13.73–19.86 ms | 638–772 ms |

A separate exhaustion experiment admits exactly the persisted capacity (5) across
two processes and 15 is the correct denial count; a restarted process admits 0.
A skewed local clock (one day ahead) manufactures no token.

### 3.2 Distributed semaphore (10 repetitions, capacity 2, 4 processes)

| Metric | Result |
| --- | --- |
| Persisted active leases sampled | 2 in all 10 runs (never above capacity) |
| Admitted / attempts | 4–8 / 16 |
| p50 | 4.36–5.30 ms |
| p95 | 53.11–82.30 ms |

### 3.3 Fair tenant selection (10 repetitions)

| Metric | Result |
| --- | --- |
| Selections | 39–69 |
| Minimum share | 0.315–0.333 |
| p95 | 40.94–49.92 ms |

### 3.4 Bulk claim fairness (single process, 30 rounds of 5)

| Scenario | Tenant A | Tenant B | Tenant C | First served (round) |
| --- | --- | --- | --- | --- |
| Before correction (180/150/50 items) | 150 | 0 | 0 | 1 / never / never |
| After correction | 50 | 50 | 50 | 1 / 2 / 3 |

### 3.5 Invalidation convergence (10 repetitions, 2 processes)

| Metric | Result |
| --- | --- |
| p50 | 733–739 ms |
| p95 | 1463–1498 ms |
| max | 1466–1498 ms |

This is convergence latency of the local polling path, **not** an instant
revocation guarantee.

## 4. Security criteria under load

Within the executed scenarios, the following observed counts were zero:

- confirmed cross-tenant accesses;
- unauthorized sends;
- duplicate effects attributable to recovery;
- successful writes with a stale attempt token (covered by targeted fencing tests);
- deletion of protected retention evidence;
- reactivation of uncertain results;
- consumption above the limiter's mathematical invariant (admitted never above capacity);
- over-allocation of valid registered slots (`maxObserved` never above capacity).

Absence of an observed incident in this sample is not a universal guarantee.

## 5. Contention, deadlocks and connections

- Fairness uses advisory **try-locks**: contention appears as fewer selections
  per round (39–69 of 60 rounds), never as blocking. No deadlock was observed.
- Deterministic lock ordering in rate limit and semaphore acquisition is
  exercised by the multidimensional tests.
- PostgreSQL connection counts per process were not instrumented; no claim is
  made about pool saturation. The suite runs sequentially (`--runInBand`), so
  cross-suite connection pressure is bounded by one suite at a time.

## 6. Recovery observations

- Restarted rate-limit consumer: budget remains exhausted (persisted state).
- Expired semaphore lease: reclaimed, valid lease untouched.
- Bulk: abandoned lease becomes `uncertain`, never replayed.
- Invalidation: relay retry after transport failure; PostgreSQL catch-up
  independent of Pub/Sub.
- Outbox: a worker that lost its lease cannot overwrite the winner.

## 7. Limitations

- Local, small sample, single machine, shared CPU with the developer workload.
- No sustained mixed workload, no provider-latency injection at scale, no
  memory/connection profiling.
- No extrapolation to production capacity is made; `RB-CAPACITY` remains a
  rollout blocker in `COMMERCIAL_ROLLOUT_BLOCKERS.md`.
