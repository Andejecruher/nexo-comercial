# Native PDF Extraction Implementation (Phase 2.8F.5.1)

**Status:** implemented behind a default-off gate. Native PDF text extraction now
has a real, sandboxed implementation; OCR remains `UnavailableDocumentOcrAdapter`
(deferred to F.5.2). No tenant, grant, provider or commercial operation is
enabled.

**Related:** `AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`,
`AI_PDF_SANDBOX_SECURITY_VERIFICATION.md`, `AI_DOCUMENT_BUDGET_ENFORCEMENT.md`,
`AI_NATIVE_PDF_SYNTHETIC_CORPUS_REPORT.md`,
`AI_PHASE_2.8F.5.1_ACCEPTANCE.md`, `AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_DOCUMENT_CONTENT_SECURITY.md`.

---

## 1. What changed

| Component | Before | Now |
| --- | --- | --- |
| Native PDF parser | `UnavailableNativePdfExtractor` only | `SandboxedNativePdfExtractor` backed by Bubblewrap + PDF.js 6.5.438, still default-off |
| OCR | `UnavailableDocumentOcrAdapter` | unchanged (F.5.2) |
| Document budget | unit/operation catalogue only, no consumer | `DocumentBudgetGuard` enforces `document_pages` around every real parser run |
| Worker wiring | unavailable adapters | sandbox + budget only when `DOCUMENT_NATIVE_PDF_SANDBOX_ENABLED` |

The existing aggregate is untouched: `DocumentProcessingJob`,
`DocumentProcessingResult`, `DocumentProcessingPage`, attachment ownership,
source hash, processing profile, extractor version, deadline, attempt token,
lease, page evidence, result immutability and fenced settlement are preserved.
No new document model, no `AiRun`, no copy of the document into another table.

## 2. Components

```
backend/src/services/documents/
  sandbox/
    document-sandbox.protocol.ts        closed wire protocol + strict decoder
    document-sandbox.supervisor.ts      trusted supervisor (spawn, limits, kill, validate)
    pdf-parser-child.mjs                isolated PDF.js child (ESM, never imported by the API)
    sandboxed-native-pdf.extractor.ts    implements the existing NativePdfTextExtractor port
  document-budget.guard.ts              document_pages reservation and settlement
```

### 2.1 Extractor port

`SandboxedNativePdfExtractor` implements the pre-existing
`NativePdfTextExtractor` (`bytes`, `pageCount`, `timeoutMs`, `signal`). It
declares `requiresBudget = true`; the worker refuses to run any adapter with
that flag unless a durable budget guard is wired. It maps sandbox outcomes to
the existing `NativeExtractionOutcome` union (`extracted` / `unavailable` /
`failed` with an optional `started` flag used only for budget settlement).

### 2.2 Supervisor

The supervisor:

1. probes the runtime (Bubblewrap, Node engine range, local PDF.js assets,
   user namespaces, optional systemd cgroup delegation);
2. checks input caps (`10 MiB`, `30 pages`) before spawning;
3. creates a per-attempt `0700` scratch directory and a private tmpfs for the child;
4. spawns Bubblewrap with an allowlisted environment, minimal read-only mounts
   and a read-only private root;
5. writes one framed input (magic, JSON header, SHA-256, bytes);
6. caps stdout/stderr, enforces the wall-clock deadline and kills the whole
   process group on timeout or abort;
7. validates every output frame itself (page range, uniqueness, UTF-8, NUL,
   total text, quality consistency, extractor id/version, no authority keys);
8. removes the attempt directory in `finally`.

If the sandbox cannot be established it returns `unavailable`; it never falls
back to a plain `child_process`.

### 2.3 PDF.js configuration

The child runs the pinned `pdfjs-dist@6.5.438` from a read-only mount with:

- `isEvalSupported: false` (no string evaluation);
- `stopAtErrors: true` (recoverable damage is not silently accepted);
- `disableStream`, `disableAutoFetch`, `disableRange`, `useWorkerFetch: false`
  (no implicit fetching; input is in-memory bytes only);
- `disableFontFace`, `useSystemFonts: false` (no host fonts);
- `maxImageSize` bounded, `verbosity: 0`;
- an `onPassword` handler that refuses instead of prompting.

No URL is ever accepted. No rendering API is imported, so `@napi-rs/canvas`
is not needed and is not used (rasterization is F.5.2).

## 3. Per-page evidence

Each page frame carries `pageNumber`, normalized text, `method: native_pdf`,
warnings (`page_empty`), and quality `{ charCount, itemCount, hasText }` plus
the extractor id/version and the effective memory-limit mode. The pipeline
keeps the page number and method, applies the existing normalizer, and never
reclassifies a page.

Known limitations, documented and not hidden:

- reading order for multi-column layouts is PDF.js's item order, not layout
  analysis;
- tables are flattened into text runs;
- ligatures and CID fonts depend on the document's embedded ToUnicode maps;
- a scanned page is empty text, never a successful extraction.

## 4. Scanned and mixed documents

`runDocumentExtraction` already distinguishes native pages, OCR candidates and
partial results. With OCR unavailable:

- fully scanned document → blocked (`ocr_unavailable:*`);
- mixed document → native pages kept with explicit warnings
  (`ocr_unavailable_for_pages:*`, `pages_without_text:*`), never presented as
  fully processed;
- text document → complete.

## 5. Gates and failure mode

`DOCUMENT_NATIVE_PDF_SANDBOX_ENABLED` defaults to `false`. Even when enabled:

- the sandbox must probe available, or the job is blocked;
- the budget policy must exist, or the job is blocked
  (`document_budget_not_configured`);
- the gate, capability, membership and permissions are revalidated before the
  parser and before the result is persisted.

## 6. Dependency

`pdfjs-dist@6.5.438` is pinned exactly in `backend/package.json` with the
integrity recorded in `AI_PDF_PARSER_DEPENDENCY_APPROVAL.md`. License is
Apache-2.0; its notice must be preserved. Its engine range
(`>=22.13.0 || >=24`) does not match the backend image (`node:20-alpine`), which
is why the parser is a *separate* process with its own runtime: the API image
never imports it, and a deployment without a compatible document runtime stays
on the unavailable adapter. The general backend image was not changed.

## 7. Non-claims

- No production isolation approval: Tier 1 local evidence is not Tier 2.
- No OCR, no rasterization, no provider, no tenant.
- No claim that PDF.js is a complete structural sanitizer; the bounded
  inspector remains the first control.
- No extraction-quality claim on real documents; only the synthetic corpus was
  measured.
