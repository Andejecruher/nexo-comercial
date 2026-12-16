# AI Resource Budget Implementation (Phase 2.8F.2)

**Status:** implemented on `develop` working tree. Migration
`00000000000103_resource_budgets_usage_ledger_and_quotation_fairness`.
No billing, price, subscription or payment concept exists. No provider is
enabled and no tenant receives a grant.

Related: `AI_USAGE_RESERVATION_AND_SETTLEMENT.md`,
`AI_USAGE_LEDGER_AND_RECONSTRUCTION.md`, `AI_USAGE_UNCERTAINTY_AND_OVERAGE.md`,
`QUOTATION_FAIRNESS_AND_BACKPRESSURE.md`, `ADR-009`, `ADR-003`.

---

## 1. What was missing

The 2.8F.0 audit (F-01/F-02) found no durable token, page, request or cost
accounting for AI, OCR, extraction or quotation. `AiRun` had no usage columns,
adapters normalized usage only in memory, and the only effective controls were
technical rate limits and semaphores. `RB-LIMITS` was open.

Phase 2.8F.1 added credential references and versioning but no allowance.

## 2. What this phase adds

| Layer | Implementation |
| --- | --- |
| Authority | PostgreSQL rows: policy, period projection, reservation, ledger |
| Admission | row lock + conditional `UPDATE` on `limit - consumed - reserved` |
| Identity | closed `(operation, unit)` catalogue and a stable logical request identity |
| Settlement | idempotent state transition with evidence and overage recording |
| Evidence | append-only `usage_ledger_events` with exact projection deltas |
| Fairness | existing `tenant_work_scheduler` partitioned by a new `quotation` class |
| Backpressure | per-tenant in-flight bound derived from `quotation_requests` rows |

## 3. Closed catalogues

Units implemented (`resource-budget.catalog.ts` + `resource_budget_unit`):

- `input_tokens`, `output_tokens` — provider-reported or locally estimated
  model usage.
- `requests` — one provider/worker invocation.
- `quotation_requests` — one durable quotation request.
- `document_pages` — locally counted document pages.

Operations: `ai.generate`, `ai.tool`, `quotation.request`,
`document.process`, `extraction.structured`.

A unit or operation is never read from a model output, a request body or a
header. `audio_seconds`, `ocr_pages` and `tool_invocations` were not added
because no enabled consumer can produce verifiable values in this phase.

## 4. Quantities

Quantities are PostgreSQL `BIGINT` and JavaScript `bigint`. They are never
floating point. The database bounds a policy limit to `2^62` and a reservation
to the same bound, leaving room to add counters without signed overflow.
Serialization to API-facing DTOs uses decimal strings, never `number`.

## 5. Policy semantics

`ResourceBudgetPolicy` is versioned by `(tenant, provider?, operation, unit,
version)`.

- `provider_id = NULL` is a **global policy with a finite limit**. It never
  means "unlimited".
- Resolution prefers an exact provider policy, then the global one, then the
  highest version effective at `clock_timestamp()`.
- A missing policy is a denial (`policy_missing`); an existing but inactive or
  expired policy is a denial (`policy_disabled`).
- A policy cannot grant a domain permission, enable a provider or create a
  grant. It only bounds consumption of a dimension already authorized.

No policy is created for an existing tenant by the migration. A tenant without
a policy is denied, not silently unlimited.

## 6. Period semantics

`ResourceBudgetPeriod` is identified by
`(tenant, provider, operation, unit, period_start)` and kind `daily` or
`monthly` in UTC. The window is computed from PostgreSQL `clock_timestamp()`,
never from a worker clock.

- A policy version change updates the open period's version and limit under the
  period lock. It cannot create a second allowance for the same window.
- A reservation keeps its original period. Settlement after the period window
  ends still writes to that period and never transfers capacity to the next.
- There is no automatic carry-over. A future phase may define an explicit
  adjustment; silence is not a transfer.

## 7. Permissions

Migration 103 inserts catalogue rows only:

- `tenant.providers.budgets.read`
- `tenant.providers.usage.read`
- `tenant.providers.budgets.manage`

No role, Owner or tenant receives them. `tenant.ai.execution` is not reused as
budget administration.

No HTTP route was added in 2.8F.2. The service boundary is internal and
tenant-scoped; exposing it would require its own DTO/OpenAPI contract, so
OpenAPI is unchanged. This is an explicit scope decision, not an implicit
contract.

## 8. What is not claimed

- No productive tokenization: adapters report usage; a real tokenizer is not
  installed.
- No real provider consumption is counted. Evidence uses fake adapters and
  synthetic values.
- No price, currency value or invoice exists.
- No tenant-facing budget UI or HTTP API exists.
- No quota is enabled by default.
