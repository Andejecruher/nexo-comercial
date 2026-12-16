# AI Usage Ledger and Reconstruction (Phase 2.8F.2)

**Status:** implemented. The ledger is append-only at the database level and the
period counters are a projection of it. No productive reconstruction is run.

Related: `AI_USAGE_RESERVATION_AND_SETTLEMENT.md`,
`AI_RESOURCE_BUDGET_IMPLEMENTATION.md`, `TABLE_CLASSIFICATION.md`.

---

## 1. Ledger shape

`usage_ledger_events` is one immutable row per recognized transition:

| `event_kind` | `reserved_delta` | `consumed_delta` | `uncertain_delta` | `overage_delta` |
| --- | --- | --- | --- | --- |
| `reservation_created` | `+held` | 0 | 0 | 0 |
| `usage_settled` | `−held` | `+confirmed` | `−releasedUncertain` | `+overage` |
| `reservation_released` | `−held` | 0 | `−releasedUncertain` | 0 |
| `usage_uncertain` | 0 | 0 | `+held` | 0 |
| `overage_recorded` | 0 | 0 | 0 | `+overage` |

`usage_settled` records the FULL confirmed quantity. It never truncates to the
hold. `overage_recorded` is a separate incident event with zero counter deltas,
so the overage is not counted twice.

Each row also stores the reservation, unit, policy version, logical request,
attempt, request hash, actor, bounded reason, correlation id and bounded
evidence. It never stores a prompt, document, secret, header or provider
response body.

## 2. Idempotency

`UNIQUE (tenant_id, reservation_id, unit, event_kind)`.

A technical retry cannot append the same event twice. The service checks the
reservation state first and returns a replay; the unique index is the final
backstop if two callers race.

## 3. Append-only enforcement

A `BEFORE UPDATE OR DELETE` trigger raises
`usage ledger events are append-only`. The test suite attempts both operations
directly in SQL and expects the database to reject them.

`usage_reservations` also rejects `DELETE`: history is durable. Policies are
referenced with `ON DELETE RESTRICT`.

## 4. Projection and reconstruction

`resource_budget_periods` stores:

```
reserved_amount, consumed_amount, uncertain_amount, overage_amount, revision
```

`revision` must increase by exactly one on every update. Consumed, uncertain
and overage can never decrease. `reserved_amount` may decrease only when a hold
is settled or released.

`ResourceBudgetService.checkPeriodProjection(tenantId, periodId)` rebuilds the
counters read-only:

```sql
SELECT sum(e.reserved_delta), sum(e.consumed_delta),
       sum(e.uncertain_delta), sum(e.overage_delta)
FROM usage_ledger_events e
JOIN usage_reservations r
  ON r.tenant_id = e.tenant_id AND r.id = e.reservation_id
WHERE e.tenant_id = $1 AND r.period_id = $2
```

and compares them with the stored row. A mismatch is returned as an incident;
the method never repairs silently. The initial state needed for a rebuild is the
versioned policy limit, which is not derived from the ledger.

Evidence: after a reserve + settle, the check matches exactly; after a direct SQL
tamper of `consumed_amount` (with a legal revision increment) the check reports
`matches: false`, stored 12, projected 11.

## 5. What is not claimed

- No production reconstruction or repair job exists.
- A negative divergence (stored lower than the ledger) is detectable but cannot
  be auto-repaired because consumed is monotonic by design.
- Retention of ledger rows is still `D-RET` open.
- The ledger is technical evidence, not an invoice, tax record or balance.
