# AI Structured Extraction Implementation (Phase 2.8E.4)

**Status:** implemented and tested with synthetic data and fake providers.
**Not implemented:** real AI provider, real PDF parser, productive OCR,
quotation workflow, multicotizador.

---

## 1. Boundary

Input: one **persisted, succeeded** `DocumentProcessingResult` with its
`DocumentProcessingPage` rows, owned by the caller tenant.

Output: one **versioned structured result** made of schema-declared fields,
each with a server-owned state and verified evidence pointers into the same
pages.

Invariant:

> Provider output is untrusted data. It can fill only schema-declared fields.
> It can never select a tenant, principal, schema, tool, workflow, permission or
> state.

## 2. Persistence (migration 100)

Additive migration `00000000000100_structured_document_extraction`:

| Table | Purpose |
| --- | --- |
| `structured_extraction_jobs` | durable identity, pinned schema, claim/lease/fencing |
| `structured_extraction_results` | immutable aggregate pinned to the job |
| `structured_extraction_fields` | one row per schema field, state and decision |
| `structured_extraction_field_evidence` | verified page/offset citations |

Enums: `structured_extraction_result_status`, `structured_field_state`. The job
reuses the existing `document_processing_status` catalogue.

Physical ownership is composite (`tenant_id` in every FK). Additional database
guarantees, not only application checks:

- a job can only be inserted for a **succeeded** document result of the same
  tenant, attachment and source hash;
- a result must pin exactly the job's source, schema id/version/digest and
  extractor identity;
- evidence must cite a page of the job's own source result, and its page hash
  must match the persisted page;
- jobs have a terminal-state guard and a fresh-token claim rule;
- field content is immutable; only a human confirmation may set the decision
  columns;
- evidence is insert-only.

No grant, tenant, capability or provider is created by the migration.

## 3. Services

All under `backend/src/services/extraction/`:

| File | Responsibility |
| --- | --- |
| `extraction-schema.contract.ts` | closed schema types, canonical JSON, digest, validation |
| `extraction-schema.registry.ts` | versioned synthetic catalogs and schemas |
| `extraction-field.contract` | field states, provenance, evidence shape |
| `extraction-provider.port.ts` | narrow provider port |
| `extraction-provider.fake.ts` | deterministic fake and hostile fake (tests) |
| `extraction-provider.adapters.ts` | honest `unavailable` production default |
| `extraction-output.validator.ts` | strict parsing, evidence verification, deterministic validation |
| `structured-extraction.contract.ts` | limits, profile, pipeline version, errors |
| `structured-extraction.repository.ts` | admission rows, claim, settle, cancel, confirm |
| `structured-extraction.service.ts` | authorized manual admission and reads |
| `structured-extraction.worker.ts` | durable execution and settlement |
| `structured-extraction.dto.ts` | allowlisted HTTP projections |

## 4. Execution flow

1. API admission revalidates JWT/session → `TenantContext` → both permissions
   (`tenant.messaging.read`, `tenant.ai.execution`) → `messaging_media`
   capability → extraction gate → declared consumer.
2. The source result is read **scoped by tenant**; a foreign or missing result
   is an opaque 404. A non-succeeded source is 409.
3. The requested schema version must be published. Its digest, the provider
   identity and the pipeline configuration are pinned into the job.
4. The worker claims with `SKIP LOCKED` and a per-tenant advisory lock, then
   revalidates tenant, membership, permissions, capability, gate, source
   ownership/hash and schema pin. It never re-reads authority from the job body.
5. It reads only the job's source pages, verifies each page hash, and calls the
   provider **without an open transaction** and with no tenant/principal/tool
   context.
6. Output is strictly parsed, evidence is located in the persisted text,
   declarative rules run, and the result is settled with the attempt token.
7. A stale token writes nothing.

## 5. Gates

All default-off:

- `TENANT_STRUCTURED_EXTRACTION_ENABLED`
- `STRUCTURED_EXTRACTION_WORKER_ENABLED`

They are separate from the document parser gates because semantic extraction is
a distinct AI consumer. No new permission or capability was introduced: the
existing AI execution permission, document media capability and tenant context
are reused. A gate is availability, never authorization.

## 6. HTTP surface

Under `/api/v1/tenant/documents`:

| Method | Path |
| --- | --- |
| POST | `/results/{resultId}/extractions` |
| GET | `/extractions/{extractionId}` |
| GET | `/extractions/{extractionId}/result` |
| POST | `/extractions/{extractionId}/cancel` |
| POST | `/extractions/{extractionId}/fields/{fieldName}/confirm` |

Every DTO is an allowlist. No route returns page text, prompts, storage keys,
attempt tokens, leases, idempotency keys or configuration hashes. The job
metadata endpoint carries no field values; the result endpoint is a
personal-data access surface that returns schema-declared scalar values (some
marked `sensitive`) and evidence pointers, never page text.

A refused provider output settles the job as `blocked` with an error code and
creates no result row, so no partial aggregate can be mistaken for a valid
extraction.

## 7. What is real and what is fake

| Claim | Reality |
| --- | --- |
| Durable orchestration | Real PostgreSQL, tested |
| Schema pinning and validation | Real, deterministic |
| Evidence verification | Real against persisted pages |
| Prompt-injection boundary | Real at the application boundary, tested with a hostile fake |
| AI provider | **Fake only in tests; unavailable in production** |
| Extraction quality on real documents | **Not measured** |
| PDF parser / OCR | **Not authorized** |
| Quotation authority | **None: confirmation never grants it** |
