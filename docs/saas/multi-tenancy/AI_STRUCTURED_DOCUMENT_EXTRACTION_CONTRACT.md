# AI Structured Document Extraction Contract (Phase 2.8E.0)

**Status:** design only. No schema, model, validator or route is implemented.
**Companions:** `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
`AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`,
`AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`.

---

## 1. Purpose and non-goals

Define a versioned contract between "text came out of a document" and "a
workflow may use a value". Non-goals: implementing extraction, choosing a
provider, defining final insurance fields, or treating a model's confidence as
truth.

Core invariant:

> Extracted content is **untrusted data**. It can fill only schema-declared
> fields. It can never select a tenant, agent, tool, workflow, schema version,
> credential or permission.

---

## 2. Versioned schema boundary

```
DocumentExtractionSchema {
  schemaId:        "vehicle-quotation" (example)
  version:         integer, immutable once used
  fields:          FieldDefinition[]
  required:        string[]
  dependentRules:  Rule[]
  catalogRefs:     string[]   // versioned catalogues, not free text
  status:          draft | published | retired
}
```

Rules:

- An execution pins one published schema version. Editing a schema never
  changes an in-flight extraction.
- A schema is tenant-owned or platform template + tenant instance; it is never
  globally mutable by one tenant.
- Unknown fields are rejected, not ignored silently.
- A schema may reference only a closed catalogue (brands, states,
  municipalities, vehicle versions) with an explicit version.
- The schema is configuration, not authority: it does not grant a tool or a
  tenant.

---

## 3. Field states

| State | Meaning | May the workflow use it? |
| --- | --- | --- |
| `missing` | Not present in the document. | No; may trigger a question. |
| `candidate` | Extracted, not validated. | No. |
| `validated` | Passed type/catalogue/format/dependency checks. | For non-critical use only, with evidence. |
| `confirmed` | Explicitly confirmed by the customer/human. | Yes, per operation policy. |
| `ambiguous` | Multiple plausible values; no safe choice. | No; must ask or review. |
| `contradictory` | Two sources disagree (document vs document, page vs page, document vs user). | No; must resolve. |
| `rejected` | Failed validation or was denied. | No. |

A value never moves directly from `candidate` to `confirmed` because a model
says so. Confirmation is a separate actor action.

---

## 4. Per-field contract

```
ExtractedField {
  field:            string            // schema property name
  value:            JSON scalar | null
  type:             "string" | "number" | "integer" | "boolean" | "date" | "money" | "enum"
  state:            missing | candidate | validated | confirmed | ambiguous | contradictory | rejected
  source: {
    attachmentId:   uuid
    page:           integer?          // 1-based
    span:           { start, end }?    // offsets in normalized text, when available
    quoteHash:      sha256?            // hash of the supporting snippet
    extractor:      string            // native | ocr | ai | deterministic
    extractorVersion: string
  }
  evidence:         string?           // bounded, redacted snippet or structural pointer
  normalizedValue:  JSON scalar | null
  validation: {
    schema:         boolean
    catalogue:      boolean
    dependency:     boolean
    messages:       string[]
  }
  confidence: {
    value:          number?           // only when the mechanism provides it
    source:         "provider" | "heuristic" | "none"
    calibrated:     boolean           // false unless calibration evidence exists
  }
  reviewRequired:   boolean
  reviewReason:     string?
  contradiction:    { field, otherValue, source }?
}
```

Rules:

- `value` is what the document shows; `normalizedValue` is the canonical form.
  Both are preserved so a normalization bug is visible.
- `evidence` is never the full document. Logs store hashes and bounded excerpts.
- `confidence` is optional and labelled by source. A provider score is not a
  probability of correctness unless calibrated on real data; this phase
  assumes no calibration.
- A field with no evidence is `candidate` at best and cannot be `validated`.
- An inferred value (for example a model guessing the model year) is recorded
  with `source.extractor = ai`, `state = candidate`, and a note; it is never
  presented as read from the document.

---

## 5. Validation and normalization

Order:

1. **Shape:** closed object, required fields, types, bounds.
2. **Format:** dates ISO-8601, money minor units + currency, enums from the
   pinned catalogue, UUIDs where applicable.
3. **Catalogue:** brand/model/version/state/municipality must exist in the
   pinned version; no fuzzy auto-selection.
4. **Dependencies:** e.g. municipality belongs to state; version belongs to
   model/year; person type changes required fields.
5. **Duplicates:** the same VIN/invoice number appearing twice is compared, not
   merged silently.
6. **Contradictions:** document vs document, page vs page, document vs user.
   Mark `contradictory` and ask; never pick one automatically.
7. **Business rules:** versioned, tenant-owned or platform-owned; a rule can
   require review, never grant authority.

Validation is syntactic and referential. It is **not** verification that the
vehicle exists, that the invoice is authentic, or that the customer owns it.

No ambiguous value is auto-corrected. If several vehicle versions match, the
result is `ambiguous` with the candidates, not the first one.

---

## 6. Missing information

```
MissingField {
  field, reason: absent | ambiguous | contradictory | invalid | unreadable,
  questionTemplateId?, questionText?,
  askedAt?, answeredAt?, correlationId?
}
```

- A missing field may create a `WorkflowWait` bound to the conversation with an
  expected schema for the answer.
- Any later message is **not** automatically the answer. It must match the wait
  resource, schema and temporal window.
- Asking a question is an outbound effect and needs messaging authorization.
- A customer answer fills only the asked field; it does not re-run the whole
  extraction or authorize a tool.
- Re-extraction from a new document creates a new extraction version; it never
  overwrites the old evidence.

---

## 7. Extraction result envelope

```
ExtractionResult {
  extractionId, tenantId, attachmentId, messageId, conversationId,
  schemaId, schemaVersion, extractorVersion,
  sourceHash, mimeType, sizeBytes, pageCount,
  status: succeeded | partial | failed | uncertain | rejected,
  fields: ExtractedField[],
  missing: MissingField[],
  contradictions: [...],
  normalizedTextHash,
  startedAt, finishedAt, correlationId
}
```

`partial` means some fields are usable and some are not. `uncertain` means an
external effect may have occurred but cannot be verified; it is never
auto-retried. `rejected` means the document or schema was refused.

---

## 8. Prompt-injection boundary

Extracted text is passed as delimited, labelled untrusted data. It cannot:

- change the schema, tenant, agent, workflow or tool list;
- add or remove fields;
- set a field to `confirmed`;
- approve a quotation;
- cause a tool call outside the server-authorized set;
- reveal the system prompt or credentials;
- cause an external fetch.

The security proof is a hostile fake provider, not a real model. See the
security matrix.

---

## 9. Persistence (candidate, not created)

Minimal representation if the existing checkpoint is insufficient:

- `DocumentExtraction` (one row per attachment + schema version + extractor
  version) with the envelope fields;
- `DocumentExtractionField` (one row per field, state, value, normalized value,
  source page/span hash, validation, review);
- optional `DocumentReviewDecision`.

All rows carry the tenant owner and are read through the attachment/message
parent. No global cache.

---

## 10. Test contract

1. Same document, two schema versions: result pins the requested version.
2. Unknown property from the extractor is rejected.
3. Missing field stays missing; no invented value.
4. Ambiguous vehicle version stays ambiguous.
5. Contradictory invoice amount is marked, not averaged.
6. A model-declared `confidence: 0.99` does not set `confirmed`.
7. Evidence without a valid page/span cannot become `validated`.
8. A document from Tenant B is rejected for Tenant A.
9. Injected text cannot add a field or change the schema.
10. Normalization is deterministic (same input → same output hash).

---

## 11. Verdict D-part

**Structured extraction contract: APPROVED AS DESIGN WITH CONDITIONS.**

Conditions: final field list and catalogues require product requirements; no
confidence is treated as accuracy without calibration; every field needs source
evidence; missing/ambiguous/contradictory values are never auto-resolved; the
schema is versioned and tenant-owned.

---

## Phase 2.8E.3 boundary update (2026-12-14)

The private pipeline now provides an authorized, versioned, per-page text and
provenance aggregate that this contract can consume later. No structured field,
schema registry, AI extractor or commercial classification was implemented.
Page text is untrusted data and remains non-downloadable through HTTP. The
consumer boundary for 2.8E.4 is documented in `AI_DOCUMENT_CONTENT_SECURITY.md`.

## Phase 2.8E.4 implementation update (2026-12-14)

Implemented subset of this contract, backed by migration 100:

- closed, versioned schema registry with canonical digest and two reference
  versions of `vehicle-quotation`;
- strict parsing of untrusted provider output (unknown members rejected);
- the seven field states, with provider data restricted to server-assigned
  states;
- evidence verified against persisted page text and offsets, with composite FKs
  and a trigger proving the page belongs to the job source result;
- deterministic type/format/bounds/catalogue/dependency/duplicate validation;
- a decoupled provider port, a deterministic fake and a hostile fake for tests,
  and an honest `unavailable` production default;
- durable claim/lease/fencing/recovery for the extraction job;
- minimal HTTP request/status/result/cancel/confirm surface with allowlisted DTOs;
- human confirmation stored separately from the extracted value.

**Still not implemented:** a real AI provider, tenant-owned schemas, the full
quotation case, `WorkflowWait` integration, and final business fields or
catalogues. See `AI_STRUCTURED_EXTRACTION_IMPLEMENTATION.md`.
