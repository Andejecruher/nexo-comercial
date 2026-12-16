# AI Durable Quotation Case Architecture (Phase 2.8E.5)

## Purpose

Phase 2.8E.5 introduces the durable commercial aggregate for a vehicle
quotation case. It reuses private documents, structured extraction, human
confirmation, the existing workflow engine and `WorkflowWait`. It does not add
a second workflow engine, a real multicotizador or commercial autonomy.

## Separation of responsibilities

| Concern | Owner | Never does |
| --- | --- | --- |
| Commercial state, missing information, readiness, quotation identity | `quotation_cases` and its aggregate | advance workflow steps or call providers |
| Technical execution, steps, attempts, waits, effects | `WorkflowExecution` / `WorkflowWait` | own commercial status or field values |
| Document text and extraction evidence | `Attachment`, `DocumentProcessingResult`, `StructuredExtractionResult` | become a quotation or grant commercial authority |
| Simulated provider interaction | `QuotationAdapter` port | decide readiness or mutate the case without a receipt |

A case references a workflow execution through `quotation_case_workflows`.
Neither aggregate absorbs the other.

## Aggregate

The minimum durable structure is:

- `QuotationCase` - tenant, optional citizen/conversation, initial actor,
  principal kind, correlation id, quotation type, pinned schema id/version/
  digest, status, request hash, missing information, readiness snapshot and an
  optimistic `version`.
- `QuotationCaseDocument` - verified references to an owned attachment and,
  optionally, its processing and structured-extraction results.
- `QuotationCaseField` - deterministic consolidated projection per field, with
  source kind, source extraction pointers, provenance, review flags and its own
  version.
- `QuotationRequest` - one logical quotation request with pinned input snapshot,
  input hash, request hash, idempotency key, adapter identity, claim/lease/
  fencing columns and a one-way terminal status.
- `QuotationResult` - immutable simulated outcome bound to exactly one request.
- `QuotationCaseWorkflow` - durable case/execution link.
- `QuotationCaseEvent` - append-only commercial evidence of transitions and
  decisions.

No document bytes, page text, storage keys or credentials are copied into the
case.

## State machine

```
draft -> collecting_information -> review_required -> ready_for_quotation
                                         ^                 |
                                         |                 v
                                      quoting -> quoted -> completed
                                         |
                                         +-> review_required / blocked / cancelled
```

`uncertain` is a **request** outcome, not a global case status: an uncertain
request moves the case to `review_required` and preserves its identity and
evidence. `completed` and `cancelled` are terminal and never reopen. `blocked`
recovers only through an explicit transition, never automatically.

The application table and a PostgreSQL trigger enforce the same closed edges.
Every case update must increment `version` by exactly one.

## Invariants

1. A case, document, field, request and result always belong to one tenant.
2. A document reference is verified against the same tenant, attachment and
   document chain; a foreign UUID is never an authorization proof.
3. Readiness is a deterministic function of persisted facts, a pinned schema,
   an explicit evaluation date and server-derived authority.
4. A quotation request pins its input snapshot; retries reuse it.
5. A confirmed request/result never changes and an uncertain request is never
   resent automatically.
6. Human conversational control interrupts automated effects; it does not
   grant or transfer authority.
7. Every gate stays default-off and no tenant, grant or capability is enabled by
   the migration.

## Out of scope

Real multicotizador, insurer APIs, browser automation, real credentials,
productive OCR/PDF parser/AI provider, extended workflow deadlines, autonomous
continuation scheduling, universal administrative reconciliation, definitive
legal retention and billing.
