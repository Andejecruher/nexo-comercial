# Uncertain Budget Resolution (Phase 2.8F.4)

**Status:** implemented; default-off. Companion to
`AI_USAGE_UNCERTAINTY_AND_OVERAGE.md` and
`AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md`.

---

## 1. The 2.8F.2 invariant and the single relaxation

Phase 2.8F.2 made every terminal reservation status final:

- `prevent_usage_reservation_identity_mutation` refused any status change from
  a non-`reserved` state.
- `enforce_resource_budget_period_projection` allowed `uncertain_amount` only
  to grow.

That was correct while there was no reconciliation path. Migration 105 relaxes
exactly one transition and nothing else:

| Transition | Before | After |
| --- | --- | --- |
| `uncertain → settled` | forbidden | allowed only with a committed settlement of a decided reconciliation |
| `uncertain → released` | forbidden | allowed only with a committed settlement of a decided reconciliation |
| `uncertain → reserved/pending` | forbidden | still forbidden |
| `settled/released → anything` | forbidden | still forbidden |
| `consumed_amount` decrease | forbidden | still forbidden |
| `overage_amount` decrease | forbidden | still forbidden |
| `uncertain_amount` decrease | forbidden | allowed (resolution only) |

The trigger proves it by querying
`external_effect_reconciliation_settlements` joined to a `decided`
reconciliation whose `outcome` equals the new reservation status. A plain SQL
`UPDATE usage_reservations SET status = 'settled'` is rejected with
`an uncertain reservation is only resolved by an authorized reconciliation`.

## 2. Resolution is inside the reconciliation transaction

`resolveUncertainWithin(tx, input)` in `resource-budget.service.ts` runs inside
the transaction that writes the decision:

1. It locks the period first, then the reservation (the same lock order as
   reserve/settle, so no deadlock is introduced).
2. It refuses anything but an `uncertain` reservation and checks the outcome
   matches the reconciliation decision.
3. It decrements `reserved_amount` and `uncertain_amount` by the held
   quantity, adds the confirmed quantity to `consumed_amount`, and adds any
   excess to `overage_amount`, bumping `revision` by exactly one.
4. It writes the ledger events (`usage_settled` or `reservation_released`, plus
   `overage_recorded` when the confirmed quantity exceeds the hold), reusing
   the existing 2.8F.2 event kinds and their delta-shape constraints.
5. It flips the reservation to `settled` or `released`.

Because the settlement trigger is `DEFERRABLE INITIALLY DEFERRED`, the decision,
the settlement rows, the ledger rows and the reservation update commit
together or not at all.

## 3. Why the reservation id, not the binding, is the unit

A budget hold is a reservation, and a reservation can be shared across units
(`input_tokens`, `output_tokens`, …). Reconciliation settles per reservation so
each unit keeps its own ledger row and its own projection. If a unit's
consumption is unknown, that reservation is left uncertain rather than
released: releasing it would free capacity that may already be spent.

## 4. Overage

If the provider proves consumption greater than the reserved quantity, the
excess is recorded as overage (`overage_recorded`) and added to
`overage_amount`. It never silently increases `consumed_amount` beyond the
period limit; the overage remains visible for commercial follow-up, which is
out of scope here.

## 5. Non-claims

- This is not billing. There is no price, currency or invoice row.
- This does not make `uncertain_amount` a free counter: only a settlement row
  of a decided reconciliation can decrease it.
- A reservation that was never uncertain cannot be changed by this path.
