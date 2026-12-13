# Backpressure and Queue Admission — Phase 2.7D

**Scope:** technical admission limits for private outbound intents, durable
deferral reasons, bounded parking for Inbox events and containment of
historical consumers.
**Not in scope:** commercial quotas, a general retention policy, a global
dashboard, private bulk/export execution.
**Commercial operation:** still disabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

---

## 1. Producer inventory

| Producer | Path | Admission in 2.7D | Notes |
| --- | --- | --- | --- |
| Individual messaging | `TenantOutboundMessagingService.send` → `outbox_events` | **Yes** (tenant queue limit) | Inside the same transaction as message + intent |
| Campaigns | `CampaignExecutionService.persistIntent` → `outbox_events` | **Yes** (tenant queue limit) | Resumable preparation, never marked complete on saturation |
| Inbox | `inbox_events` ingestion | No new depth limit | Parking backoff added |
| Multimedia | media workers / campaign media | No new limit | Provider/media paths unchanged |
| Bulk (historical) | `conversation_bulk_*` | No | Tenant-aware bulk is 2.7F |
| Export | `export_jobs` | No | Platform-admin class |
| Realtime Outbox | `realtime_outbox_events` | No | Fan-out projection, not provider work |

The admission limit applies to **private outbound intents** only. Historical
senders (`tenant_id IS NULL`) and the legacy campaign worker are outside it;
their containment is documented in §7.

## 2. Atomic admission

`OutboxAdmissionService.assertTenantCapacity(tx, tenantId)` runs inside the
producer transaction:

```sql
SELECT pg_advisory_xact_lock(hashtextextended('outbox-admission:<tenant>', 0));
SELECT count(*) FROM outbox_events
WHERE tenant_id = <tenant> AND status::text IN ('pending', 'failed', 'sending');
```

If `count >= OUTBOUND_TENANT_QUEUE_LIMIT`, the producer throws
`OutboxQueueSaturatedError` and its transaction rolls back. There is no
duplicated persistent counter to drift: the depth is derived from the durable
rows, so a rollback consumes nothing permanently and no repair job is needed.

Why this is atomic: the advisory lock serializes every producer of the same
tenant; a `count` followed by `create` without coordination could both observe
`limit - 1`. Two independent Prisma clients are tested concurrently.

## 3. What counts as pending

| Status | Counts? | Why |
| --- | --- | --- |
| `pending` | Yes | Waiting to run |
| `failed` | Yes | Retryable, including rate/concurrency deferral with `nextRetryAt` |
| `sending` | Yes | In flight |
| `sent` | No | Terminal |
| `dead_lettered` | No | Terminal or quarantined uncertain |
| `uncertain` (represented as dead-lettered + recipient/ message marker) | No | Quarantined, never auto-resent |

`preparing` campaign state is not an outbox row: a campaign counts through the
intents it already created. Partial preparation keeps the execution in
`preparing`, so it is never interpreted as completed.

Rules preserved:

- An accepted intent is never deleted to free capacity.
- A saturated producer is rejected/deferred with an observable code; authorized
  work already persisted is untouched.
- For campaigns, saturation throws `CAMPAIGN_PREPARATION_BACKPRESSURE` (503)
  after leaving the execution `preparing`; a retry resumes from recipients
  still lacking an intent, reusing `CampaignExecution` idempotency (no duplicate
  Message/Conversation/OutboxEvent, no silent audience change).

## 4. Durable deferral reasons

| Reason | Written by | State | Retry budget |
| --- | --- | --- | --- |
| `RATE_LIMIT_DEFERRED` | outbox | `failed`, `nextRetryAt`, tenant `deferred_until` | Not consumed |
| `RATE_LIMIT_COORDINATION_UNAVAILABLE` | outbox | same | Not consumed |
| `CONCURRENCY_DEFERRED` | outbox | same + scheduler | Not consumed |
| `CONCURRENCY_COORDINATION_UNAVAILABLE` | outbox | same | Not consumed |
| `CONCURRENCY_LEASE_LOST` | outbox | same | Not consumed |
| `CAMPAIGN_LINE_RATE_LIMIT` | guard → outbox | `failed`, `nextRetryAt` | Not consumed |
| `TENANT_OUTBOUND_MESSAGING_DISABLED` | outbox | parked | Not consumed |
| `MESSAGING_OUTBOUND_CAPABILITY_DISABLED` | outbox | parked | Not consumed |
| `TENANT_NOT_ACTIVE`, `COMMUNICATION_LINE_INACTIVE` | guard/outbox | park or deny | Not consumed on park |
| Provider retryable error | outbox | `failed`, retry count increments | Consumed |
| Provider unknown/timeout | outbox | quarantine uncertain | Terminal |

No new status enum was introduced: existing `failed` + `nextRetryAt` and the
existing quarantine representation are sufficient. Jitter is bounded (≤250 ms
for outbox deferrals). A worker never sleeps while holding a slot; it releases
the claim and defers.

## 5. Inbox parked

Before 2.7D a parked event returned to `pending` immediately and, being the
oldest, was selected again on the next poll: a permanently ineligible event
could monopolize the polling batch without consuming retries.

Implementation (`inbox_events.parked_until`, `park_count`):

- Parking sets `status='pending'`, clears the lease, preserves owner/line and
  the reason, increments `park_count` (backoff exponent only) and sets
  `parked_until = clock_timestamp() + min(max, base * 2^park_count) + jitter`.
- Polling excludes `pending` rows whose `parked_until` is in the future.
- The task path returns `noop` for an event still inside its backoff.
- No retry budget is consumed; no event is discarded.
- Recovery is bounded by the backoff (default ≤300 s) or immediate when the
  event is re-authorized and the backoff has elapsed. No invalidation bus is
  implemented (2.7E).

Default: base 30 s, max 300 s, 20% jitter.

The batch-window path is unchanged: it still claims events by generation and
re-parks them within the batch cycle. This is documented as a limitation, not
claimed as covered.

## 6. Fail-closed

When PostgreSQL coordination is unavailable:

- no new external effect that requires budget or a shared slot starts;
- no unlimited local fallback exists;
- no semaphore is skipped;
- no durable intent is deleted;
- the outbox records a deferral (or the rate limiter throws
  `RateLimitCoordinationError`) and the worker retries later.

A dependency failure is distinguished from normal exhaustion by the reason
code (`*_COORDINATION_UNAVAILABLE` vs `*_DEFERRED`).

## 7. Historical consumers and global infrastructure

| Consumer | Covered by 2.7D fairness/concurrency? | Covered by 2.7C shared bucket? | Containment |
| --- | --- | --- | --- |
| Private outbox (messaging + campaigns) | **Yes** | **Yes** | Full tenant/line/global path |
| Legacy campaign worker | No | No (old per-line window) | Historical campaigns only; tenant campaigns return `noop` |
| Bulk worker | No | No | Explicit historical owner; private conversations rejected |
| Export processor | No | No | Platform-admin authorization class |
| Inbox / realtime relay | Parking backoff only | No | Inbound/fan-out, not provider send budget |
| AI / direct provider calls outside outbox | No | Partial (destination anti-spam) | Not claimed |

The guarantees of this phase are explicitly **not universal**: they cover
private outbound work through the outbox plus the described parking behavior.

## 8. Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `OUTBOUND_TENANT_QUEUE_LIMIT` | 5000 | Pending intents per tenant |
| `INBOX_PARKED_BACKOFF_SECONDS` | 30 | Base parking backoff |
| `INBOX_PARKED_BACKOFF_MAX_SECONDS` | 300 | Ceiling |

The queue limit is a technical default (it comfortably holds the maximum campaign preparation of 2000 recipients plus normal messaging), not a commercial quota. It is not tied to a plan.

## 9. Tests and experiments

| Evidence | Result | Guarantee |
| --- | --- | --- |
| `__tests__/postgres/outbox-admission.postgres.test.ts` | 5/5 | Status accounting, two concurrent producers, rollback, no deletion, tenant isolation |
| `__tests__/postgres/tenant-outbound-messaging.postgres.test.ts` | 5 new | Admission 429 + recovery, shared cap, lease loss, revocation, rate-before-slots |
| `__tests__/postgres/campaign-execution.postgres.test.ts` | 2 new | Campaign + individual share budget end-to-end |
| `__tests__/postgres/inbox-execution-parity.postgres.test.ts` | 2 new (15 total) | Parked backoff, no retry consumption, no busy loop, bounded recovery, growth and ceiling |
| `__tests__/postgres/distributed-concurrency.multiprocess.postgres.test.ts` | 3/3 | Four processes bounded; crash recovery after expiry |
| `__tests__/postgres/fairness-upgrade.postgres.test.ts` | 3/3 | Upgrade preserves rows and adds safe defaults |

Backpressure evidence is bounded and local: no load harness (k6/artillery) is
installed, and none was added without authorization. Queue depth, admission and
recovery are asserted functionally; p95/p99 numbers come from the semaphore and
fairness multiprocess experiments (see the other two 2.7D documents) and are not
production capacity claims.

`P-006` remains **open**: cleanup is wired to `/tasks/cron/cleanup-rate-limits`,
but general load evidence and a scheduled invocation in the checked-in
infrastructure are still missing.

## 10. Maintenance wiring

`/tasks/cron/cleanup-rate-limits` exists in `worker-app.ts` and calls
`RateLimitMaintenanceService.run()`. In production the worker is reached only
through private Cloud Run ingress + IAM/OIDC; no route-level auth is
implemented in the Express app. No Cloud Scheduler job is defined in this
repository, so periodic invocation is an **external, unverified dependency**.
No productive infrastructure was modified. To invoke it locally:

```bash
curl -X POST "http://localhost:${WORKER_HEALTH_PORT}/tasks/cron/cleanup-rate-limits"
```

## 11. Guarantees, limitations and next dependencies

Guaranteed: atomic tenant admission; derived count with no permanent
consumption after rollback; no accepted intent lost; parked Inbox events back
off without consuming retries; fail-closed coordination.

Not guaranteed: admission for historical/bulk/export producers; immediate
recovery after authorization changes (needs 2.7E invalidation); a global queue
cap; a production load/latency target.

## Phase 2.7H (final)

Bounded load experiments (10 repetitions per multiprocess suite) kept the
limiter and semaphore invariants: admission never exceeded the persisted
capacity, no deadlock was observed, p95 stayed in the tens of milliseconds on
this hardware. PostgreSQL remains the coordinator (ADR-003). These are local
observations, not production capacity. See `INFRASTRUCTURE_LOAD_TEST_REPORT.md`.
