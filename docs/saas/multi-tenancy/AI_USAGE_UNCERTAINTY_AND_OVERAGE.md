# AI Usage Uncertainty and Overage (Phase 2.8F.2)

**Status:** implemented states and evidence rules; reconciliation is deferred to
Phase 2.8F.4. No real provider is involved.

Related: `AI_USAGE_RESERVATION_AND_SETTLEMENT.md`,
`AI_USAGE_LEDGER_AND_RECONSTRUCTION.md`,
`WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`.

---

## 1. Why uncertainty is a state, not an error code

A timeout, a connection reset or a worker crash after send does not prove that
the provider did nothing. Treating it as zero consumption would free capacity
that may already be spent. The reservation therefore stays held as
`uncertain`.

Rules:

- A local cancel is not evidence that the provider did not execute.
- A lease expiry is not evidence of zero consumption.
- Only evidence that the operation was not invoked, that consumption is
  confirmed zero, or an authorized resolution can release a hold.
- `uncertain` is terminal in 2.8F.2. A later attempt to settle it returns
  `reconciliation_required`. Phase 2.8F.4 will add the explicit, audited path.

`uncertain_amount` is a projection subset of `reserved_amount`. It supports
observability and reconstruction; it does not create a second hold.

## 2. Overage

The provider is the source of truth for what it consumed. When it reports more
than the hold:

- the full reported amount is consumed (`consumed += confirmed`);
- `reserved -= held` only removes the hold;
- `overage_amount += confirmed - held`;
- an `overage_recorded` event stores the excess as evidence;
- `available = limit - consumed - reserved` becomes negative and new
  admissions are denied by the same conditional update.

Nothing is truncated, hidden or reclassified as failure.

## 3. Two different guarantees

| Guarantee | What it means | Evidence |
| --- | --- | --- |
| No internal over-reservation | concurrent admissions cannot both pass the same limit | DIRECT (real PostgreSQL race test) |
| Effective provider maximum | the provider accepts at most the reserved amount | **not established** |
| Unexpected consumption | overage is visible and blocks new admission | DIRECT (real PostgreSQL test) |

A reservation is a budget control, not a hard provider-side cap. A provider may
ignore `maxTokens`, bill retries, or count tokens differently. The system never
claims that a reservation alone enforces an external maximum.

## 4. Evidence sources

Settlement declares one:

- `provider_reported` — the adapter's usage payload;
- `local_verified` — a locally countable unit (for example a page count);
- `estimated` — a heuristic (for example an input estimate).

Estimates are stored with their provenance and are never presented as confirmed
commercial consumption. No exact tokenizer is installed, so token estimates
remain estimates.

## 5. Recovery boundaries

| Situation | Hold | Reason |
| --- | --- | --- |
| Crash before reserve | none | no capacity was held |
| Crash after reserve, before call | held | lease age alone does not prove no call |
| Crash after possible call | held / uncertain by recovery | may have consumed |
| Late provider result | settles only under the original identity | a new attempt is not free |
| Obsolete worker | cannot settle another worker's reservation identity | tenant + reservation identity |
| Deadline exceeded | uncertain, not released | timeout ≠ zero |

Automatic recovery may mark a stale reservation `uncertain` with audit. It may
not release it. No universal administrative reconciliation exists in this
phase.

---

## Phase 2.8F.4 status (2026-12-15)

The deferred reconciliation path now exists: an uncertain reservation can only move to settled/released through a committed settlement of a decided reconciliation (migration 105, `resolveUncertainWithin`). Non-decisive outcomes leave it uncertain.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
Cached input and reasoning tokens are breakdown metadata already included in
their totals; they are never added again. Incoherent usage metadata is treated
as missing. Overage is recorded in full, not truncated. Unknown dimensions
retain their hold and remain unresolved until an authorized reconciliation.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
