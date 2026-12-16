# Quotation Idempotency and Recovery

## Identity

One logical quotation request is identified by:

```
idempotencyKey = sha256(tenantId:caseId:requestHash)
requestHash    = sha256({tenant, case, schema pin, adapter, inputHash})
inputHash      = sha256(pinned input snapshot)
```

The snapshot is taken from consolidated fields at admission and can never be
updated (`quotation_requests_guard`). A technical retry is another attempt on
the same row, not a new request. A legitimate data change produces a different
request hash and therefore a different identity; the active request must be
resolved first.

## Replay

| Situation | Outcome |
| --- | --- |
| Same idempotency key, same request hash | replay of the existing request |
| Same idempotency key, different request hash | `QUOTATION_REPLAY_INCOMPATIBLE` |
| One active request per case | partial unique index `uq_quotation_requests_active_case` |
| Adapter replay with the same key/hash | byte-identical fake response |
| Adapter replay with the same key and another hash | explicit incompatible rejection |

## Durable processing

The worker reuses the established PostgreSQL pattern:

- exclusive claim with `FOR UPDATE SKIP LOCKED`;
- per-attempt UUID `attempt_token`;
- lease bounded by the request deadline;
- attempt counter;
- fenced settlement (`attempt_token` must still match);
- deadline expiry;
- bounded recovery of expired leases.

There is no second scheduler and no duplicated budget. The adapter runs between
claim and settlement, so no transaction stays open during it.

## Crash matrix

| Crash point | Effect |
| --- | --- |
| Before adapter call | lease expires; request returns to `pending`; same identity |
| After adapter call, before settlement | lease expires; retry may call the adapter again with the same idempotency key |
| After request settlement, before case update | settlement transaction is atomic; both commit together or neither does |
| After result, before workflow checkpoint | the workflow effect receipt is recoverable; it never repeats a confirmed effect |
| Stale worker after lease loss | fenced update changes zero rows |

## Uncertain

An uncertain request:

- keeps its request id, request hash, input snapshot and evidence;
- is terminal and is never resent automatically;
- is never marked successful without adapter evidence;
- is not reactivated by a wait resume;
- produces no fallback quotation;
- enables no later effect.

The case moves to `review_required`. The result is stored with
`UNCERTAIN_NO_AUTOMATIC_RESEND`.

A future reconciliation contract would require an authorized operator,
provider-side evidence, an explicit decision (`confirm`, `reject`, `retry as
new request`) and a new identity when the input changes. Phase 2.8E.5 does not
implement universal administrative reconciliation.

## Revocation and cancellation

Cancellation is a one-way terminal request status; a confirmed result is never
reversed. Removing authority prevents new admissions and new workflow effects. A
request already claimed under a valid lease is not retroactively "un-sent"; its
outcome is recorded honestly.
