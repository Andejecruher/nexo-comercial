# OpenAI Responses Adapter Implementation (Phase 2.8F.5.4.1)

**Status:** implemented locally, default-off, no real provider call.
**Scope:** one text-only structured-extraction operation for
`StructuredExtractionJob`.

## 1. What was built

| Component | Path | Responsibility |
| --- | --- | --- |
| Closed contract | `backend/src/services/extraction/openai-responses.contract.ts` | Exact model snapshot, operation names, server instructions, limits, receipt shape |
| Pure codec | `backend/src/services/extraction/openai-responses.codec.ts` | Builds one closed request; parses/projects one untrusted envelope; maps to internal candidates |
| Authorized port | `backend/src/services/extraction/authorized-extraction-provider.port.ts` | Explicit server-built context for an authority-carrying adapter |
| Adapter | `backend/src/services/extraction/openai-structured-extraction.provider.ts` | Calls the existing external-effect gateway; records bounded receipts; never retries uncertain |
| Receipt repository | `backend/src/services/extraction/structured-extraction-attempt.repository.ts` | Durable attempt identity and provider metadata |
| Worker seam | `backend/src/services/extraction/structured-extraction.worker.ts` | Optional `authorizedProvider`; default remains `UnavailableStructuredExtractionProvider` |

The historical `StructuredExtractionProvider` port is unchanged: fake and
unavailable providers still receive no tenant, principal, credential or
network. The new port is separate rather than a widening of that boundary.

## 2. Exact request

`POST /v1/responses` through the catalogued destination. The body has exactly
these top-level members:

```json
{
  "model": "gpt-5.4-mini-2026-03-17",
  "instructions": "<server-owned instructions>",
  "input": "<untrusted document text with page markers>",
  "text": { "format": { "type": "json_schema", "name": "nexo_structured_extraction", "strict": true, "schema": { } } },
  "max_output_tokens": 4096,
  "store": false
}
```

There is no `tools`, `tool_choice`, `stream`, `previous_response_id`,
`conversation`, `temperature` or provider URL/header from the document. The
model is a dated snapshot, not an alias.

Field names were checked against the current official Responses API
documentation: `text.format` with `json_schema` + `strict`, and `usage.
input_tokens`, `output_tokens`, `total_tokens`, `input_tokens_details.
cached_tokens`, `output_tokens_details.reasoning_tokens`.

## 3. Input minimization

Transmitted: the authorized page text already persisted for this tenant and
the pinned schema projection. Not transmitted: the PDF, OCR images, storage
keys, credentials, tenant ids, attachment ids, internal identifiers,
conversation history or authority metadata. Instructions, schema and document
content are separate members; the document is explicitly labelled untrusted
data and can never define new instructions.

## 4. Output contract

The provider-facing schema is strict and closed: all properties required,
`additionalProperties: false`, nullable members instead of optional ones,
closed field-name enum, bounded evidence fields and an explicit `present`
flag plus an ambiguity marker. Null/absent provider values are converted to
`undefined` internally; arrays omit absent fields entirely so the validator
initializes them as `missing`.

The deterministic validator remains authoritative for types, catalogues,
bounds, quote verification, page/offset evidence and dependencies. A valid
JSON answer is a candidate, never truth. The model answer cannot set tenant,
actor, principal, permission, tool or commercial state: those keys are
rejected by the codec and stripped by the gateway output guard.

## 5. Admission and budget

Before any reservation the adapter serializes the exact request and computes a
conservative upper bound: UTF-8 bytes of the request plus 512 protocol
overhead tokens. If it exceeds 16,384 the attempt is rejected. This is an
upper bound, not a tokenizer measurement; no tokenizer was installed.

The gateway's `budgetPlanner` reserves `input_tokens`, `output_tokens` and
`requests` atomically for the complete request. A missing, disabled or
insufficient policy denies before transport. Synthetic development fixtures
(16,384 input / 4,096 output / 50 requests daily / 819,200 input daily /
204,800 output daily) are documented in the acceptance record and are not
productive defaults or tenant seed data.

## 6. Credentials

The operation is `llm.openai.structured_extract`: tenant scope only,
`openai`/`llm`/`api_key`, private-resolution gate, read permission. Resolution
goes through `CredentialResolver`; there is no `OPENAI_API_KEY` fallback and
the historical consumer cannot substitute for the adapter.

## 7. Production posture

The production catalogue entry is `blocked` with no destination or output
schema. The adapter is constructed only when a caller explicitly injects it
(for example in tests). `worker.ts` still builds the unavailable provider.
Enabling it requires a separate activation checkpoint, a real budget policy,
credential provisioning, privacy approval and commercial authorization.
