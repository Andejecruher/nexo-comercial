# External Effect Budget Integration (Phase 2.8F.3)

**Status:** implemented integration boundary with real PostgreSQL evidence.
No budget policy, tenant grant, provider or real usage exists.

Related: `AI_RESOURCE_BUDGET_IMPLEMENTATION.md`,
`AI_EXTERNAL_OPERATION_CATALOG.md`,
`AI_EXTERNAL_EFFECT_AUTHORIZATION_AND_BINDING.md`,
`AI_EXTERNAL_EFFECT_FENCING_AND_RECOVERY.md`,
`AI_PHASE_2.8F.2_ACCEPTANCE.md`.

---

## 1. Integration rule

A catalogued external operation declares its budget plan in the closed
catalogue. Before any provider dispatch, the gateway reserves those units
through the existing 2.8F.2 `ResourceBudgetService`; the durable binding links
the exact reservation rows that authorized it. A dispatch without at least one
active budget hold is rejected by both the gateway and a PostgreSQL trigger.

No new budget model, counter, ledger or schedule was added. Migration 104 adds
only `external_effect_budget_bindings`, a join/evidence table referencing
existing `usage_reservations`.

## 2. Catalogue budget plan

Each definition has one or more `{ unit, quantity }` entries (positive safe
integers) using the closed `resource_budget_unit` catalogue. Examples in the
seeded blocked production catalogue: `ai.generate` operations hold
`input_tokens`/`output_tokens` when a future definition enables them;
`quotation.request` holds `quotation_requests`; tool operations hold
`requests`.

The plan is server-side and immutable. A caller cannot choose a unit, quantity
or budget operation.

## 3. Reserve before dispatch

`ExternalEffectGateway` calls `ResourceBudgetService.reserve` with:

- `tenantId`, `providerId` and the catalogue `budgetOperation`;
- `logicalRequestId = idempotencyKey` (derived from the operation mode);
- `attemptOrdinal`, canonical `requestHash`, correlation id and actor;
- `deadlineAt = now + 60s`;
- units from the catalogue budget plan;
- bounded evidence `{ externalOperation, evidenceKind: 'external_effect_intent' }`.

Mapping of budget errors:

| Budget condition | Gateway error |
| --- | --- |
| insufficient limit, missing/disabled policy, invalid quantity, other denials | `budget_denied` with reason |
| same identity with different request evidence or incomplete units | `incompatible_replay` |

The reservation race, policy lookup, atomic multi-unit handling and idempotent
replay remain owned by `ResourceBudgetService`. Phase 2.8F.2's 50-way
reservation race test remains part of the regression suite.

## 4. Durable budget binding integrity

After reserve, `ExternalEffectBindingRepository.openDispatch` commits in one
PostgreSQL transaction:

1. the `external_effect_bindings` row as `authorized`;
2. one `external_effect_budget_bindings` row per held reservation/unit;
3. `authorized` evidence;
4. status transition to `in_flight`;
5. `dispatched` evidence.

Migration 104 enforces on `external_effect_budget_bindings`:

- the binding exists for the same tenant and is still `authorized` when links
  are attached;
- the reservation exists for the same tenant;
- reservation `provider_id` equals binding `provider_id`;
- reservation `operation` equals the catalogue row's `budget_operation`;
- reservation `attempt_ordinal` equals the binding attempt ordinal;
- reservation `logical_request_id` equals the binding idempotency key;
- reservation `request_hash` equals the binding request hash;
- `unit` equals the linked unit;
- the linked reservation status is `reserved` at link time;
- `(tenant_id, reservation_id)` is unique, so one hold backs at most one
  effect binding.

A trigger on `external_effect_bindings` rejects any update to `in_flight`,
`confirmed`, `failed` or `uncertain` when no budget link exists.

If binding commit fails after a successful reservation, the gateway attempts
to release each hold best-effort with release evidence
`{ kind: 'not_invoked', reference: 'dispatch_not_committed' }` so an unused
hold does not linger. If a replay discovers a differing existing binding after
reserving a new hold, it similarly releases the unused hold
(`replayed_effect_not_dispatched`).

## 5. Settlement semantics

Budget settlement happens only after the fenced binding outcome has been
recorded successfully:

| Binding outcome | Budget outcome | Evidence sent to `settle` |
| --- | --- | --- |
| `confirmed` (2xx + valid closed output schema) | `settled` with `confirmedQuantity = held quantity` | `{ source: 'provider_reported' }` |
| `failed` (definitive 4xx or failed pre-call) | `released` | `{ kind: 'not_invoked', reference: <error code> }` |
| `uncertain` (timeout, network, 408/429/5xx, malformed output) | `uncertain` (hold retained) | `{ kind: 'timeout' }` if timeout, otherwise `{ kind: 'unknown' }` |

Notes:

- `confirmedQuantity` is passed as a number; `ResourceBudgetService.settle`
  requires it for `settled` and records consumed/overage deltas from it.
- In F.3 the confirmed quantity equals the catalogued authorized hold plan.
  Provider-specific metering extraction (for example actual token usage) is
  not implemented. The evidence label `provider_reported` records that
  settlement is based on the provider response path; it does not claim a
  measured meter value beyond the validated confirmed response.
- `uncertain` never releases and never settles. The hold is retained in
  `usage_reservations.status = 'uncertain'` and period `uncertain_amount`, and
  replay returns `uncertain` without calling transport or settle again.
- Release evidence is explicitly `not_invoked` with a bounded reference, as
  required by 2.8F.2. A failed pre-call (revoked credential/authorization) and
  a definitive 4xx both use this path because the provider did not consume the
  authorized quantity under the declared contract.
- Settlement is idempotent at the budget service; the gateway does not call it
  twice on replay.

## 6. Transactional boundaries and residual risk

Three separate database operations are involved: reservation, binding commit
(with links) and settlement. They are deliberately not one giant transaction
because no network call may occur while holding budget/binding locks.

Consequences that must be stated honestly:

- Binding commit itself is atomic (intent + links + evidence); a partial link
  set cannot be visible.
- A crash after reservation but before binding commit can leave an active hold
  with no binding. There is no automated stale-hold cleanup in F.3.
- A crash after the fenced binding completion but before budget settlement can
  leave a terminal `confirmed`/`failed`/`uncertain` binding with an
  unsettled/active reservation. No automatic repair or reconciler exists in
  F.3.
- Settlement failure raises `settlement_failed`; the already-recorded binding
  outcome remains terminal and is not rolled back.
- No provider can be trusted to enforce the reserved maximum; the reservation
  is an internal cost/capacity guard, not a provider-side quota.

These are explicit conditions/limitations in
`AI_PHASE_2.8F.3_ACCEPTANCE.md`; crash-injection tests are not claimed.

## 7. Evidence

Unit (`external-effect-boundary.test.ts`) asserts:

- budget refusal denies before binding/transport;
- holds exist and are `reserved` before transport; settlement uses the held
  quantity; uncertain keeps the hold and replays do not re-settle;
- failed 4xx releases the hold with `not_invoked` evidence;
- authorization/credential failures before the call release unused holds.

PostgreSQL (`external-effect-boundary.postgres.test.ts`) with the real
`ResourceBudgetService` and real schema asserts:

- real policy/period/reservation rows are created for both units before the
  fake transport sends (observed inside transport callback);
- binding is `in_flight`, two links exist and both reservations are still
  `reserved` at send time;
- after confirmed response, both reservations are `settled`, reserved amounts
  are released and consumed/ledger deltas exist; replay does not add calls,
  holds, settlements or evidence rows;
- triggers reject linking another tenant's binding/reservation, a mismatched
  unit, a non-`reserved` reservation and duplicate reservation links;
- cross-tenant effect ownership fails and the unused hold is released;
- revoked credential before send leaves binding `failed` and holds released;
- uncertain timeout contains the outcome, reservations remain `uncertain`,
  hold retained, replay returns stored uncertain with no second call or
  settlement.

## 8. Non-claims

- No price, billing, monetary cost or tenant budget administration exists.
- No real provider usage/tokenizer metering is implemented.
- No automatic stale-hold recovery, reconciler or compensation exists.
- No tenant policy, capability or permission is created or enabled by this
  integration; tests create synthetic policies only inside disposable
  databases.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 resolves an uncertain hold only from a settlement proven by a decided reconciliation, in the same transaction. Overage is recorded, never billed. Consumer budget coverage remains incomplete.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
The gateway now accepts an exact budget planner and a measured-usage meter.
Reported dimensions settle at the measured quantity (overage recorded), missing
dimensions stay `uncertain` and keep their hold, and `settleBatch` commits all
decisions of one attempt in one transaction. Binding completion and budget
settlement remain separate transactions. See
[F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
