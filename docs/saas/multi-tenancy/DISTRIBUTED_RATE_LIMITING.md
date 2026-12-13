# Distributed Rate Limiting — Phase 2.7C

**Scope:** distributed technical budgets, shared line budgets, authoritative
PostgreSQL clock, atomic multidimensional acquisition, durable deferral and
counter maintenance.
**Not in scope:** global fairness, distributed concurrency semaphores, a new
scheduler, full backpressure, invalidation bus, commercial plans.
**Commercial operation:** still disabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`
is unchanged.

Every claim below was checked against the repository, not taken from an earlier
report. Numbers are reproducible from the commands in §12.

---

## 1. Audit of the effective limiter (2.7C.0)

| File | Function | Algorithm | Key | Dimension | Clock | Shared state | Limit | Effect on rejection | Cleanup |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `services/postgres-rate-limiter.service.ts` | `increment` | Fixed window | `scope` + arbitrary key | caller-defined | `Date.now()` (host) | `rate_limit_counters` | caller | Returns count; caller throws 429 | **None** (`prune` had no caller) |
| `services/whatsapp/whatsapp.provider.ts` | `checkRateLimit` | Fixed window 1 s | Destination phone | Per destination, **not line/tenant** | Host | `rate_limit_counters` | 10/s (`OUTBOUND_RATE_PER_SECOND`) | Threw a generic `Error` → outbox could classify it as **uncertain** | None |
| `services/campaigns/campaign-execution.guard.ts` | rate block | Fixed window 1 s | `phoneNumberId` | Campaign line only | Host | `rate_limit_counters` | 5/s (`DEFAULT_RATE`) | Parked 1 s | None |
| `services/campaigns/campaign-worker.service.ts` | `send` | Fixed window 1 s | `phoneNumberId` | Historical campaign line | Host | `rate_limit_counters` | 5/s | Rescheduled 1 s | None |
| `services/lockout.service.ts` | `checkIpRateLimit`, `checkRefreshRateLimit` | Fixed window | IP | IP | Host | `rate_limit_counters` | 10/15 min, 60/5 min | 429 | None |
| `middlewares/public-ip-rate-limit.middleware.ts` | IP middleware | Fixed window | IP | IP | Host | `rate_limit_counters` | per route (env) | 429 | None |
| `middlewares/rate-limit.middleware.ts` + `identity_lockouts` | login/refresh | Window + progressive lockout | IP / email | IP / identity | Host | PostgreSQL | env | 429 / `ACCOUNT_LOCKED` | Lockout cleared on success |
| `services/bulk/bulk-action-worker.service.ts` | `tick` | Advisory lock + cooldown | Global | Global | Host | PostgreSQL advisory lock | 1 batch / interval | Skips tick | N/A |

Verified defects in that inventory:

- The outbound key was the **destination phone**, so one line could send to
  unlimited destinations at full speed, and two workers on the same line had no
  shared line budget (SI-04).
- A destination bucket was shared by every tenant writing to the same phone.
- Rejected provider sends incremented the counter and threw a generic error;
  the outbox could treat that as an ambiguous external result (SI-11).
- Window identity and TTL used each host's clock (SI-11).
- `rate_limit_counters` grew forever; `prune()` had no caller (SI-06 / P-006).

## 2. SI-04 reproduced

With the old code, given line `L1`:

1. Worker A and worker B both send through `L1` to different destinations:
   each destination has its own 10/s bucket, so the line has **no** aggregate
   limit.
2. Individual messaging and a campaign on `L1`: messaging is limited by
   destination, the campaign by `phoneNumberId` in a different bucket; the line
   receives both streams with no shared budget.
3. One tenant with many lines: each line is unconstrained; nothing bounds the
   tenant.
4. Two tenants writing to the same destination phone shared one anti-spam
   counter, an accidental cross-tenant coupling.
5. A WABA with several lines: no WABA dimension existed.

## 3. SI-04 corrected / contained

- The shared budget is now a **line** dimension keyed by the persisted
  `CommunicationLine.id`, plus a **tenant** dimension keyed by the persisted
  tenant id. Both individual messaging and campaigns acquire from the same
  policy and therefore the same line bucket.
- The destination anti-spam counter is kept (it is a legitimate constraint) but
  scoped by line and stored as a SHA-256 hash of the destination. It no longer
  couples independent tenants.
- No WABA dimension was added: no persisted WABA-level budget need or provider
  limit was demonstrated. A WABA groups lines; the sending identity is the line.
  If Meta publishes an aggregate WABA limit, it must be validated and added as
  another dimension then.
- Historical consumers (`campaign-worker.service.ts`, direct provider calls
  outside the outbox) remain on the old per-line/destination window. **The
  aggregate line budget does not cover them.** This is explicit, not claimed as
  global coverage.

## 4. SI-11 reproduced and corrected

The defect combined two different semantics under one rule:

- **Attempt counters** (login/refresh/public IP/lockout): counting a rejected
  attempt is intentional anti-abuse. The failed authentication attempt is the
  datum that must be counted. This semantics is preserved.
- **Admission budgets** (outbound sends): a rejection must not consume budget
  or extend the block. The token bucket consumes only on admission, and a
  failed multidimensional acquisition rolls back every dimension.
- The provider's remaining fixed-window anti-spam check now uses
  `tryConsume` (`UPDATE ... WHERE count < max`): a rejection does not increment.
- Every window and TTL now comes from `clock_timestamp()` in PostgreSQL.

Rejected attempts are still logged as security events; they are not mixed into
the admission budget.

## 5. Algorithm

**Token bucket**, per `(policy, dimension, bucket key)`:

- `capacity` = maximum burst, `refillPerSecond` = sustained rate.
- Cost per acquisition = 1 token for outbound sends.
- State: `tokens` in **milli-tokens** (integer, 1 token = 1000), `updated_at`
  written by PostgreSQL.
- A burst of `capacity` is allowed after idle. **This is not a strict maximum
  in every time window**: with capacity 5 and refill 5/s, 10 sends can occur in
  one second (5 burst + 5 refill). The guarantee is an average rate with a
  bounded burst, not a sliding-window maximum.
- A strict window would require a second mechanism; none is added because the
  provider limit is not validated and the burst is bounded by capacity.

## 6. Persistence

`rate_limit_buckets` (migration `00000000000084_distributed_rate_limiting`):

```sql
policy varchar(50), dimension varchar(30), bucket_key varchar(255),
tokens integer NOT NULL CHECK (tokens >= 0),
updated_at timestamptz NOT NULL, created_at timestamptz NOT NULL
PRIMARY KEY (policy, dimension, bucket_key)
INDEX (updated_at)
```

Why not reuse `rate_limit_counters`: a fixed window stores `(scope,key,window,count)`
and cannot represent refill, fractional state or per-dimension capacity. The two
structures coexist: attempt counters stay in `rate_limit_counters`; admission
budgets live in buckets. No historical data was migrated into the new semantics.

`bucket_key` is a tenant UUID, a line UUID, or a 64-char SHA-256 of a normalized
destination. No token, full phone or secret is stored.

## 7. Clock

One `clock_timestamp()` is captured per acquisition and used for every
dimension. Refill is `GREATEST(0, floor(elapsed_seconds * refill_milli))`,
clamped to capacity. A worker whose clock is ahead or behind cannot create
tokens; `updated_at` in the future yields zero elapsed, never negative refill.
Arithmetic is integer/numeric, never imprecise floating point on the stored
state.

## 8. Atomic multidimensional acquisition

One `SERIALIZABLE`-safe statement per bucket inside one `ReadCommitted`
transaction:

```sql
INSERT ... ON CONFLICT (policy, dimension, bucket_key) DO UPDATE
SET tokens = LEAST(capacity, tokens + refill) - cost, updated_at = $now
WHERE LEAST(capacity, tokens + refill) >= cost
RETURNING ...
```

- If `WHERE` is false, no row is returned; the service throws an internal
  sentinel, the transaction rolls back, and **no dimension is consumed**.
- Buckets are locked in deterministic `(dimension, key)` order.
- No lock is held during an external call: acquisition commits before the
  provider request.
- Contention strategy: one row per bucket, short transaction, no
  `SELECT FOR UPDATE` scan; `ON CONFLICT` is the atomic upsert.

## 9. Retry-after

On denial the limiter reads the limiting bucket and computes
`ceil(deficit_milli / refill_milli_per_second)`, minimum 1 second, never
negative. A misconfigured non-positive refill is rejected at construction, so an
accidental infinite wait is impossible. Retry-after is an estimate, **not a
reservation**: another worker may consume the budget first.

## 10. Deferral, fencing and outbox integration

Order in the tenant outbox path:

1. Claim (`claimOutboxEvent`, conditional update).
2. Ownership and actor authorization from persisted rows.
3. Send-attempt fence (`beginSendAttempt`).
4. Campaign guard (media, eligibility) or direct message preparation.
5. **Budget acquisition** (campaign: inside the guard; message: after the guard
   block) before the provider call.
6. Final campaign revalidation (`revalidateBeforeSend`).
7. Provider call.
8. Wamid checkpoint, then fenced finalization.

On budget exhaustion or coordination failure: `status=failed`,
`lastError=RATE_LIMIT_DEFERRED` or `RATE_LIMIT_COORDINATION_UNAVAILABLE`,
`nextRetryAt` in the future, lease released, send-attempt fence cleared,
`retryCount` **not** incremented, recipient **not** marked uncertain, no
provider call. The durable intent is preserved for the next attempt.

A send that may have reached the provider is never released: only the
pre-send deferral path clears the fence. Uncertain provider outcomes keep the
existing quarantine behavior.

Fail-closed: if PostgreSQL is unavailable the acquisition throws
`RateLimitCoordinationError`; there is no in-memory fallback and no send.

## 11. Configuration

All in `backend/src/config/env.config.ts`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OUTBOUND_LINE_RATE_PER_SECOND` | 5 | Sustained tokens/s per line (internal, not Meta's limit) |
| `OUTBOUND_LINE_BURST` | 5 | Line bucket capacity |
| `OUTBOUND_TENANT_RATE_PER_SECOND` | 20 | Tenant quota across its lines |
| `OUTBOUND_TENANT_BURST` | 20 | Tenant bucket capacity |
| `RATE_LIMIT_COUNTER_RETENTION_HOURS` | 24 | Window retention before prune |
| `RATE_LIMIT_BUCKET_RETENTION_HOURS` | 24 | Idle retention for fully refilled buckets |
| `RATE_LIMIT_PRUNE_BATCH_SIZE` | 1000 | Bounded prune batch |

These are **internally configured limits**. Meta's contractual/observed limit
is unvalidated; no official Meta figure is invented here. The line default
reuses the conservative 5/s that campaigns already used, so effective campaign
throughput does not increase. Tenant 20/s is a technical default (four lines at
the line rate), documented as an internal quota, not a provider limit.

Configuration changes: the next acquisition refills with the new rate and
clamps to the new capacity. A decrease cannot create tokens; an increase is a
deliberate operator change applied to existing state without resetting it. No
invalidation bus is implemented in 2.7C.

## 12. Tests and experiment

Commands (disposable PostgreSQL only):

```bash
cd backend
pnpm test                       # 1976 passed, 2 skipped
pnpm test:postgres              # 608 passed, 1 skipped (43 suites)
npx jest --config=jest.postgres.config.js --runInBand distributed-rate-limiter
npx jest --config=jest.postgres.config.js --runInBand rate-limit-upgrade
```

New evidence:

- `__tests__/unit/rate-limit-policy.test.ts` (18): validation, milli-token
  conversion, retry-after, clock-backwards math, policy boundary.
- `__tests__/postgres/distributed-rate-limiter.postgres.test.ts` (19): admission
  and consumption, denial without partial consumption, two independent
  connections never share a token, non-negative balance, refill cap, host clock
  ignored, restart persistence, tenant isolation, dual-tenant user, two lines of
  one tenant, two lines of different tenants, messaging/campaign sharing,
  atomic multidimensional acquisition without deadlock, config clamp, prune
  safety (active and concurrent), no foreign bucket creation, coordination
  failure propagation.
- `__tests__/postgres/distributed-rate-limiter.multiprocess.postgres.test.ts`
  (3): **two real Node processes** share capacity 5 → exactly 5 admitted and 15
  denied; a restarted process gets 0; a process with a +1 day local clock gets 0.
- `__tests__/postgres/tenant-outbound-messaging.postgres.test.ts` (+2): outbox
  defers on exhausted budget with no send, no `retryCount` increment, fence
  cleared, not uncertain; coordination failure defers without fallback.
- `__tests__/postgres/rate-limit-upgrade.postgres.test.ts` (2): upgrade from
  migration 83 preserves counters, creates an empty bucket table, enforces
  non-negative tokens and unique identity.

### Contention experiment (bounded, local)

4 consumer processes, shared hot bucket, 50 acquisitions each, capacity 1000 /
refill 1 per second, captured 2026-12-12 on 16 vCPU / 13650 MiB, Linux
7.2.15:

| Processes | Requests | Admitted | Denied | p50 ms | p95 ms | p99 ms | Max ms | Wall ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 50 | 50 | 0 | 5.83 | 19.92 | 177.15 | 177.15 | 1325 |
| 2 | 100 | 100 | 0 | 2.21 | 7.62 | 99.39 | 117.68 | 780 |
| 4 | 200 | 200 | 0 | 2.71 | 28.46 | 60.28 | 75.44 | 815 |

The sample is small (50–200 acquisitions), includes process warm-up effects
and is **not** a production capacity claim. No deadlocks or errors occurred.

## 13. Architectural evaluation of PostgreSQL (ADR-003)

Within the tested scope, PostgreSQL remained adequate: sub-30 ms p95 with four
independent processes on a local database, no deadlocks, single-round-trip
transactions and no connection explosion (each consumer uses one connection per
acquisition transaction).

Remaining concerns and thresholds that would justify revisiting:

- A hot **global** bucket would serialize every send; the current policy is per
  line/tenant, so hot rows are partitioned by tenant.
- p99 above ~250 ms or sustained lock waits under the expected worker count
  would justify optimizing (advisory batching, longer transactions, partial
  indexes) before considering another store.
- Redis is **not** introduced automatically if problems appear.

## 14. Guarantees and limits

Guaranteed: shared state across processes; no negative balance; no over-capacity
refill; atomic multidimensional admission; denial without partial consumption;
attempt counters unaffected; no external effect without coordination; deferral
preserves the intent; uncertain results are never resent.

Not guaranteed: strict per-window maximum (burst allowed); global fairness;
per-tenant concurrency; full backpressure; coverage of historical consumers;
a validated Meta limit; complete resolution of P-006 (general load tests).

## Phase 2.7D integration

The token bucket now composes with a leased distributed semaphore; they are
never substitutes:
- Budget (tokens) limits speed; the semaphore limits simultaneous operations.
- Acquisition order is budget → slots → final revalidation → provider call, so
  slots are not held during rate-limit waits.
- A rate-limit denial releases no token (the external call did not start, but
  the accounting stays conservative) and creates no `uncertain`.
- An exhausted budget defers the intent with `RATE_LIMIT_DEFERRED`, leaves
  `retryCount` untouched and sets a bounded tenant `deferred_until` so the
  tenant does not monopolize selection.

Campaigns and individual messaging keep sharing the same line/tenant policy;
the end-to-end test is in `campaign-execution.postgres.test.ts` (2.7D block).

## Phase 2.7F.0: capacity changes

Incompatible configuration is still rejected by the token-bucket configuration
checks (covered by `distributed-rate-limiter.postgres.test.ts`). A legitimate
capacity increase requires an explicit technical mechanism in a future
checkpoint; bulk actions never reinitialize or refill buckets, and they consume
the same line/tenant budgets as individual sends and campaigns.

## Phase 2.7H (final)

Bounded load experiments (10 repetitions per multiprocess suite) kept the
limiter and semaphore invariants: admission never exceeded the persisted
capacity, no deadlock was observed, p95 stayed in the tens of milliseconds on
this hardware. PostgreSQL remains the coordinator (ADR-003). These are local
observations, not production capacity. See `INFRASTRUCTURE_LOAD_TEST_REPORT.md`.
