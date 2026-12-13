# Rate limit counter lifecycle

**Phase:** 2.7C · **Scope:** `rate_limit_counters`, `rate_limit_buckets`,
`identity_lockouts`. No other retention is generalized here.

## 1. Fixed-window attempt counters (`rate_limit_counters`)

- Written by `PostgresRateLimiter.increment` (auth, lockout, public endpoints,
  email diagnostics) and `tryConsume` (destination anti-spam).
- Window identity and TTL come from PostgreSQL `clock_timestamp()`.
- A row is `(scope, bucket_key, window_start, count, updated_at)`.
- Expiry: a window is no longer effective once `window_start + window length`
  is in the past. The window length is a caller parameter and is not stored, so
  retention must exceed the maximum configured window (default 24 h retention
  vs. a 15 min maximum authentication window).
- Cleanup: `RateLimitMaintenanceService.pruneCounters` deletes expired rows in
  bounded batches (`RATE_LIMIT_PRUNE_BATCH_SIZE`), exposed as
  `POST /tasks/cron/cleanup-rate-limits` on the worker (Cloud Scheduler in
  production, manual in development).
- `.prune()` on `PostgresRateLimiter` keeps its own bounded DB-clock deletion.

## 2. Token buckets (`rate_limit_buckets`)

- A bucket is eligible for deletion only when **all** of the following hold:
  1. `updated_at` is older than `RATE_LIMIT_BUCKET_RETENTION_HOURS`;
  2. its effective balance at the database's current time is at least its
     configured capacity (a fully refilled bucket is equivalent to a new one);
  3. its policy still exists in the current configuration.
- Deletion is conditional on the observed `(tokens, updated_at)` (millisecond
  truncated). A concurrent acquisition updates the row and the delete matches
  nothing, so cleanup cannot reset an active budget.
- Unknown policies are never deleted: the service cannot prove they are fully
  refilled.
- Batches are bounded and ordered by `updated_at`; the loop stops when nothing
  in the batch is eligible.
- No real cleanup runs against shared data; tests run on a disposable database.

## 3. Identity lockouts (`identity_lockouts`)

Unchanged: one row per normalized identity, cleared on successful login,
progressive `level`/`lockedUntil`. They are authorization/anti-abuse state, not
rate windows, and are not pruned by 2.7C.

## 4. Cardinality

| Key class | Growth | Notes |
| --- | --- | --- |
| Tenant bucket | One per tenant | Bounded by tenants |
| Line bucket | One per line | Bounded by lines |
| Destination bucket | One per `line + hashed phone` | Dynamic; hash prevents PII, but a sender to many destinations grows this set |
| IP window | One per `scope + IP + window` | Pruned after retention |
| Identity lockout | One per identity | Cleared on success, otherwise persistent |

Adversarial case: a tenant with many lines or many distinct destinations can
create many bucket rows. The tenant quota bounds consumption, not row count;
retention bounds inactive rows. No user-controlled arbitrary identifier is used
as a persistent key.

## 5. What is deliberately not done

- No general retention for Inbox, Outbox, Notification, CampaignExecution,
  RealtimeOutbox or bulk work in this checkpoint.
- No deletion of a bucket that may still limit operations.
- No migration of historical counters to the bucket semantics.
- P-006 stays open until general load evidence exists; this checkpoint only
  removes the unbounded-growth defect for rate-limit state.

## Phase 2.7H (final)

No runtime behavior changed in 2.7H for this area. Final regression: two
integral PostgreSQL runs, 2029 unit/integration tests and 40/40 multiprocess
repetitions green. Open policy items are consolidated in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`; technical status in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
