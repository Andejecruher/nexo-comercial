# Native Extraction and OCR Adapters (Phase 2.8E.3)

**Status:** adapter ports implemented. **No PDF parser is installed or
authorized. No OCR engine is installed. The OCR adapter is a test fake only.**

---

## 1. Available dependency audit

| Dependency | Present | Usable for PDF text? | Notes |
| --- | --- | --- | --- |
| Node `zlib` | built-in | only for decompression, not a PDF object/parser | no font/encoding/page semantics |
| `file-type` | installed | no | MIME/magic sniffing only |
| `sharp` | installed | no | image metadata/decode, not PDF text |
| `exceljs` | installed | no | spreadsheet formats only |
| `openai` | installed | no | model client; not a parser and must not be called here |
| Google Document AI provider | repository code | OCR only | remote provider; not called |

There is no `pdf-parse`, `pdfjs-dist`, `pdf-lib`, `mupdf`, `poppler`, `tesseract`
or equivalent. No dependency was installed.

## 2. Parser evaluation

A real native extractor must provide:

- per-page text and page numbers;
- explicit encrypted/corrupt/empty handling;
- bounded time and memory;
- no JavaScript/launch/embedded-file execution;
- no network;
- a license and maintenance story;
- container compatibility.

No available dependency satisfies this today. Writing an ad-hoc PDF text
extractor in this phase would be a partial parser presented as real extraction,
which the checkpoint explicitly forbids. Therefore:

- `NativePdfTextExtractor` is the port;
- `UnavailableNativePdfExtractor` is the production default and reports
  `native_pdf_parser_not_authorized`;
- tests inject `FixtureNativeExtractor`, clearly a fixture, to exercise the
  durable orchestration and page merge.

**Recommendation (not installed):** authorize one maintained PDF parser after
a license/security review (for example a `pdfjs`-based library with JavaScript
evaluation disabled, font faces disabled and a worker-free mode), run it in an
isolated process with CPU/memory/time limits and no network, then implement the
port. The exact package, version and license must be verified at approval time.
Until then the adapter stays blocked.

## 3. OCR contract

`DocumentOcrAdapter` accepts bytes, MIME, selected page numbers, a timeout and
an abort signal, and returns one of:

- `extracted` with per-page text, method, warnings, quality and adapter id/version;
- `unavailable` with a reason;
- `failed` with retryable/rejected classification.

`FakeDocumentOcrAdapter` is deterministic, makes no network call and carries
`quality.provider = "fake"`. `UnavailableDocumentOcrAdapter` is the production
default.

A future adapter may reuse the internal `OcrProvider` port only after a privacy
and ownership review. `GoogleDocumentAiOcrProvider` is **not** wired to this
pipeline and was not called.

## 4. Merge rules

- Native page text wins for a page number.
- OCR fills only pages without sufficient native text.
- Each page keeps its method; pages are never silently mixed.
- All-empty output is `blocked`, not success.
- An OCR-required document without an OCR engine is blocked.
- Adapter page numbers outside `1..pageCount` are rejected.

## 5. Honest classification

`pdf_text`, `pdf_scanned`, `pdf_mixed`, `image`, `unsupported` describe technical
extraction shape only. No commercial classification (policy, invoice, receipt,
ID) is implemented; that is Phase 2.8E.4.

## Phase 2.8F.5.1 status (2026-12-15)

Native PDF text extraction is real: `SandboxedNativePdfExtractor` runs pinned
PDF.js inside the isolated child and returns per-page evidence with
`method: native_pdf`. OCR is unchanged: `UnavailableDocumentOcrAdapter` remains
the only OCR adapter and Tesseract is deferred to F.5.2. Scanned pages are OCR
candidates, never successful native extractions.

## Phase 2.8F.5.2 status (2026-12-15)

`SandboxedDocumentOcrAdapter` now implements the existing `DocumentOcrAdapter`
port with real local Tesseract inside the sandbox. It declares
`requiresBudget = true`, so the pipeline refuses it without an OCR hold. The
unavailable adapter is still the wired default while
`DOCUMENT_LOCAL_OCR_ENABLED=false`. Page merge is native-first with an explicit
replacement warning for insufficient native pages; each page keeps exactly one
method. Details: `AI_HYBRID_DOCUMENT_EXTRACTION.md`,
`AI_LOCAL_OCR_IMPLEMENTATION.md`.

