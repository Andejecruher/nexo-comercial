# Structured Extraction Provider Contract — F.5.4.0

**Status: APPROVED AS DESIGN only in the technical review sense.** Proposed
contract; owner decisions remain pending. No TypeScript, Prisma schema,
migration, provider, gate or consumer is changed here.

Target: authorized `StructuredExtractionJob` → one catalogued semantic call →
deterministic validation → field evidence → authorized `QuotationCase` linking.
The model extracts candidates; it never executes commercial actions.

## 1. Existing contracts, not invented replacements

| Contract | Current implementation |
| --- | --- |
| Provider | `backend/src/services/extraction/extraction-provider.port.ts`: `StructuredExtractionProvider.extract(ExtractionProviderInput)` |
| Input | `schema: PinnedExtractionSchema`, `pages[{pageNumber,text,textSha256}]`, bounded `limits`, opaque `correlationId` |
| Candidate output | `RawProviderOutput{providerId,providerVersion,classification,fields,warnings?}` |
| Field | `RawProviderField{field,value,pageNumber?,quote?,startOffset?,endOffset?,providerConfidence?}`; value is parsed as a JSON scalar, not arbitrary nested JSON |
| Schema | `vehicle-quotation` v1 and v2 are published, immutable by registration, digest-pinned; **reference/synthetic business catalogues** |
| Parsing/evidence | `parseProviderOutput`, `verifyPersistedPages`, `resolveFieldEvidence`, `validateExtractionFields`, `computeExtractionResultHash` in `extraction-output.validator.ts` |
| Runtime | `StructuredExtractionWorker`: existing job claim, heartbeat, attempt fence, source binding and confirmation path |

Current source limits: 30 pages, 256 KiB text, 128 raw fields, 200 evidence
characters, 2,000 value characters, 30 s provider wrapper, 60 s lease, 10 min
job deadline, tenant concurrency 1, active-job cap 10, max attempts 3. These
limits do **not** constitute a remote-provider retry/accounting contract.
The existing port has neither usage metadata nor dispatch certainty nor an
AbortSignal; the timeout wrapper currently classifies an exception as retryable.
A real adapter must not be plugged into that path unchanged.

## 2. Proposed minimal semantic request

This is a **candidate wire-data contract**, not an existing DTO or HTTP route:

```json
{
  "schemaVersion": 2,
  "schemaDigest": "<sha256 of the pinned domain schema>",
  "extractionProfile": "vehicle-quotation-text-v1",
  "pages": [
    {
      "pageNumber": 1,
      "textSha256": "<sha256 of the authorized transmitted text>",
      "text": "Brand: Toyota. Model: Corolla. Year: 2026."
    }
  ],
  "limits": {
    "maxOutputFields": 128,
    "maxEvidenceChars": 200,
    "maxValueChars": 2000,
    "maxCompletionTokens": 8192,
    "timeoutMs": 30000
  },
  "correlationId": "<random per-operation opaque value>"
}
```

Only approved schema projection/version/digest, authorized text, page identity
and evidence basis, extraction profile, limits and opaque correlation leave
the semantic boundary. A digest is an integrity binding, not a command. Page
number + request-scoped page hash identifies a page without exposing its
database id. A server-only map binds it back to persisted page/result/tenant.
The profile maps to one server-pinned schema; it is never tenant-defined prose.

The provider-specific envelope is **constructed only by trusted server code**:
fixed model, fixed system instructions, one user data message, schema response
format, one choice, text output, no tools, no streaming, `store:false`,
`reasoning_effort:none`, bounded completion. Model, URL, headers, principal,
credential and budget remain outside model-controlled data. The output schema
is compiled from the pinned, allowlisted projection, not from document text.

Never transmit PDF bytes, raster images, storage keys, signed URLs, internal
resource ids, owner/principal/permission metadata, attempt tokens, credentials,
conversation history, tools, another tenant's text or unnecessary case data.
Changing this text-only profile requires a separate data-class approval.

### Minimization by schema

| Profile fields | Allowed evidence | Suppress unless explicitly required |
| --- | --- | --- |
| Brand/model/year/version/VIN | Authorized vehicle-description blocks; VIN only if requested by the pinned projection | Names, contact details, policy/account numbers, driver identifiers |
| Invoice value | Amount + currency/context label sufficient to disambiguate minor units | Payment account/card details, unrelated line items, payer identity |
| Postal code/state/municipality | Only geographic elements needed by schema | Street, house number, full address |
| Person type, date of birth | Person type; birth date only under separately approved sensitive-field projection | Full identity, CURP/RFC/license number, email unless explicitly in approved projection |
| Particular use/adaptations/special equipment/armored | Exact declaration and necessary context | Inference from unrelated vehicle text; a “no” inferred from absence |

F.5.4's first remote profile should withhold `dateOfBirth` and `customerEmail`
and leave them for human entry. The full v2 schema stays pinned locally; a
separately digested allowed-field projection restricts model output. This does
not publish or mutate v2. Product must approve the projection; missing dependent
fields still block readiness.

Do not silently truncate to meet a token limit, or select only convenient text
from a contradictory document. A partial document/failed OCR page is blocked
for this first remote profile until a separate completeness policy exists.
Redaction must preserve offsets (length-preserving masking) or use a verified
server-only source-span map. Reject evidence intersecting a redaction or
spanning disconnected chunks. Store both source and transmitted hashes locally;
never verify a model quote against a different normalization.

## 3. Closed output and deterministic interpretation

Reuse the existing `RawProviderOutput` and `RawProviderField` shapes at the
domain boundary. The remote schema returns **only** `classification`, `fields`
and bounded warnings. The adapter adds its own pinned `providerId` and
`providerVersion` after checking the remote envelope/model identity. They are
not authority delegated to the model.

| Meaning | Candidate representation | Server outcome |
| --- | --- | --- |
| Field candidate | Declared `field` + scalar `value` | Type comes from pinned field definition, never a model-supplied `type` |
| Evidence | `pageNumber`, exact `quote`; offsets optional as a complete pair | Locate in persisted text, verify hashes, quote and half-open offsets; persist page id, hashes, normalization version |
| Missing | Omit the field; `fields:[]` is valid abstention | `missing`, with required/dependency review rules |
| Multiple incompatible values | Repeated declared field with distinct values | `contradictory`, review required; do not silently choose a winner |
| Ambiguous quote occurrence | Quote with multiple matches and no valid offsets | Existing validator makes field **rejected** with `extraction_evidence_ambiguous`, not `ambiguous` |
| Ambiguous semantic interpretation | Abstain; retain bounded warning for human review, not authority | No invented ambiguity-state member. Existing state `ambiguous` is not produced by this remote protocol automatically |
| No verified evidence | Candidate without quote | At best `candidate`, review required, never validated |
| Unknown field/authority/nested value | Forbidden property or non-scalar | Entire parse rejected; no fallback parser |
| Bad type/date/catalogue/range | Scalar failing deterministic rules | `rejected` or dependency `contradictory`, review required |
| Sensitive or customer-confirmed field | Ordinary evidenced scalar | Server retains review/customer-confirmation requirement |

Offsets use the current JavaScript string `slice` convention (UTF-16 code
units), not UTF-8 byte indexes. Prefer exact quotes and server relocation;
test accents, emoji, repeated quotes and normalization explicitly.

Generate a closed JSON Schema with `additionalProperties:false` on every
object; field names restricted to the approved projection, scalar value
alternatives only, bounded arrays/strings enforced locally even if a vendor
does not support a bound. Keep evidence fields optional by omitting them from
the selected branch, not by silently converting `null` into absent values.
The OpenAI strict subset requires all properties in each object to be required:
use closed `anyOf` branches for “with evidence” / “without evidence”, with no
optional confidence/offset properties unless the branch requires them.
Prove the compiled schema against the exact endpoint; unsupported schema means
deny, not downgrade to JSON mode. A root object contains classification,
fields and warnings; `fields` may repeat for contradictions.

Domain validation remains mandatory after remote schema enforcement. A valid
JSON response can still misread a number, cite irrelevant text or hallucinate a
value adjacent to a real quote. A substring match does **not** prove entailment,
authenticity, ownership, insurance suitability or a real quotation.

## 4. Usage is not semantic output

Add a future internal execution receipt around the existing provider result,
without expanding model-owned fields. It must carry separately:

- dispatch certainty: not invoked / possibly invoked / response received;
- consumption certainty: provider reported / unknown (estimate is separate);
- semantic result: valid / invalid / refused / truncated;
- bounded provider response id/model, HTTP status, raw-response digest and
  sanitized usage counters;
- logical effect/attempt, request hash, schema/projection digest, adapter and
  provider-policy versions, credential version, reservation ids and deadline
  (server-only).

These values come from validated transport/envelope or local authority, never
from candidate JSON. No raw prompt/response body belongs in the usage ledger.
Missing usage does not mean zero. Reject invalid totals, negative/fractional/
unsafe counters and model mismatch; preserve known consumption independently
of candidate validation.

## 5. Prompt-injection containment

| Layer | Separation / enforcement |
| --- | --- |
| System instructions | Static versioned server template; extraction only, no tools/authority |
| Schema | Server-compiled, immutable digest; no document-supplied schema text or constraints |
| Document | JSON-escaped data in a separate user message; delimiters are aids, not security controls |
| Provider response | Untrusted envelope then closed candidate parser, evidence and semantic validation |
| Authority | Rebuilt from owned rows and live principal; never recovered from any provider text |
| Effects | Only the catalogued extraction call; no runner, DB tool, message, workflow or commercial action reachable from output |

Reuse E.4's hostile-provider tests and F.4's approval/reconciliation tests.
Future adapter tests must include attempts to change tenant, ask for a secret,
invoke a tool, choose an endpoint, invent evidence, add a field, contradict a
value or redefine the schema. Require unchanged foreign-tenant state and zero
tool/workflow/message/outbox mutations. Real-model obedience is a future
evaluation, not the isolation boundary.

## 6. QuotationCase boundary

Only the existing authorized quotation service may link a persisted extraction
result to its owned case. Reuse readiness, field consolidation and human
confirmation. A provider cannot set tenant, principal, grants, workflow state,
resources, credentials, tool names, final quote, price acceptance or commercial
approval. No real quote request or outbound message is included in F.5.4.

## Phase 2.8F.5.4.1 update (2026-12-15)
The OpenAI Responses envelope uses `text.format` with `json_schema` +
`strict`, `max_output_tokens`, `store:false` and no tools or history. Verified
metadata: `usage.input_tokens`, `output_tokens`, `total_tokens`,
`input_tokens_details.cached_tokens`, `output_tokens_details.reasoning_tokens`.
Provider `null`/absent members are converted to `undefined` and absent fields
are omitted; the deterministic validator remains authoritative. Refusal,
incomplete and failed statuses are consumed but never treated as usable data.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
Implemented refinements: the remote profile sends only a digest-pinned allowed
projection (sensitive fields withheld) and rejects them if returned; the
provider envelope's reported model must match the pinned model; the provider
`ambiguity` marker is carried as candidate data and mapped to `ambiguous` or
`contradictory` review states, never to a chosen value; a verified quote that
does not support the value yields `candidate` (`evidence_value_mismatch`), and a
boolean or locale-ambiguous date yields `candidate`
(`evidence_value_unverified`). Substring support is still not entailment.
See [semantic validation](AI_STRUCTURED_EXTRACTION_SEMANTIC_VALIDATION.md).

## Phase 2.8F.5.4.2.1 update (2026-12-16)
Downstream of the provider contract, persisted extraction results are now
mapped onto the quotation schema by the closed versioned registry in
[AI_EXTRACTION_QUOTATION_SCHEMA_MAPPING.md](AI_EXTRACTION_QUOTATION_SCHEMA_MAPPING.md):
mapping never upgrades a field state, interpreted values (person-type enum,
explicit boolean declarations) cap at `candidate`, and the contract identity
is persisted in the case's `document.linked` event. Minimization boundary
(re-verified with sentinels): the allowed-field projection limits what the
provider may return, but the full authorized page text is still sent verbatim;
see [minimization verification](AI_DOCUMENT_PROVIDER_INPUT_MINIMIZATION_VERIFICATION.md).
The operation remains BLOCKED.
