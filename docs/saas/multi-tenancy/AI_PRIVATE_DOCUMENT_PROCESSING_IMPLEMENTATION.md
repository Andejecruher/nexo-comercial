# Private Document Processing Implementation (Phase 2.8E.3)

**Status:** implemented durable orchestration, bounded validation, per-page
evidence, native/OCR adapter ports. Native PDF extraction and productive OCR
remain **blocked by dependency authorization**. All gates are default-off. No
tenant, capability, permission or grant was enabled. No real customer document,
credential, AI/OCR provider or WhatsApp send was used.

**Companions:** `AI_DOCUMENT_PROCESSING_OWNERSHIP_AND_AUTHORIZATION.md`,
`AI_DOCUMENT_CONTENT_SECURITY.md`,
`AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_DOCUMENT_PROCESSING_RECOVERY.md`, `AI_PHASE_2.8E.3_ACCEPTANCE.md`.

---

## 1. What was built

| Layer | State | Evidence |
| --- | --- | --- |
| Durable job identity | EX | `document_processing_jobs` (migration 99) |
| Versioned result + page evidence | EX | `document_processing_results`, `document_processing_pages` |
| Physical tenant ownership | EX | composite FKs in migration 99 + upgrade test |
| Authorized admission | EX | `DocumentProcessingService` |
| Ownership rebuild before read | EX | `AttachmentDocumentSourceReader` |
| Content validation (MIME, magic, hash, size) | EX | `validateDocumentContent` |
| Bounded PDF structure inspection | EX | `inspectPdf` |
| Exclusive claim, lease, attempt token | EX | `DocumentProcessingRepository.claimNext` |
| Fencing, recovery, deadline, cancellation | EX | repository + PostgreSQL guard trigger |
| Per-page normalization and provenance | EX | `normalizeDocumentText` |
| Native PDF text | BLOCKED | `UnavailableNativePdfExtractor` |
| OCR contract | EX (port) | `DocumentOcrAdapter` |
| OCR engine | FAKE ONLY | `FakeDocumentOcrAdapter` (tests) |
| Productive OCR provider | BLOCKED | `UnavailableDocumentOcrAdapter` |
| HTTP surface | EX | `/api/v1/tenant/documents/...` |
| Text download endpoint | NOT CREATED | deliberate |
| AI/structured extraction | OUT OF SCOPE | Phase 2.8E.4 |

`EX` implemented, `BLOCKED` implemented container without a real engine, `FAKE`
a deterministic test adapter that is not product evidence.

---

## 2. Pipeline

```
manual authorized request
  -> JWT + active session + TenantContext + membership        (existing)
  -> tenant.messaging.read AND tenant.ai.execution             (existing permissions)
  -> messaging_media capability                               (existing)
  -> TENANT_DOCUMENT_PROCESSING_ENABLED + declared consumer   (new, default-off)
  -> Attachment ownership chain rebuilt from rows
  -> private object read (no signed public URL)
  -> content validation (MIME, magic, hash, size, PDF structure)
  -> durable admission (idempotent, backpressured)
  -> worker claim (SKIP LOCKED, lease, attempt token, tenant concurrency)
  -> authority revalidation + source re-read + hash check
  -> native extractor -> OCR for pages without text -> per-page merge
  -> normalization + caps
  -> fenced settlement (result + pages in one short transaction)
```

No transaction is held while downloading or parsing.

---

## 3. Data model

`document_processing_jobs` stores the logical processing identity and its
execution state; it never duplicates the file. `document_processing_results`
stores the versioned aggregate. `document_processing_pages` stores page text
with method, hash, character count, warnings and quality. Enums are
`document_processing_status` and `document_extraction_method`.

The original stays in `attachments` and private object storage. No second
generic storage was introduced.

---

## 4. API

| Method | Path | Response |
| --- | --- | --- |
| POST | `/api/v1/tenant/documents/attachments/{attachmentId}/processing` | 202 admitted / 200 replay |
| GET | `/api/v1/tenant/documents/processing/{jobId}` | job DTO |
| GET | `/api/v1/tenant/documents/processing/{jobId}/result` | metadata only |
| POST | `/api/v1/tenant/documents/processing/{jobId}/cancel` | cancelled job |

The DTO never contains storage keys, signed URLs, attempt tokens, leases or page
text. 202 is returned only when a durable job exists **and**
`DOCUMENT_PROCESSING_WORKER_ENABLED` declares a consumer.

---

## 5. States

`pending -> running -> succeeded | blocked | failed | cancelled | revoked`.

- `blocked`: a security/content property cannot be satisfied (encrypted, active
  content, unverifiable object streams, unsupported format, no authorized
  extractor). Terminal, never retried.
- `failed`: technical exhaustion, timeout after bounded attempts or deadline.
- `cancelled`: explicit actor cancellation; a confirmed result is never reversed.
- `revoked`: the original authority no longer holds.
- `uncertain` is **not** used as a generic parser failure.

A terminal state cannot be revived (PostgreSQL trigger).

---

## 6. Limits (provisional test values, not an SLA)

| Limit | Effective value | Relation to existing cap |
| --- | --- | --- |
| PDF bytes | 10 MiB | stricter than the 25 MiB media policy |
| Image bytes | 20 MiB | stricter than the 25 MiB media policy |
| Pages | 30 | new |
| Image pixels | 20,000,000 | new |
| Normalized text | 256 KiB | new |
| Native timeout | 30 s | new |
| OCR timeout | 120 s | new |
| Tenant concurrency | 2 | independent from outbound semaphore |
| Active jobs per tenant | 25 | backpressure |
| Attempts | 3 | new |
| Lease | 60 s | renewable, never beyond deadline |
| Deadline | 15 min | absolute |

No existing limit was raised.

---

## 7. Wiring

- `TENANT_DOCUMENT_PROCESSING_ENABLED` (default false).
- `DOCUMENT_PROCESSING_WORKER_ENABLED` (default false).
- The worker is constructed in `worker.ts` only when both are true and is
  polled by the existing `WorkflowConsumerRuntime` (one interval, no overlap,
  graceful stop).
- The document work class is a real row in the closed `WorkClass` catalogue and
  participates in `TenantWorkScheduler` fairness.
- With no authorized extractor, an enabled worker settles jobs as `blocked`;
  it does not pretend to extract.

---

## 8. Explicitly not claimed

- No PDF parser is installed or authorized.
- No OCR engine is installed; the Google Document AI provider is not called.
- Process isolation is not provisioned in production; the code bounds time but
  cannot kill a parser that ignores an abort signal.
- `unlink` is not secure physical erasure.
- No retention period is approved (`D-RET` remains open).
