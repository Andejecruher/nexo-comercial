# Quotation Fairness and Backpressure (Phase 2.8F.2)

**Status:** E6-F04 fixed with real-PostgreSQL evidence. The `quotation` work
class is added to the existing scheduler. No new scheduler, token bucket or
semaphore exists. No quotation is executed against a real multicotizador.

Related: `FAIRNESS_AND_WORK_SELECTION.md`,
`CROSS_WORKLOAD_FAIRNESS_PARTITION.md`, `DISTRIBUTED_CONCURRENCY_CONTROL.md`,
`AI_QUOTATION_IDEMPOTENCY_AND_RECOVERY.md`.

---

## 1. Defect E6-F04

Before this phase, `QuotationRepository.claimNext` selected:

```sql
SELECT c.id FROM quotation_requests c
JOIN tenants t ON t.id = c.tenant_id AND t.status = 'active'
WHERE c.status = 'pending' AND c.deadline_at > clock_timestamp()
ORDER BY c.created_at ASC, c.id ASC
FOR UPDATE OF c SKIP LOCKED
LIMIT 1
```

That is global FIFO. One tenant with a large backlog delayed every other
tenant, regardless of how little work they had.

## 2. Reproduction

`backend/src/__tests__/postgres/quotation-fairness.postgres.test.ts` creates
real rows and runs the exact legacy query as evidence:

- Tenant A: 10 pending requests with the oldest timestamps.
- Tenant B: 1 pending request, newer.
- Legacy selection returns A's oldest request, never B's.

The test keeps the legacy SQL verbatim so the before/after comparison is
reproducible, not reconstructed from memory.

## 3. After: existing fair cursor, new class

`WORK_CLASSES` now includes `quotation` (closed catalogue, database CHECK in
migration 103). Claim uses the same pattern as the outbox selector:

```
eligible requests
  → distinct eligible tenants
  → exclude deferred tenants for work_class = 'quotation'
  → exclude tenants at their in-flight bound
  → try advisory xact lock per tenant (never waits)
  → order by last_served_at NULLS FIRST, tenant id
  → rank requests per tenant
  → take one round-robin row
  → UPDATE ... RETURNING
  → markServed(tenant, 'quotation') in the same transaction
```

The cursor is order, not budget. Migration 103 adds no rate-limit bucket and no
concurrency resource. Existing global/tenant/line/destination limits still
arbitrate every send.

## 4. Backpressure

Per-tenant in-flight work is derived from the authoritative
`quotation_requests` rows (`status = 'running'`), with a conservative bound
(`QUOTATION_MAX_IN_FLIGHT_PER_TENANT`, default 2, range 1..100). It is checked
in the same claim transaction under the tenant advisory lock.

Why not `DistributedSemaphore`? The in-flight set is already durable and owned
by `quotation_requests`; a lease table would be a second source of truth for
the same fact and would need its own recovery. The existing semaphore is reused
where it protects a resource that has no durable owner row (outbound capacity).
If a future provider needs a separate per-provider slot, the semaphore is the
right tool for that distinct dimension.

The default is a conservative test value, not an approved production limit.

## 5. Evidence

8 real-PostgreSQL tests:

| Scenario | Result |
| --- | --- |
| Legacy FIFO starves B | reproduced |
| Never-served tenant served first | passes |
| 20 vs 10 backlog, 10 claims | difference ≤ 1, both served |
| In-flight cap 1 | second claim denied until first finishes |
| Deferred tenant | skipped in quotation, outbox cursor unaffected |
| Suspended tenant | not eligible |
| Two concurrent claimers | exactly one claim, attempts = 1 |
| Class isolation | outbox cursor unchanged by quotation service |

A finite sample can show a skew; it cannot prove universal absence of
starvation. The claim is: round-robin over eligible work with a durable cursor,
bounded in-flight work and no cross-class cursor interference.
