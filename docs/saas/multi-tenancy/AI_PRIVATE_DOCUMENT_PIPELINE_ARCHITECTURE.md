# AI Private Document Pipeline Architecture (Phase 2.8E.0)

**Status:** architecture and design only. Nothing is implemented. No real
customer document or credential was used. No OCR/AI provider was called. The
existing internal multimodal test surface is not a tenant product.

**Companions:** `AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md`,
`AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
`AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`.

---

## 1. What exists today (effective)

| Layer | State | Evidence |
| --- | --- | --- |
| Inbound document message + attachment metadata | EX | `MessageRepository.createInTransaction` creates `Attachment` from `meta.media` with tenant, line, MIME, pending state |
| Private storage of message media | EX | `MessageMediaService` → `GcsMediaStorage` under `tenants/<tenant>/messages/<conversation>/...` |
| MIME/type/size/hash validation at archive | EX | `MediaValidationStream`, `media-policy.ts` |
| Ownership rebuilt from rows at archive | EX | line + message + conversation tenant checks |
| Media worker | EX | `MessageMediaService.reconcile`, bounded attempts/lease |
| Attachment read authorization for messaging | EX | tenant messaging routes + `messaging_media` capability |
| OCR | PA | `DocumentAiOcrProvider` on the internal test pipeline only |
| Native PDF/Office text | STUB | `NativeDocumentTextStub` returns `null` |
| Chunking | EX (test surface) | `document-test.pipeline.ts` |
| Document classification | NE | no classifier |
| Structured extraction / evidence | NE | no contract |
| Document in AI turn | NE | `multimodal.service.ts` handles audio/image only |
| Document in workflow | NE | no step type, no producer |
| Retention | BL | `D-RET` |

Conclusion: storage and metadata exist; a document **intelligence** pipeline does
not. Storage is not extraction.

---

## 2. Ownership chain for a document

```
CommunicationLine (tenant)
  └─ InboxEvent (tenant, line)
      └─ Conversation (tenant, line)
          └─ Message (tenant, inbound, wamid)
              └─ Attachment (tenant, line, providerMediaId, storageKey)
                  └─ private GCS object tenants/<tenant>/messages/<conversation>/...
                      └─ Extraction (future; tenant + attachment + version)
                          └─ Field evidence (future)
                              └─ Workflow result (future)
```

Every hop must re-prove the owner. A storage prefix is never authorization; the
attachment row must also belong to the tenant, and the message/conversation must
belong to the same tenant and line.

An AI execution today binds `sourceMessageId → conversation → citizen/line`. It
does **not** bind an attachment. A future document step must add an explicit
attachment binding derived from that message, not from a model-provided id.

---

## 3. Proposed conceptual pipeline

```mermaid
flowchart LR
  A[Document received] --> B[Ownership verified]
  B --> C[Authorized download]
  C --> D[Content validation]
  D --> E[Classification]
  E --> F[Native extraction]
  F --> G{Text sufficient?}
  G -->|no| H[OCR]
  G -->|yes| I[Normalization]
  H --> I
  I --> J[Structured extraction]
  J --> K[Schema validation]
  K --> L[Per-field evidence]
  L --> M[Missing/ambiguous detection]
  M --> N{Review needed?}
  N -->|yes| O[Human review]
  N -->|no| P[Workflow result]
  O --> P
```

| # | Stage | Input | Output | Authority / control |
| --- | --- | --- | --- | --- |
| 1 | Received | wamid + media descriptor | Message + Attachment | Provider signature, line owner |
| 2 | Ownership verified | attachment id | verified tenant/message/conversation/line | SQL joins; opaque denial |
| 3 | Authorized download | storage key | bytes stream | tenant + attachment owner + capability + permission; `processing_state = stored` |
| 4 | Content validation | bytes | MIME, size, hash, page count | magic bytes vs declared; hard caps; bounded stream |
| 5 | Classification | validated bytes/text | candidate class | closed classes; unknown is contained |
| 6 | Native extraction | bytes | text + page spans | sandboxed, no active content |
| 7 | OCR (when needed) | page images/PDF | text + page spans | provider adapter; bounded; no credentials to model |
| 8 | Structured extraction | normalized text | candidate fields | versioned schema; model output untrusted |
| 9 | Schema validation | candidates | valid/invalid | strict server-side validator |
| 10 | Field evidence | candidate | value + source + page + span + state | evidence required for each field |
| 11 | Missing detection | validated fields | missing/ambiguous/contradictory | never invent |
| 12 | Human review | review packet | confirmed/rejected | explicit permission, separation of duties |
| 13 | Workflow result | confirmed data | bounded output | workflow checkpoint, receipt |

The pipeline is a sequence of **bounded, independently retryable pure stages**,
with one durable orchestration record. It must not become a second workflow
engine: orchestration belongs to the existing workflow runtime.

---

## 4. Reuse decision

| Need | Existing component | Reuse? | Reason |
| --- | --- | --- | --- |
| Attachment metadata | `Attachment` | Yes | Already tenant/line/message bound |
| Private object storage | GCS + `GcsMediaStorage` | Yes | Tenant namespace, signed access, hash/size |
| Download from Meta | `WhatsAppProvider.downloadMediaStream` | Yes | Line-scoped, bounded, destination allowlist |
| Media validation | `MediaValidationStream` / `validateMedia` | Yes | Magic bytes, size, hash |
| Media worker | `MessageMediaService` | Yes for bytes; not for extraction | It archives, it does not understand |
| OCR adapter | `DocumentAiOcrProvider` | Reuse the port; not the test route | Internal test surface has global credentials and no tenant owner |
| Native text | `NativeDocumentTextStub` | No | It is a stub returning `null` |
| Chunking/normalization | test pipeline helpers | Possibly, after review | Test-only, no tenant ownership |
| Orchestration | `WorkflowExecution` + steps | Yes | Durable, fenced, checkpointed |
| AI model call | `AiRun` / `AiExecutionAuthorization` | Yes if the extraction is a model call | Per-call authority; one AI step per workflow today |
| Evidence | `AiToolCall`, workflow checkpoints | Partially | Needs a document/field evidence shape |
| Quarantine | workflow `uncertain` + effect receipts | Yes conceptually | Never auto-resend an uncertain extraction |

A second document infrastructure (new queue, new store, new worker framework)
is **not** justified by the evidence.

---

## 5. File security controls

### 5.1 Implemented today (for archived message media)

| Control | Implementation |
| --- | --- |
| Declared vs real MIME | `detectFileType` on sampled bytes; declared must equal detected (or `application/octet-stream`) |
| Closed MIME allowlist | image/jpeg, png, webp; audio aac/mp4/mpeg/amr/ogg; video mp4/3gpp; documents pdf, txt, doc/docx, xls/xlsx, ppt/pptx |
| Size cap | 25 MB documents, 5 MB images, 16 MB audio/video, 500 KB stickers |
| Streaming bound | `MediaValidationStream` counts every byte and aborts above the cap |
| Hash verification | SHA-256 against provider-declared hash when present |
| Text safety | UTF-8 fatal decode, NUL rejection for `text/plain` |
| OGG audio | Must contain `OpusHead` |
| Filename | `safeFilename` removes separators/control chars; storage name is server-generated |
| Path | `assertObjectPath`, tenant namespace, no `..`; key must contain the attachment id |
| Provider destination | HTTPS, no credentials/port, host allowlist (`lookaside.fbsbx.com`, `lookaside.whatsapp.net`) |
| SSRF (provider download) | Destination allowlist on the resolved URL |
| Ownership | line/message/conversation/attachment tenant consistency before storage |
| Temporary files | Private cache `0700` dir, `0600` files, hashed names, TTL/size sweep |

### 5.2 Missing for a document pipeline

| Control | Requirement |
| --- | --- |
| Active content | Reject PDF JavaScript, launch actions, embedded files, XFA, macros in OOXML; never execute |
| Encrypted documents | Detect and reject or require an explicit password flow; never attempt silently |
| Page count / text size | Hard caps before and during parse |
| Decompression bombs | Bound total decompressed bytes and ratio (zip/PDF streams) |
| Parser isolation | Separate process/container, no network, read-only FS, CPU/memory/time limits |
| Timeouts | Per stage and total pipeline, abort signal |
| External links | Never follow URLs embedded in a document without explicit authorization |
| Malicious archives | No recursive extraction without depth/entry/size limits |
| Content sniffing beyond 64 KB | Current sample is 64 KiB; a document must be parsed by a bounded parser, not by extension |
| Secure deletion | Objects and temp files follow an approved retention/deletion policy |
| Cross-tenant cache | Cache key must include tenant + attachment + extractor version |
| Prompt injection | Delimit and label all extracted text; never let it select tools, tenant or schema |
| Evidence redaction | No full document text in logs; log hashes and counts |

No content from a document is executed by this design.

---

## 6. Classification (candidate classes)

Reference case: vehicle insurance quotation. Candidate classes, to be confirmed
with product:

- `policy` (insurance policy)
- `vehicle_invoice` (factura de vehículo)
- `receipt` (recibo)
- `identification` (identificación)
- `circulation_document` (documento de circulación)
- `unknown`

Rules:

- The class is a **routing hint**, not an authorization and not a truth claim.
- `unknown` is contained: no structured extraction, no tool call, no workflow
  advance; it may request a clearer document or hand over.
- A class never changes tenant, agent, schema or tool.
- Do not collect personal data that the quotation does not need.
- A document that is classified but lacks fields yields missing fields, not
  invented ones.

---

## 7. Evidence model (proposed)

Every extraction stage persists:

- `attachmentId`, tenant, message, conversation, line;
- content SHA-256, MIME, size, page count;
- extractor id + version, provider (fake or real), model/prompt digest when AI;
- started/finished timestamps, correlation id;
- normalized text hash (not necessarily full text);
- structured result + schema version + result hash;
- per-field evidence references;
- status (`succeeded`, `failed`, `uncertain`, `rejected`) and error class.

Retention of bytes, text and evidence is `D-RET` pending approval.

---

## 8. Candidate persistence (not created)

Reuse first. If the existing `Attachment` + `AiRun` + workflow checkpoint cannot
represent extraction evidence, the minimal candidate is:

| Model | Purpose | Why it cannot be only a checkpoint |
| --- | --- | --- |
| `DocumentExtraction` | one extraction of one attachment by one extractor version | Needs queryability, retention and replay evidence independent of a workflow run |
| `DocumentExtractionField` | per-field value, source page/span, state, confidence provenance | Field-level review and contradiction detection |

Optional: `DocumentReview` for human decisions. No model is created in this
phase; the decision is deferred to 2.8E.3/2.8E.4.

---

## 9. Services needed (future, not deployed)

| Service | Responsibility | Reuse |
| --- | --- | --- |
| Document intake | Validate ownership and enqueue extraction | Inbound ingestion hook |
| Document extraction worker | Claim one attachment, run bounded stages | Existing worker/lease pattern |
| OCR adapter | Text from pages | Existing provider port |
| Native text adapter | PDF/DOCX text | New bounded library, approved |
| Structured extractor | Schema-constrained candidates | AI execution or deterministic parser |
| Validator | Types, catalogues, dependencies | Server-side only |
| Review surface | Human confirm/reject | Tenant HTTP + permission |
| Result projector | Bounded workflow output | Workflow checkpoint |

Separate identities from the workflow and AI workers are recommended; at minimum
the extraction worker must not hold commercial mutation authority.

---

## 10. Capabilities and permissions (candidates, not created)

- `messaging_media` (existing) for reading the attachment.
- `ai_execution` (existing) if a model is used.
- `workflows_execution` (existing) for the orchestration.
- New candidate capability `document_intelligence` **only if** a separate module
  switch is required; otherwise reuse existing capabilities.
- New candidate permissions: `tenant.ai.documents.read`,
  `tenant.ai.documents.extract`, `tenant.ai.documents.review` (names are
  proposals). No grant, no Owner default.

The least-control recommendation: reuse `ai_execution` + `messaging_media` +
`workflows_execution`, and add only a review permission if a human review
surface is approved.

---

## 11. Test fixtures (synthetic only)

| Fixture | Purpose |
| --- | --- |
| Synthetic policy PDF, Tenant A | Happy path with known fields |
| Same shape, Tenant B, different values | Cross-tenant isolation |
| Malformed/truncated PDF | Parser rejection, no crash |
| Oversized PDF | Size cap before parse |
| PDF with JavaScript / launch action / embedded file | Active content rejection |
| Encrypted PDF | Explicit rejection |
| Zip/PDF decompression bomb | Ratio/size bound |
| PDF with `../` filename and hidden metadata | Path and metadata safety |
| Document containing injected instructions | Prompt injection is data |
| Scanned image-only PDF | OCR path |
| Text PDF | Native path |
| Empty / zero-page document | Explicit failure |
| Fake OCR provider | Deterministic, no network |
| Fake AI provider | Deterministic candidate fields, including invented values |
| Two workers | Claim/lease/fencing and no duplicate extraction |

All fixtures are generated, contain no real personal data, and are stored under
the approved temporary directory.

---

## 12. Verdict D-part

**Document pipeline architecture: APPROVED AS DESIGN WITH CONDITIONS.**

Conditions: no tenant document processing until ownership, sandboxing, active
content rejection, bounded parsing, evidence and retention are implemented and
tested; the internal multimodal test surface is not promoted as a product
pipeline; a second document infrastructure is not introduced without evidence
that the existing storage/worker/checkpoint components cannot serve.

---

## 13. Phase 2.8E.3 status (2026-12-14)

Implemented: durable job/result/page models (migration 99), authorized manual
admission, ownership rebuild, bounded content and PDF inspection, native/OCR
adapter ports, per-page normalization, exclusive claim with lease/fencing,
recovery, deadline, cancellation, tenant concurrency, backpressure, tenant HTTP
surface and the `document` work class. Native PDF extraction and productive OCR
remain blocked by dependency authorization; the OCR adapter used in tests is a
fake. No tenant, capability, permission or grant was enabled. See
`AI_PRIVATE_DOCUMENT_PROCESSING_IMPLEMENTATION.md` and
`AI_PHASE_2.8E.3_ACCEPTANCE.md`.

## Downstream consumer (Phase 2.8E.4)

```
Attachment (private bytes)
  -> DocumentProcessingJob
  -> DocumentProcessingResult + DocumentProcessingPage[]
  -> StructuredExtractionJob (pinned schema id/version/digest, source hash)
  -> StructuredExtractionResult
  -> StructuredExtractionField[] + StructuredExtractionFieldEvidence[]
```

The extraction stage reads only pages already persisted for the same tenant
result. It never re-reads the binary, the storage key or another document. The
provider port sees only page text and the pinned schema. Evidence rows point to
the exact page and offsets, enforced by composite foreign keys and a trigger.
No stage of this chain creates an `AiRun`, a workflow, a message or an outbound
event.
