# Quotation Adapter Contract

## Port

`QuotationAdapter` is a provider-neutral boundary. It assumes no provider, API,
browser or credential.

Request:

```ts
{
  tenantId, quotationCaseId, requestId, idempotencyKey,
  schemaId, schemaVersion, inputSnapshot, requestHash, correlationId
}
```

Response:

```ts
{
  status: 'quoted' | 'rejected' | 'uncertain',
  options: [{ optionId, coverage, premiumAmount, currency, simulated: true }],
  amounts, warnings, evidence,
  adapterId, adapterVersion, simulated: true
}
```

The adapter is called by the durable quotation worker **outside** any database
transaction. It never receives a lease, attempt token or permission set.

## Fake adapter

`FakeQuotationAdapter` is deterministic and performs no network I/O. Scenarios:

| Scenario | Observed result |
| --- | --- |
| `success` | `quoted`, two synthetic coverage options |
| `invalid_data` | `rejected`, `INVALID_INPUT` |
| `commercial_rejection` | `rejected`, `COMMERCIAL_REJECTION` |
| `timeout` | throws a typed timeout; the worker records `uncertain` |
| `recoverable_failure` | throws a typed transient error; same request retries |
| `uncertain` | `uncertain`, no options, evidence says an offer may exist |

Every response carries `simulated: true`, a `SIMULATED_RESULT` warning and
synthetic amounts. It is never presented as an insurer offer.

Replay behavior is keyed by idempotency key:

- same key and same request hash -> byte-identical replay;
- same key and different request hash -> `rejected` with
  `REPLAY_INCOMPATIBLE`, never the earlier result.

## Real adapter (future)

A real implementation would add authentication, retries, provider error
mapping, rate limits and reconciliation behind the same port. It must still:

- be called outside a transaction;
- treat timeouts as uncertain, never as success;
- never claim exactly-once delivery to an external provider;
- never let a provider response change the case without a durable receipt.

No real adapter, endpoint or credential exists in Phase 2.8E.5.
