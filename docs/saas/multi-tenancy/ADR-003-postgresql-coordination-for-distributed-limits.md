# ADR-003 — PostgreSQL coordination for distributed limits

- **Status:** Proposed (accepted for development; experimental validation required in 2.7C)
- **Date:** 2026-12-12
- **Context:** Phase 2.7A shared-infrastructure audit, Phase 2.7B durable job ownership
- **Supersedes:** none

## Context

Nexo Comercial already runs PostgreSQL as its system of record for tenants,
ownership, inbox/outbox, batches, leases and idempotency. The 2.7A audit found
that distributed rate limiting, fairness and cross-instance invalidation are not
implemented, while `rate_limit_counters` is a PostgreSQL fixed-window counter and
several workers coordinate through advisory locks and row leases.

Introducing Redis or a broker would add a second stateful dependency, a second
authorization boundary and a second failure mode. The current deployment has no
such dependency, and the local/CI harness only provides PostgreSQL, the Pub/Sub
emulator and Docker Compose.

## Decision

1. **PostgreSQL is the proposed coordination authority** for distributed limits
   and leases. Coordination state lives next to the ownership rows it protects,
   in the same transactional boundary whenever possible.
2. **No new infrastructure dependency** (Redis, Kafka, RabbitMQ or another
   broker) is introduced in the current scope.
3. **Token buckets and concurrency semaphores are candidate mechanisms** for
   later checkpoints, not implemented in 2.7B. Any implementation must reuse
   the existing `rate_limit_counters` / advisory-lock patterns rather than
   invent a parallel subsystem.
4. **Database clock is authoritative** for leases, windows and expiry
   (`clock_timestamp()` / `now()`), never a worker's wall clock alone.
5. **Fail-closed for external effects**: if coordination state is unavailable,
   an outbound or commercial effect is not produced. Internal reads may degrade.
6. Coordination does **not** grant authorization. A lease or a bucket only
   limits concurrency; the domain context and its revalidation remain the
   authority (see ADR-001 and `DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md`).
7. Row-level claims keep using `FOR UPDATE SKIP LOCKED`, unique claim tokens and
   fencing columns. A PostgreSQL-backed limit must preserve these guarantees.

## Consequences

- Accepted for development: single-store coordination, transactional leases,
  DB-clock windows, no new dependency.
- Requires experimental validation in 2.7C: contention under concurrent workers,
  latency of hot counter rows, fairness across tenants, deadlock behavior,
  partition/prune policy for `rate_limit_counters`, and whether PostgreSQL
  remains adequate at the expected deployment size.
- Rejected for now: Redis-backed limits, distributed semaphores in a new store,
  and any design that treats a successful lease as domain authorization.

## References

- `DISTRIBUTED_INFRASTRUCTURE_PLAN.md`
- `SHARED_INFRASTRUCTURE_AUDIT.md`
- `INFRASTRUCTURE_SECURITY_MATRIX.md`
- `DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md`

## Phase 2.7C validation (2026-12-12)

- **Implemented:** `rate_limit_buckets` token bucket; PostgreSQL
  `clock_timestamp()` captured once per acquisition; atomic multidimensional
  acquisition with deterministic lock order and full rollback on denial;
  fail-closed coordination; durable outbox deferral without consuming provider
  retry budget.
- **Evidence:** 19 PostgreSQL limiter tests; 3 multiprocess tests where two real
  Node processes share capacity 5 and admit exactly 5; a bounded contention
  experiment (4 processes, 200 acquisitions) measured p50 2.71 ms, p95 28.46 ms,
  p99 60.28 ms with no deadlocks. Full table in `DISTRIBUTED_RATE_LIMITING.md`.
- **Decision:** PostgreSQL remains adequate within the tested scope. Revisit if
  sustained p99 exceeds ~250 ms or lock waits grow under the expected worker
  count. Redis is not introduced automatically if that happens.
- **Still unvalidated:** Meta's aggregate/contractual limits, WABA-level
  budgets, global fairness, production-scale load (P-006 remains open).

## Phase 2.7D update (fairness, semaphores, backpressure)

Status remains: accepted for development, PostgreSQL retained for this scope.

New evidence:
- Distributed semaphore with leased rows (`concurrency_resources`,
  `concurrency_leases`), token-fenced renewal/release and DB-clock expiry.
- Durable round-robin cursor (`tenant_work_scheduler`) for fair tenant selection
  across batches and workers, with a PostgreSQL advisory try-lock per tenant.
- Atomic outbound admission derived from `outbox_events` under a per-tenant
  advisory transaction lock (no duplicated counter).
- Multiprocess experiments: 4 real processes never exceeded 2 shared slots
  (max observed 2, p95 68.6 ms); 4 selector processes produced an exactly equal
  23/23/23 tenant distribution with p95 53.1 ms.
- Contention is partitioned by tenant/line. The resource row serializes one
  acquisition at a time; no deadlocks were observed.

Decision: keep PostgreSQL. Redis is not introduced.

Thresholds that would force a reevaluation: sustained semaphore or selection
p99 above ~250 ms, lock waits growing with worker count, connection pressure
from long coordination transactions, or a hot single global key. See
`DISTRIBUTED_CONCURRENCY_CONTROL.md` and `FAIRNESS_AND_WORK_SELECTION.md`.

## Phase 2.7E–H validation (final for Phase 2.7)

Status: **accepted for development within the tested scope. PostgreSQL retained.**

| Checkpoint | Added coordination state | Measured cost (local, bounded) |
| --- | --- | --- |
| 2.7E | `authorization_invalidation_events`, sequence cursor + holdback, Pub/Sub accelerator | 2-process convergence p50 733–739 ms, p95 1463–1498 ms over 10 runs |
| 2.7F | bulk claim/lease and attempt token on PostgreSQL | claim exclusivity across processes; no deadlock |
| 2.7G | retention/maintenance batches on the same store | bounded batches, protected states |
| 2.7H | shared cursor reused by the bulk claim | 10 repetitions per multiprocess suite, all green |

2.7H repetition evidence (10 runs each, same hardware as §1 of
`INFRASTRUCTURE_STABILITY_REPORT.md`):

- Semaphore (4 processes, capacity 2): persisted active leases **2 in every run**;
  p50 4.36–5.30 ms, p95 53.11–82.30 ms.
- Fair selection (4 processes, 3 tenants): 39–69 selections, minimum share
  0.315–0.333, p95 40.94–49.92 ms.
- Rate limiter (4 processes, 200 requests): exactly 200 admitted, 0 denied,
  p50 2.15–2.56 ms, p95 13.73–19.86 ms.

**Decision:** keep PostgreSQL; do not introduce Redis. The observed p95/p99
remain below the reevaluation threshold, no deadlock was observed, and the
multiprocess suites are now stable across 40/40 repetitions.

**Criteria that would justify a future reevaluation:** sustained p99 above
~250 ms for acquisition or selection, lock-wait growth with worker count,
connection-pool pressure from coordination transactions, a hot single global
resource key, or a production workload materially larger than the tested local
sample. None of these is demonstrated today.

## Phase 2.8D.5.1 update (partitioned fairness cursor)

The durable tenant cursor is now keyed by `(tenant_id, work_class)` instead of
`(tenant_id)`. This keeps one coordination row per tenant **and class**, so the
least-recently-served rotation of the outbox no longer reorders bulk, workflow
or AI work. PostgreSQL remains the only coordination authority; no Redis or
broker was introduced. The migration is additive for data (old rows become the
`outbox` class), requires a coordinated consumer upgrade and does not change the
semaphore, token bucket or any capacity. See `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.
