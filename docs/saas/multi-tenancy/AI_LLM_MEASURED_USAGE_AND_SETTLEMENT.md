# LLM Measured Usage and Settlement (Phase 2.8F.5.4.1)

## 1. Problem in F.5.4.0

The external gateway settled each reservation at its reserved quantity. That
is a hold, not a measurement: a provider reporting fewer tokens still consumed
the whole hold, and a provider reporting more was truncated.

## 2. Measured path

The gateway accepts an optional `usageMeter`. For the OpenAI Responses
operation it reads the raw envelope and returns integer counts:

| Gateway unit | Provider metadata | Rule |
| --- | --- | --- |
| `input_tokens` | `usage.input_tokens` | Total, as reported |
| `output_tokens` | `usage.output_tokens` | Total, as reported (already includes reasoning) |
| `requests` | a received response | Exactly 1 |
| breakdown | `input_tokens_details.cached_tokens`, `output_tokens_details.reasoning_tokens` | Recorded as metadata only; never added again |

`total_tokens` must equal `input_tokens + output_tokens`, cached tokens must not
exceed input tokens and reasoning tokens must not exceed output tokens.
Incoherent metadata is treated as missing, not repaired. No floating point is
used; every quantity is a non-negative safe integer and PostgreSQL stores
BIGINT.

## 3. Settlement rules

- Reported dimension: `settled` with the measured quantity. Above the hold, the
  real overage is recorded by the existing budget service.
- Unreported dimension: `uncertain`; the hold is retained.
- No meter configured: historical hold-based settlement (documented legacy
  behavior, not used by the extraction operation).
- Meter configured but no usage: every dimension stays `uncertain`.

## 4. Atomicity

`ResourceBudgetService.settleBatch` settles all reservations of one attempt in
a single PostgreSQL transaction. A failure rolls back every dimension: no
attempt is half-settled. It reuses the same lock order (period → reservation),
ledger events and projection checks as single settlement.

## 5. Separation of certainties

- **Execution certainty:** the effect binding outcome (`confirmed`,
  `failed`, `uncertain`).
- **Consumption certainty:** measured usage, missing metadata or uncertain.
- **Result validity:** schema/evidence/refusal validation.

A response that was consumed but rejected for schema, refusal, truncation or
invalid evidence still settles the measured usage. A job without a usable
result does not release its hold merely because the result was unusable.

## 6. Evidence

`backend/src/__tests__/unit/external/external-effect-measured-usage.test.ts`
covers below-hold, above-hold overage, missing usage, partially missing usage,
rejected output with accounted usage, real meter breakdown handling, one
transport call, lost response uncertainty and the sequential fallback.

## 7. Limits

`settleBatch` is atomic across dimensions, but completing the binding and
settling the budget are two transactions. A crash between them is recoverable
from the durable binding/receipt but is not automatically repaired here.
`D-REC` remains open.

## Phase 2.8F.5.4.1.1 update (2026-12-15)
A crash during `settleBatch` (PostgreSQL backend terminated) rolls the whole
settlement back: reservations stay `reserved` and no `usage_settled` ledger
event exists. Recovery after a committed settlement does not add a second
event. See [F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).
