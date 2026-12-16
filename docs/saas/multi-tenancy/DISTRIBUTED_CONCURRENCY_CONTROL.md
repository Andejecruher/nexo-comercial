# Distributed Concurrency Control — Phase 2.7D

**Scope:** leased distributed semaphore over PostgreSQL for simultaneous
outbound operations, multidimensional atomic acquisition, ownership/fencing,
renewal, release, recovery and integration with the 2.7C token bucket.
**Not in scope:** strict external concurrency proof, a new coordination store,
commercial quotas, full backpressure (see `BACKPRESSURE_AND_QUEUE_ADMISSION.md`).
**Commercial operation:** still disabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

---

## 1. Concepts kept separate

| Concept | Mechanism | Question answered |
| --- | --- | --- |
| Temporal budget | `rate_limit_buckets` token bucket (2.7C) | How fast may this line/tenant send? |
| Concurrency slot | `concurrency_leases` (2.7D) | How many operations may be in flight? |
| Work claim | `outbox_events` lease (`lockedAt`, `sendAttemptToken`) | Who owns this durable intent? |
| Authorization | scopes, `TenantContext`, capabilities, guard | May this actor cause this effect? |
| Send fence | `sendAttemptToken` + `sendAttemptedAt` | Did a provider call possibly start? |

A free slot authorizes nothing. A token does not reserve a slot. A claim is not
permission to send.

## 2. Data model

Migration `00000000000085_fairness_concurrency_and_backpressure`:

`concurrency_resources`

```sql
resource_type VARCHAR(30), resource_key VARCHAR(255), capacity INTEGER CHECK (capacity > 0),
created_at, updated_at, PRIMARY KEY (resource_type, resource_key)
```

`concurrency_leases`

```sql
id UUID PK, resource_type, resource_key,
holder_id VARCHAR(255), holder_token VARCHAR(64) UNIQUE,
job_kind VARCHAR(30), job_id UUID NULL,
acquired_at, renewed_at, expires_at,
CHECK (expires_at > acquired_at),
INDEX (resource_type, resource_key, expires_at), INDEX (expires_at), INDEX (job_kind, job_id)
```

Dimensions implemented: `global`, `tenant`, `line`. `operation` exists in the
closed catalog but is only usable when an operation capacity is explicitly
configured; no consumer needs it today. No WABA or provider dimension was added
without evidence.

Why not reuse `OutboxEvent` leases: the outbox lease protects one job's
ownership; it cannot express "at most N total across different jobs and
processes". A separate lease row per admitted operation is the minimum entity;
no generic jobs table was introduced.

## 3. Acquisition

One `ReadCommitted` transaction per multidimensional acquisition:

1. Capture one `clock_timestamp()`.
2. Sort resources by `(resource_type, resource_key)` (deterministic lock order).
3. For each resource: upsert the resource row, `SELECT ... FOR UPDATE`, reconcile
   capacity conservatively, reclaim a bounded number of expired leases, count
   active leases, insert one lease if below capacity.
4. Any denial throws and rolls back the whole transaction: global/line/tenant
   leases are never partially consumed.

Guarantees: no negative slots; no duplicate holder gets extra slots (capacity is
counted, not trusted per holder); no over-assignment across processes because
the resource row serializes the count+insert; no PostgreSQL lock is held during
an external request (acquisition commits before the provider call).

Failure: a database error is wrapped as `ConcurrencyCoordinationError`. The
outbox catches it and defers with `CONCURRENCY_COORDINATION_UNAVAILABLE`; it
never falls back to an in-memory semaphore.

## 4. Capacity under rolling configuration

`concurrency_resources.capacity` is authoritative; configuration is a request:

- A **decrease** is applied immediately (safe: it can only reduce admissions).
- An **increase** is applied only when no active lease exists. While leases are
  active the stored capacity is kept and the request is logged as
  `concurrency.capacity_increase_deferred`.
- Leases are never reset or deleted to apply a configuration.
- Two processes with different configurations therefore never over-admit:
  the stricter stored value wins until the resource drains.

Verified by `distributed-semaphore.postgres.test.ts` ("capacity decrease
immediately / increase deferred").

## 5. Lease lifecycle and fencing

- Duration: `OUTBOUND_CONCURRENCY_LEASE_SECONDS` (default 300 s). It must exceed
  the provider HTTP timeout.
- Renewal: token-fenced `UPDATE ... WHERE id AND holder_token AND holder_id AND
  expires_at > clock_timestamp()`. A foreign or expired token is rejected.
- Release: token-fenced `DELETE ... WHERE id AND holder_token AND holder_id`.
  Repeated, late or foreign release is a no-op; it can never delete another
  worker's lease.
- Expiry/recovery: an expired lease is reclaimed by a later acquisition, in a
  bounded batch. Expiry does not change any job's ownership.
- Clock: everything (acquisition, renewal, expiry, reclamation) uses
  PostgreSQL `clock_timestamp()`.

Tested release/ownership matrix: normal, repeated, late, wrong token, expired
renewal, obsolete holder, release failure (coordination error leaves the lease
to expire), restart (new process sees persisted capacity/leases).

## 6. External operations in flight

**A lease expiry is not proof that the provider finished.** Distinguish:

| Case | Local evidence | Policy |
| --- | --- | --- |
| Fast success | wamid checkpointed | Release immediately |
| Definitive provider error | `MetaApiError` / `AppError` | Release: the request completed |
| Local timeout/abort/network unknown | no definitive response | **Hold** the lease until expiry; outbox result is quarantined uncertain |
| Missing provider id after success | no wamid | **Hold**; uncertain |
| Crash | nothing written | Lease expires after TTL |
| Lease lost to another worker | token mismatch | Obsolete worker must not send or renew; new owner continues |
| Renewal interrupted | expired token | No further send authority |

Conservative consequence: an expired slot can be reassigned while the provider
might still be processing the old request. Strict external concurrency is
therefore **not** claimed. The TTL is chosen above the provider timeout to make
this window small, and uncertain results are never auto-resent.

## 7. Ordering with rate limiting

Effective order in the tenant outbox path:

1. Claim and read ownership.
2. Send-attempt fence.
3. Campaign guard preparation (media/template) or direct message preparation.
4. Temporal budget acquisition (token bucket).
5. Concurrency slot acquisition.
6. Post-admission revalidation (authorization, consent/opt-out, fence).
7. Provider call.
8. Wamid checkpoint and fenced finalization.
9. Release slots (except uncertain).

Slots are acquired **after** the temporal budget, so a worker never holds a slot
while waiting for rate budget. If rate budget is denied, no slot exists. If a
slot is denied, the intent is deferred without consuming provider retries and
without `uncertain`. Tokens are not refunded: once consumed before an external
call the accounting is conservative; a retry re-acquires under the bucket.

## 8. Authorization integration

- `TenantContext`, `DurableJobContext`, domain scopes, capabilities, campaign
  guard, consent/exclusions, global gate and credential resolution remain in
  force.
- After the slot is acquired, the worker re-reads the outbox fence, the module
  gate, the tenant capability, the campaign guard's persisted conditions
  (execution, recipient, line, tenant, actor permissions, capability, gate,
  consent/opt-out) or the tenant ownership chain for individual messages.
- A revocation between acquisition and the external request is therefore
  observed before sending. The TOCTOU window is narrowed, not eliminated: the
  provider call is not transactional.
- A slot never grants a commercial effect.

Evidence: `tenant-outbound-messaging.postgres.test.ts` test 40 (line
deactivated after slot acquisition → no provider call, event cancelled, lease
released); campaign guard revalidation matrix.

## 9. Fencing interaction

- The outbox `sendAttemptToken` remains the send fence. Before the provider
  call the worker verifies it still owns that token.
- The semaphore `holder_token` is a separate fence for the slot. A worker whose
  outbox token was replaced must not send (test 39) and must not release the
  winner's outbox fence.
- Late finalization is token-fenced in the existing final transaction
  (`OutboxLeaseLostError`).

## 10. Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `OUTBOUND_CONCURRENCY_GLOBAL` | 50 | Process/provider protection |
| `OUTBOUND_CONCURRENCY_TENANT` | 10 | Must be ≤ global |
| `OUTBOUND_CONCURRENCY_LINE` | 5 | Must be ≤ global |
| `OUTBOUND_CONCURRENCY_LEASE_SECONDS` | 300 | Must exceed provider timeout |

Defaults are technical and conservative; they are not validated provider
limits. They are enforced coherently at startup (`tenant ≤ global`,
`line ≤ global`).

## 11. Tests and evidence

| Evidence | Result | Guarantee |
| --- | --- | --- |
| `__tests__/postgres/distributed-semaphore.postgres.test.ts` | 13/13 | Shared global limit, tenant isolation, two lines share tenant, no partial multidimensional lease, duplicate holder, foreign/late release, expired renewal, restart persistence, expiry recovery preserving valid leases, capacity decrease/increase, prune safety, invalid config |
| `__tests__/postgres/distributed-concurrency.multiprocess.postgres.test.ts` | 3/3 | 4 real processes never exceed shared capacity; crashed holder recovered only after expiry; fair distribution |
| `tenant-outbound-messaging.postgres.test.ts` | 5 new | Shared cap across two outbox workers, deferred without uncertain, lease replacement blocks send, post-slot revocation blocks send, rate exhaustion acquires no slots |
| `__tests__/unit/concurrency-policy.test.ts` | 6/6 | Policy validation, capacity resolution, lock order, key bounds, backoff bounds |

Multiprocess semaphore experiment (capacity 2, 4 processes × 4 attempts,
30 ms hold; 16 vCPU / 13650 MiB):

| Metric | Value |
| --- | --- |
| Attempts | 16 |
| Admitted | 8 |
| Denied | 8 |
| Max observed active leases | **2** (never above capacity) |
| p50 / p95 / p99 acquisition | 4.62 ms / 68.59 ms / 68.59 ms |

Crashed-holder experiment: capacity 1, lease 1 s. A crashed process keeps the
slot; an immediate new process is denied; after expiry a new process is
admitted. This is recovery, not proof the external call finished.

## 12. ADR-003 evaluation

PostgreSQL remained adequate in the tested scope: one row lock per resource,
short transactions, no deadlocks observed, sub-70 ms p95 under four processes.
Contention is partitioned by tenant/line; a hot single global key would
serialize. Thresholds that would justify revisiting: sustained p99 above
~250 ms, lock waits growing with worker count, or connection pressure from
long transactions. Redis is not introduced automatically.

## 13. Guarantees and limitations

Guaranteed: persisted shared capacity; atomic multidimensional admission;
token-fenced renewal/release; obsolete holder cannot free or renew a foreign
slot; lease expiry recovery; fail closed without PostgreSQL; no slot held
during rate-limit waits; uncertain external work keeps its slot until expiry.

Not guaranteed: strict external concurrency while a provider request outlives
its lease; coverage of historical consumers; provider capacity; fairness by
itself (see `FAIRNESS_AND_WORK_SELECTION.md`).

## Phase 2.7H (final)

Bounded load experiments (10 repetitions per multiprocess suite) kept the
limiter and semaphore invariants: admission never exceeded the persisted
capacity, no deadlock was observed, p95 stayed in the tens of milliseconds on
this hardware. PostgreSQL remains the coordinator (ADR-003). These are local
observations, not production capacity. See `INFRASTRUCTURE_LOAD_TEST_REPORT.md`.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 update

`tenant_work_scheduler` is now keyed by `(tenant_id, work_class)`. The
advisory try-lock in the outbox selector remains tenant-scoped; it serializes
outbox selectors and is not a cross-class cursor lock. Bulk/workflow/AI claims
keep using row-level `FOR UPDATE SKIP LOCKED` and attempt tokens. The semaphore
and rate limiter are unchanged, so the partition does not multiply capacity.
See `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

## Phase 2.8F.2 update

No concurrency resource was added for budgets or quotation fairness.
Quotation's per-tenant in-flight bound is derived inside the claim transaction
from `quotation_requests` rows, which are already the durable owner of that
fact; a second lease table would duplicate it. The existing semaphore remains
for dimensions without an owner row (outbound capacity) and would be the right
tool for a future per-provider slot, which does not exist yet.
