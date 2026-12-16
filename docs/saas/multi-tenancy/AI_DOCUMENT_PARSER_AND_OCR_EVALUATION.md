# AI Document Parser and OCR Evaluation (Phase 2.8E.4)

**Status:** evaluation only. No dependency was installed, no parser was
authorized and no OCR engine was enabled. The productive adapters remain the
honest `unavailable` implementations.

**Decision needed:** approve one parser and one OCR runtime, with the sandbox
contract below, before native extraction can be declared working.

---

## 1. Why this is still blocked

The 2.8E.3 pipeline can validate, admit and durably process a document, but:

- `UnavailableNativePdfExtractor` returns `native_pdf_parser_not_authorized`;
- `UnavailableDocumentOcrAdapter` returns `ocr_adapter_not_authorized`;
- there is no process/container isolation, memory cap or network namespace for
  a parser.

A fake extractor is never evidence of PDF extraction quality. This document
does not change that.

## 2. Evaluation criteria

Every option is judged on: per-page extraction, encryption detection,
structural inspection, memory/CPU bounds, compressed content, dependencies,
license, maintenance, environment compatibility, filesystem/network isolation
and quality on synthetic documents.

## 3. Native PDF text candidates

| Option | Per page | Encryption | Structure / safety | Memory + CPU | Dependencies | License | Maintenance | Environment |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pdfjs-dist` (Mozilla PDF.js) | `getTextContent()` is per `PDFPageProxy` | Encrypted documents surface a password callback; we refuse instead of prompting | Does not execute PDF content; `isEvalSupported:false` disables string evaluation used by font/function handling; `stopAtErrors:true` rejects parse failures; `disableAutoFetch`/`disableStream` avoid implicit fetching | Pure JS/WASM; unbounded by itself, so it must run inside a memory/CPU-capped process | Self-contained JS; CMaps/font data must be vendored locally | Apache-2.0 | Active, Mozilla | Node 20+, works headless with a local worker and local font/CMap paths |
| System `pdftotext` (Poppler) | `-f/-l` per page | Reports encrypted PDFs | Small native attack surface; must be a separate process | Native, fast, cap via cgroup/rlimit | OS package | GPL-family | Mature | Linux only; easiest to isolate in a container |
| `mupdf` / WASM builds | Per page | Yes | Fast C core | Native/WASM, needs caps | Native or WASM | AGPL or commercial | Active | Legal approval required |
| `pdf-parse` and similar wrappers | Wrapper | Wrapper | Inherits the underlying engine version and its defaults | Inherits | Transitive | Inherits | Varies | Not preferred: less explicit security configuration than using PDF.js directly |

**Facts verified against current PDF.js documentation:** `getDocument` accepts
in-memory `data`; `getTextContent()` returns the page text items; `isEvalSupported`
controls string evaluation; `stopAtErrors` rejects parse-failed promises; the
document describes a password callback for encrypted files. These are the
properties the sandbox contract relies on.

## 4. OCR candidates

| Option | Notes |
| --- | --- |
| `tesseract.js` (WASM) | Worker-thread OCR; by default it may download `traineddata` and core assets from a CDN, so a sandbox must self-host every asset, pass language data explicitly and use `cacheMethod:'none'`. Offline operation is possible only with all files local. |
| System Tesseract | Native binary; isolate in the same sandbox; no CDN behavior. |
| PaddleOCR / other engines | Additional runtime and models; not evaluated in this phase. |
| Remote OCR (Google Document AI, Textract, etc.) | **Forbidden** in this phase: it would ship private document content to a third party. |

## 5. Recommendation for approval

1. **Native text:** `pdfjs-dist`, pinned to an exact version, invoked in an
   isolated child process with `isEvalSupported:false`, `stopAtErrors:true`,
   `disableAutoFetch:true`, `disableStream:true`, local font/CMap assets and an
   explicit encrypted-document refusal.
2. **OCR:** self-hosted Tesseract (WASM or native) in the same sandbox, with
   local language data and `cacheMethod:'none'`; OCR only for pages without
   sufficient native text.
3. **Do not** add a remote OCR or AI service for extraction.
4. Approve the sandbox contract before installing either dependency.

License verification against the exact pinned versions is required at approval
time.

## 6. Isolated execution contract (design, not implemented)

```
ParserSandbox.run({
  bytes:            input,          // via a pipe, never a shared path
  mimeType,
  maxBytes,
  maxPages,
  timeoutMs,
  memoryLimitMb,
})
  -> { pages: [{ pageNumber, text, warnings }], quality } | { blocked, code }
```

Hard requirements for the future implementation:

- **Filesystem:** read-only root, no access to the repository, storage
  credentials or tenant data; optional per-job `tmpfs` deleted on exit.
- **Network:** network namespace disabled (no DNS, no socket). Local assets are
  mounted read-only.
- **Identity:** non-root, no capabilities, no shell, no child processes.
- **Bounds:** cgroup CPU/memory/PIDs, wall-clock timeout, output size cap; the
  whole process group is killed on timeout.
- **Input:** only the already validated bytes of one document, passed over a
  pipe. No tenant id, storage key, token or prompt.
- **Output:** untrusted JSON; the parent re-validates page numbers, duplications,
  text byte caps and hashes, exactly as it does today.
- **No ambient secrets:** the child environment is empty except locale and
  bounded parser configuration.
- **Determinism:** same bytes + same pinned parser version → same pages.

## 7. Quality evidence

Only synthetic documents (`syntheticPdf`, `syntheticScannedPdf`, ...) may be
used until a parser is approved. Real customer documents are forbidden in this
phase, so parser quality on real forms remains **unproven**.

## 8. Verdict

**F. Parser PDF, OCR and operational preparation: BLOCKED BY INSUFFICIENT
EVIDENCE.** The contract and the honest adapters exist; no parser or OCR engine
is authorized, no sandbox is provisioned and no real extraction quality was
measured. This is a recommendation for approval, not an approval.
