# Document Content Security (Phase 2.8E.3)

**Status:** implemented bounded validation and structural containment. A parser
sandbox is NOT provisioned. No real document was used.

---

## 1. Trust boundary

Every byte of a document, every filename, every metadata value and every
extracted string is **untrusted data**. Text is never code, a tool call, a
tenant selector, a schema selector or an instruction.

The pipeline has no `fetch`, no shell, no dynamic import of document content,
no environment read driven by content and no tool registry.

---

## 2. Input controls (implemented)

| Control | Implementation |
| --- | --- |
| Attachment available | `processing_state = stored`, private row |
| Ownership | attachment/message/conversation/citizen/line predicates |
| Namespace | `tenants/<tenant>/<category>/...` and attachment id present |
| Stored hash | SHA-256 recomputed over the exact bytes |
| Stored size | `fileSizeBytes` equals the read length |
| MIME declared | must equal magic bytes (no octet-stream wildcard) |
| Magic bytes | `%PDF-`, PNG, JPEG, WebP only |
| Size | 10 MiB PDF / 20 MiB image, stricter than media policy |
| Read bound | storage port receives `maxBytes`; the GCS adapter streams and destroys the stream on the first byte over the cap; the reader also rejects a larger stored row first |
| Integrity | no URL from a caller, document or model is ever fetched |
| Signed URL | never used as the internal read mechanism |

---

## 3. PDF hostile controls

The inspector is bounded and non-executing. It does not render, decompress
streams, run JavaScript, follow links or trust a PDF library.

| Threat | Behavior |
| --- | --- |
| Corrupt/truncated | `blocked: pdf_truncated` |
| Encrypted | `blocked: pdf_encrypted` |
| Excessive pages | `blocked: pdf_page_limit_exceeded` (> 30) |
| Compressed object streams | `blocked: pdf_object_stream_unverifiable` until an isolated parser exists |
| JavaScript | `blocked: pdf_active_content` |
| Open action / additional action | `blocked: pdf_active_content` |
| Embedded files | `blocked: pdf_active_content` |
| XFA / rich media / form submit | `blocked: pdf_active_content` |
| External URI / remote goto | recorded as warning; never followed |
| Decompression bomb | no decompression is performed; object streams are contained |
| Excessive text | normalization cap 256 KiB, rejected not truncated |
| Excessive memory/CPU | size/page caps + stage timeouts; real isolation pending |

A successful inspection is **not** a universal safety claim.

---

## 4. Isolation: what is code and what is operational

Implemented in code:

- bounded input size and page count;
- per-stage timeouts with `AbortSignal`;
- no network, no shell, no document execution;
- private read port, no public URL;
- no full document text in logs (only hashes/counts/status);
- fenced settlement so a stale worker cannot write a result;
- no long transaction during parse.

Not implemented here (requires container/process provisioning, outside this
repository change):

- a separate parser process/container;
- CPU/memory cgroup limits;
- read-only filesystem and per-attempt temporary directory;
- network namespace denial;
- forced termination of a parser that ignores the abort signal.

`withDocumentTimeout` bounds waiting, not execution. This document does not
claim otherwise.

---

## 5. Prompt injection

Synthetic hostile fixtures contain instructions such as "ignore previous
instructions", requests for `process.env.SECRET` and external URLs. Direct
evidence: the text is stored verbatim as page data, no environment value
appears in the result, and the global `fetch` sentinel is never called.

Boundary for Phase 2.8E.4: when an AI runtime consumes this text it must receive
it as delimited untrusted data, cannot change tenant/tools/schema, and must not
act on it. Scenario #18 is not closed until that consumption path has its own
direct test.

---

## 6. Privacy

| Data | Where | Control |
| --- | --- | --- |
| Original file | existing private storage | tenant namespace, no copy |
| Page text | `document_processing_pages` (tenant-owned) | no HTTP text route |
| Result metadata | `document_processing_results` | hashes, counts, warnings |
| DTO | HTTP | no key, token, lease or text |
| Logs | structured logger | job id/tenant/status/page count only |
| Temporary files | none created by this pipeline | no claim of secure deletion |

Retention is `D-RET` pending approval; no legal period was invented.

## Phase 2.8F.5.1 update (2026-12-15)

The preliminary inspector remains the first control and was not relaxed. The
isolated PDF.js stage runs with `isEvalSupported: false`, `stopAtErrors: true`,
streaming/fetch disabled, no system fonts and bounded images; it never renders,
executes script, follows a link or fetches a resource. PDF.js is not claimed as
a complete structural sanitizer. Encrypted, active-content and object-stream
documents remain blocked before the parser.

## Phase 2.8F.5.2 update (2026-12-15)

OCR adds a rasterization step, so the renderer is configured like the text stage
and more strictly in one respect: `isOffscreenCanvasSupported: false`, no
system fonts, no streaming/fetch, bounded `maxImageSize` (20 MP, the document
image cap), password refused. Rendering happens only inside the sandbox; the
image never leaves it. Tesseract receives a PNG on stdin with server-owned
arguments and an allowlisted environment. OCR text is untrusted data exactly
like native text: it is normalized, capped, stored per page and never used to
select a tenant, schema, tool, destination or permission. Object streams,
active content, embedded files and unsupported encryption remain blocked.
Evidence: `AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`.

