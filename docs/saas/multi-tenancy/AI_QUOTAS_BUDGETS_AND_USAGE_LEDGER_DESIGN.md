# AI Quotas, Budgets and Usage Ledger Design (Phase 2.8F.0)

**Status:** design only. No counter, ledger, quota, permission or migration is
created. No price list is invented.

Related: `AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md` (F-01, F-02),
`DISTRIBUTED_RATE_LIMITING.md`, `DISTRIBUTED_CONCURRENCY_CONTROL.md`,
`FAIRNESS_AND_WORK_SELECTION.md`, `ADR-009`.

---

## 1. Vocabulary (kept distinct)

| Term | Meaning | Example |
| --- | --- | --- |
| **Rate limit** | Technical request rate over a window | 5 sends/s per line |
| **Quota** | Hard allowance over a period | 2,000 OCR pages / month / tenant |
| **Budget** | Monetary or unit ceiling | 50 USD estimated LLM spend / month |
| **Reservation** | Capacity held before an operation | reserve 8,000 input tokens |
| **Confirmed consumption** | Provider-reported or evidence-backed units | `usage.input_tokens = 6,120` |
| **Estimated cost** | Units × an approved price source | never invented here |
| **Billing** | Commercial invoicing | **out of scope** |

A rate limit does not bound spending, and a budget does not schedule work. All
three can apply to one operation.

---

## 2. Inventory of what exists today

- Distributed token buckets and semaphores for outbound messaging
  (`outbound_line_*`, `outbound_tenant_*`, `concurrency_*`) and per-work-class
  fair cursors.
- Provider timeouts and retry caps (`NVIDIA_*`, `AI_TIMEOUT_MS`,
  `MULTIMODAL_TEST_*`).
- No token, page, request or cost counter for AI, OCR, extraction or quotation.
- No reservation, settlement or ledger. `AiRun` has no usage columns (F-01).

So the only effective controls are technical capacity controls, not quotas or
budgets.

---

## 3. Metered dimensions (candidate)

| Dimension | Unit | Source of truth | Available today |
| --- | --- | --- | --- |
| Input tokens | token | provider usage | normalized in memory only |
| Output tokens | token | provider usage | normalized in memory only |
| Requests | request | worker/receipt | countable |
| Processing time | ms | worker clock | available |
| OCR pages | page | OCR result page count | available for Document AI; not private pipeline |
| Document processing | page / byte | document result | available |
| External tool calls | call | tool call row | available |
| Quotations | request | quotation request | available |
| Concurrency | slots | semaphore | exists for outbound; not per provider |
| Estimated cost | currency | usage × approved price | **no approved price source** |

No price is defined in this phase. A cost line is stored only when a verifiable
price source is approved; otherwise the ledger stores units and leaves cost
null.

---

## 4. Reservation and settlement contract

Durable states:

```
reserved → settled
        ↘ released
        ↘ uncertain → (reconciliation) → settled | released
```

```ts
reserve({
  tenantId, providerId, operation, logicalRequestId, attemptOrdinal,
  units: { dimension, amount }[], estimate, deadline,
  correlationId
}): Reservation

settle({
  reservationId, confirmedUnits, evidence, outcome: 'settled'|'released'|'uncertain'
}): Settlement
```

### Atomic reservation (PostgreSQL)

The counter is one row per `(tenantId, providerId, operation, period)`:

```sql
INSERT INTO budget_counters (tenant_id, provider_id, operation, period, reserved, consumed)
VALUES ($1, $2, $3, $4, $5, 0)
ON CONFLICT (tenant_id, provider_id, operation, period) DO UPDATE
SET reserved = budget_counters.reserved + EXCLUDED.reserved,
    updated_at = clock_timestamp()
WHERE budget_counters.reserved + budget_counters.consumed + EXCLUDED.reserved <= $6  -- limit
RETURNING id;
```

Zero rows means denied. This is a single-statement compare-and-set: two
concurrent reservations cannot both pass a stale read. It reuses the pattern
already used by the token bucket and semaphore tables (Phase 2.7C/2.7D), not a
new engine.

### Settlement

```sql
UPDATE budget_counters
SET reserved = reserved - $held,
    consumed = consumed + $confirmed
WHERE ... AND reserved >= $held;
```

`released` returns the unused hold to `reserved`. `uncertain` changes nothing:
the hold stays until an explicit policy or a reconciliation decision.

### Why an over-estimate

Reserve the maximum authorized consumption (input estimate + `maxTokens`), not
the expected value. Under-reserving lets a concurrent operation exceed the
budget; over-reserving is corrected at settlement.

### Timeout is not zero consumption

A provider timeout, connection reset or worker crash after send may have
consumed tokens. The reservation is therefore settled as `uncertain`, never
released automatically. Releasing requires evidence of no consumption or an
approved reconciliation decision.

### Crashing worker

If the worker dies with a reservation held, a lease/`expiresAt` marks it
stale. A recovery process may move it to `uncertain` (not `released`) with
audit. It may never silently free capacity.

---

## 5. Ledger

Append-only events, one row per meaningful transition:

| Field | Rule |
| --- | --- |
| `tenantId` | from the authenticated context |
| `providerId`, `operation` | closed catalogue |
| `logicalRequestId` | stable across retries |
| `attemptOrdinal` | increments per technical attempt |
| `eventKind` | `reserved` \| `settled` \| `released` \| `uncertain` \| `reconciled` |
| `units`, `unitType` | confirmed amounts |
| `reservedAmount` | hold at that event |
| `estimatedCost`, `currency` | null unless a price source is approved |
| `evidence` | bounded, redacted provider evidence or hash |
| `correlationId` | links to AiRun/QuotationRequest/WorkflowStepEffect |
| `status`, `createdAt` | immutable |

Idempotency: `UNIQUE (tenantId, logicalRequestId, attemptOrdinal, eventKind)`.
A technical retry with the same attempt cannot double-count; a new attempt is a
new ordinal, and its settlement supersedes the prior uncertain hold only through
an explicit `reconciled` event.

**Events vs projections:** the ledger is the evidence. `budget_counters` and
any dashboard are projections that can be rebuilt from events. A mutable
counter is never the only financial evidence.

The ledger is a technical consumption record. It is **not** an invoice, tax
document or commercial balance.

---

## 6. Quota/budget administration

- Define allowances per tenant, provider and operation (or a policy that
  derives them). Default: zero allowance for real providers until approved.
- Changing a limit is an administrative operation with its own permission,
  audit and effective period. It is not done by the AI-configuration
  permission.
- A limit change is versioned; the ledger records which limit version a
  reservation used.
- No Owner auto-grant.

---

## 7. Fairness and backpressure interaction

Budgets constrain *how much*; fairness constrains *whose turn*. They are
independent:

- A budget denial must not permanently defer a tenant; it is a bounded
  condition with backoff, like the existing rate-limit deferral.
- A fair cursor is order, not a budget. Adding a work class must not create a
  second token bucket or multiply an existing budget (see
  `AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`, E6-F04).
- Per-provider coordination (one slow provider) is a separate semaphore from
  per-tenant fairness.

---

## 8. Observability

- Reservation denials by tenant/provider/operation (no cross-tenant labels in
  tenant-facing output).
- Held vs consumed vs uncertain totals.
- Stale reservations older than the lease.
- Ledger vs projection divergence (should be zero; a non-zero value is an
  incident).
- Provider-reported usage vs reserved estimate ratio.

## 9. Open decisions

1. Which dimensions are metered first (tokens and requests are the minimum).
2. Whether limits are per tenant, per line, per provider or a hierarchy.
3. Overage policy: deny, allow with alert, or suspend.
4. Retention of ledger rows (`D-RET`).
5. Whether prices are ever stored, and from which approved source.
6. Who may change a budget (new permission, not the existing AI one).

## Phase 2.8F.2 implementation update

Open decisions from §9, as actually resolved in this phase:

1. **Dimensions:** `input_tokens`, `output_tokens`, `requests`,
   `quotation_requests`, `document_pages`. No OCR, audio or tool unit was added
   without an enabled consumer.
2. **Limits:** provider-specific policy first, then a global policy with a
   FINITE limit; one period row per `(tenant, provider, operation, unit,
   window)`. A limit change updates the same open period, never a second one.
3. **Overage:** the full reported amount is consumed, the overage is recorded,
   and new admissions are denied while available is negative. No automatic
   suspension and no billing.
4. **Retention:** still open (`D-RET`). No purge path is authorized.
5. **Prices:** none stored. There is no approved price source.
6. **Who may change a budget:** the catalogue row
   `tenant.providers.budgets.manage`; no role or Owner receives it.

Additional implemented decisions: daily/monthly UTC windows from the
PostgreSQL clock; idempotent settlement; append-only ledger; `uncertain` is
terminal in this phase with reconciliation deferred to 2.8F.4.
