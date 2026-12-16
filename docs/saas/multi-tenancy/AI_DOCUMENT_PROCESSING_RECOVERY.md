# Document Processing Recovery (Phase 2.8E.3)

**Status:** implemented and exercised against a disposable PostgreSQL database.

---

## 1. Durable claim

`DocumentProcessingRepository.claimNext` runs one short transaction:

- candidates are `pending`, due, before deadline, not deferred in the
  `document` work class;
- `FOR UPDATE OF j SKIP LOCKED` through the update;
- a per-tenant advisory transaction lock serializes the concurrency decision;
- the running count for the tenant must be below 2;
- the job gets a fresh `attempt_token`, lease owner, lease expiry bounded by
  the deadline, and `attempts + 1`;
- `TenantWorkScheduler.markServed` advances the document-class cursor.

No second scheduler was introduced.

## 2. Fencing

Every settlement is:

```sql
UPDATE ... WHERE id = ? AND status = 'running' AND attempt_token = ?
```

A stale worker updates zero rows and writes no result. A result row also has a
unique `job_id`, so a duplicate result is impossible.

## 3. Lease expiry and crash points

| Crash point | Outcome |
| --- | --- |
| before claim commit | job stays pending |
| after claim, before read | lease expires, job returns to pending |
| during validation/parse | lease expires, retry until attempts exhausted |
| after result + job commit | terminal succeeded; recovery sees the result |
| worker alive but lease lost | heartbeat marks it lost; settlement is fenced |

Recovery:

- a running job with a confirmed result is settled `succeeded`, never re-run;
- otherwise attempts below the cap return to `pending` with a bounded backoff;
- attempts at/above the cap become `failed` (`lease_expired`);
- a pending/running job past its deadline becomes `failed`
  (`deadline_exceeded`).

## 4. Heartbeat

The worker renews the lease at about one third of the lease duration:

- it never extends `deadline_at`;
- it never restores authority or resets counters;
- a failed renewal marks the attempt lost;
- the timer is unref'd and cleared in `finally`.

## 5. Cancellation and revocation

- Cancel is allowed from `pending`/`running`; it releases the lease but keeps
  the attempt token as evidence.
- A late worker settlement is rejected by the status+token predicate.
- A confirmed result is never reversed; cancel returns `409`.
- An already cancelled job is idempotent.
- Authority loss during processing settles `revoked`.

## 6. Retry classification

- `blocked`: content/security/unsupported/no extractor -> terminal.
- `retryable`: storage failure, adapter timeout, transient technical failure ->
  bounded retry, then `failed`.
- `revoked`: lost tenant/membership/permission/capability/gate.
- `uncertain` is not used as a generic parser failure.

## 7. Verified scenarios

`document-processing.postgres.test.ts` proves: exclusive concurrent claim,
stale-token rejection, recovery and re-claim with a new token, no duplicate
result, late result after cancellation, deadline terminal state, and terminal
non-revival enforced by a trigger.
