# AI Structured Extraction Recovery (Phase 2.8E.4)

**Status:** implemented and tested against real PostgreSQL. Distributed
multi-process crash tests are not claimed; the evidence is lease expiry plus
fenced settlement in real database transactions.

---

## 1. Durable primitives

| Primitive | Implementation |
| --- | --- |
| Exclusive claim | `UPDATE ... WHERE status='pending'` inside a transaction, `SKIP LOCKED` candidate scan |
| Tenant serialization | `pg_try_advisory_xact_lock(hashtextextended(tenant_id))` |
| Lease | `lease_expires_at = LEAST(deadline, now + 60s)` |
| Attempt token | fresh UUID per claim, unique, checked on settlement |
| Fencing | settlement requires `status='running' AND attempt_token = token` |
| Heartbeat | extends only a live lease of the same attempt, never the deadline |
| Deadline | absolute `deadline_at`, enforced at claim and by a sweeper |
| Recovery | expired lease → retry with backoff, or failed at max attempts |
| Backpressure | bounded active rows per tenant, bounded running rows per tenant |
| Fairness | existing `document` work class, one scheduler, no second scheduler |

## 2. Crash windows

| Window | Consequence | Guarantee |
| --- | --- | --- |
| Crash before claim | Row stays pending | A later worker claims it normally |
| Crash after claim, during provider call | Lease expires | Recovery returns it to pending with a **new** token; attempts are preserved |
| Result computed but not persisted | Nothing written | Settlement is one transaction; a retry recomputes it |
| Crash after commit | Job and result are both committed | Recovery sees the result and settles the job as succeeded, never re-runs it |
| Lease expired while worker still runs | Old worker may finish late | Its token no longer matches; settlement writes zero rows |
| Stale worker after recovery | A new attempt owns the row | Old worker cannot overwrite the new result |
| Cancellation during run | Job becomes `cancelled` | Late settlement is rejected |
| Revocation during run | Job becomes `revoked` | No result is written |
| Deadline exceeded | `failed` / `deadline_exceeded` | No further claim |
| Replay of the same request | Same idempotency key | Same job is returned, never a duplicate |
| Incompatible replay | Different schema/config/source while active | 409, no second active job |
| Result incompatible with its job | Schema/source pin mismatch | Database trigger refuses the insert |

## 3. Budget rules

- An attempt is never reset by recovery; `attempts` is monotonic (database
  guard).
- Backoff is bounded exponential; the absolute deadline is never extended by a
  heartbeat or a retry.
- A confirmed result is never reversed by cancellation, recovery or a late
  attempt.
- Terminal statuses (`succeeded`, `failed`, `blocked`, `cancelled`, `revoked`)
  cannot be revived (database guard).

## 4. Evidence

- `structured-extraction.postgres.test.ts`: concurrent claim, expired-lease
  recovery, stale-token settlement, cancellation and late result, deadline
  expiry, revocation.
- `structured-extraction-upgrade.postgres.test.ts`: additive upgrade with
  preserved source rows.
- Unit tests for deterministic parsing and validation.

## 5. Not claimed

- A real `SIGKILL` of a worker process mid-call.
- Multi-process clock skew beyond PostgreSQL `clock_timestamp()`.
- Forcible termination of a provider that ignores the timeout. The port has no
  abort channel; the timeout bounds how long the worker waits, while a real
  provider's internal work would need process isolation to be killed. The fake
  provider is not a real model.
