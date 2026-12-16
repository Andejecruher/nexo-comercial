# External Effect Fencing and Recovery (Phase 2.8F.3)

**Status:** implemented fencing, replay and uncertain containment. Only
gateway-level fencing and containment are implemented; Phase 2.8F.4
reconciliation and approval are NOT implemented. No automatic retry, release
or recovery job exists.

Related: `AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`,
`AI_EXTERNAL_EFFECT_AUTHORIZATION_AND_BINDING.md`,
`AI_EXTERNAL_EFFECT_BUDGET_INTEGRATION.md`,
`JOB_RECOVERY_AND_RECONCILIATION.md`, `D-REC` remains open.

---

## 1. What is fenced

Each dispatch opens one durable `external_effect_bindings` row with:

- `attemptOrdinal` (unique per tenant/effect kind/effect id);
- random `attemptToken` generated per dispatch (injectable in tests);
- idempotency mode/key (unique per tenant/provider/operation/key);
- canonical `requestHash` covering provider, operation, method, URL and
  canonical body;
- immutable `intentSnapshot` with resolved destination, pinned IP address(es),
  bounds and auth scheme (no secret);
- linked budget reservation rows committed in the same transaction as the
  `in_flight` transition.

Completion (`ExternalEffectBindingRepository.completeInFlight`) is a
conditional update inside a transaction:

```
WHERE id = bindingId
  AND tenant_id = tenantId
  AND attempt_token = token
  AND status = 'in_flight'
```

Only when exactly one row changes does it append `response`/`contained`/
`denied` evidence. Zero rows returns `applied: false`; the gateway raises
`fencing_rejected` and does not settle the budget. A stale worker therefore
cannot overwrite another attempt's outcome or trigger settlement for the stale
attempt.

Database triggers independently reject:

- changes to effect identity, attempt token/ordinal, idempotency identity,
  request hash, intent snapshot, principal, correlation or creation time;
- transitions outside the closed lifecycle or out of terminal states;
- `in_flight`/terminal status without a linked budget hold;
- `confirmed` without transport evidence (`http_status`, `response_bytes`,
  `result_hash`, `finished_at`);
- updates/deletes of evidence rows.

## 2. Replay and conflict behavior

| Existing binding for the identity | Gateway behavior |
| --- | --- |
| `confirmed`, compatible identity/hash/attempt | returns `confirmed`, `replayed: true`, `strippedAuthorityFields: false`, no transport call, no settle |
| `failed`, compatible | returns stored `failed`/error, no call |
| `uncertain`, compatible | returns stored `uncertain`/error, no call, no release |
| `in_flight` | `in_flight_conflict` (no second dispatch) |
| compatible identity but different request hash/effect/attempt/mode | `incompatible_replay` |
| `denied` or `authorized` | `idempotency_conflict` |

Budget reserve uses the same logical idempotency identity and request hash, so
a same-identity replay normally returns a replayed hold without creating a new
one. If a replay arrives with a different attempt ordinal and creates a fresh
hold before the existing binding identity conflict is detected, the gateway
releases that unused hold best-effort (`replayed_effect_not_dispatched`).

## 3. Uncertain outcome containment

`uncertain` is entered when no definitive provider result is available:

- transport timeout/network/TLS error (including request timeout);
- HTTP 408, 429 or 5xx;
- 2xx body that is not valid JSON object or fails the closed output schema;
- local abort due to oversized/compressed/non-JSON response (mapped to
  transport errors → uncertain unless classified before send).

For an uncertain outcome the gateway:

1. records the binding `uncertain` under the attempt fence with a bounded
   `error_code` and `finished_at`;
2. appends `contained` evidence;
3. settles each linked reservation as `uncertain` with evidence `{ kind:
   'timeout' }` or `{ kind: 'unknown' }`, which retains the hold in the
   ledger/projection;
4. returns `{ status: 'uncertain', bindingId, replayed: false, errorCode }`.

Subsequent replay returns the stored `uncertain` result and never calls
transport, never creates a new budget hold, never releases the retained hold
and never marks it confirmed/failed. There is no retry loop and no automatic
recovery worker.

A local pre-send rejection (forbidden credential header detected before the
socket call) is classified `failed` with `credential_header_rejected`, not
uncertain. A revoked authorization or credential revalidation failure before
the send is `failed` and releases the hold with `not_invoked` evidence.

## 4. Recovery gaps (explicit)

- **No reconciliation implementation.** `D-REC` stays open. A future Phase
  2.8F.4 may add dedicated reconciliation with evidence, permission and audit;
  F.3 does not.
- **No crash-injection test.** There is no process-kill test proving behavior
  when a worker dies after transport accepted the request or between binding
  completion and budget settlement. Correctness of conditional updates and
  triggers is verified, not full crash recovery.
- **No automatic repair.** A crash after reservation/binding commit can leave
  an active hold or an `in_flight` binding that no worker will complete; an
  explicit operator process is out of scope. A crash between terminal binding
  completion and budget settlement can leave a terminal binding with an active
  reservation; `settle` is idempotent on the budget side, but no background
  caller retries it.
- **No production caller integration.** No outbox, workflow, AI or quotation
  runtime currently calls this gateway; the boundary is not yet wired into
  any worker lifecycle.
- **No provider status query.** `provider_status_query` is catalogued as a
  declaration only; no query adapter exists.

## 5. Evidence

Unit tests assert stale attempt token raises `fencing_rejected` without
settlement, in-flight conflict rejects a second attempt, confirmed/uncertain/
failed replays avoid second calls/holds/settlements, incompatible replay is
rejected, and uncertain keeps `uncertain` settlement.

PostgreSQL test verifies triggers reject identity mutation, confirmed without
transport evidence, terminal mutation, evidence update/delete; repository
stale token returns `applied: false` and leaves row `in_flight`; valid fenced
completion writes response evidence; uncertain chain retains both `uncertain`
reservations and replay does not resend or add evidence.

## 6. Non-claims

- At-most-once delivery to a provider is not claimed; the guarantee is
  at-most-one durable intent/attempt fence and honest uncertain containment.
- No exactly-once external effect, no compensation, no automatic reconciliation
  and no universal retry exists.
- No approval engine exists; all operations requiring human approval stay
  blocked.

---

## Phase 2.8F.4 status (2026-12-15)

Reconciliation does not reuse the attempt fence: it is a separate decision that leaves the fenced binding terminal and unchanged. A killed reconciliation transaction rolls back entirely (verified with an independent killed process).

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
