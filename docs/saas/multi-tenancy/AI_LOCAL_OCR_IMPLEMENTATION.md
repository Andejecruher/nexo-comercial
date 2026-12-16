# Local OCR Implementation (Phase 2.8F.5.2)

**Status:** implemented behind a default-off gate. Real Tesseract OCR runs only
inside the Bubblewrap document sandbox; `UnavailableDocumentOcrAdapter` remains
the production default. No tenant, grant, provider or commercial operation is
enabled.

**Related:** `AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`,
`AI_PDF_RASTERIZATION_AND_IMAGE_LIMITS.md`, `AI_HYBRID_DOCUMENT_EXTRACTION.md`,
`AI_OCR_BUDGET_ENFORCEMENT.md`, `AI_OCR_SYNTHETIC_CORPUS_REPORT.md`,
`AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md`, `AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`,
`AI_PHASE_2.8F.5.2_ACCEPTANCE.md`.

---

## 1. What changed

| Component | Before (F.5.1) | Now |
| --- | --- | --- |
| OCR adapter | `UnavailableDocumentOcrAdapter` only | `SandboxedDocumentOcrAdapter` backed by the isolated sandbox, still default-off |
| Rasterization | none (PDF.js text only) | PDF.js render into `@napi-rs/canvas@1.2.1` inside the sandbox |
| OCR engine | none | native Tesseract `5.5.0`, pinned, inside the sandbox |
| Language data | none | `tessdata_fast` `spa`/`eng` at a pinned revision with SHA-256 |
| Document budget | `document.process` / `document_pages` | adds the distinct `document.ocr` / `document_pages` operation |
| Gate | `DOCUMENT_NATIVE_PDF_SANDBOX_ENABLED` | adds `DOCUMENT_LOCAL_OCR_ENABLED` (default false) |
| Migration | 105 | **106** (widens two operation CHECKs only) |

The document aggregate is untouched: `DocumentProcessingJob`,
`DocumentProcessingResult`, `DocumentProcessingPage`, attachment ownership,
source hash, processing profile, deadline, attempt token, lease, page evidence,
result immutability and fenced settlement are preserved.

## 2. Components

```
backend/src/services/documents/
  sandbox/
    document-ocr.catalog.ts             closed language/engine/raster catalogue
    document-ocr.protocol.ts            NOX1/NOO1 closed protocol + strict decoder
    ocr-child.mjs                       isolated rasterize + recognize child (ESM)
    document-sandbox.supervisor.ts      text and OCR stages (spawn, limits, kill, validate)
    sandboxed-document-ocr.adapter.ts    implements the existing DocumentOcrAdapter port
  document-extraction.pipeline.ts       native-first classification, OCR budget port, merge
  document-budget.guard.ts              document.process and document.ocr holds
backend/scripts/prepare-document-ocr-runtime.mjs
                                        build-time runtime assembly with pinned hashes
```

### 2.1 Dependency decisions

| Dependency | Exact version | License | Decision |
| --- | --- | --- | --- |
| Tesseract (native) | **5.5.0** (OS package) | Apache-2.0 | installed in the contained runtime |
| `@napi-rs/canvas` | **1.2.1** | MIT | authorized for rasterization only |
| `pdfjs-dist` | **6.5.438** | Apache-2.0 | reused from F.5.1 |
| `tessdata_fast` `spa`/`eng` | commit `8741641` | Apache-2.0 | pinned by SHA-256 |

Tesseract 5.5.5 was requested but is not installable here: the upstream project
publishes source only for that release and the OS repository of this environment
provides 5.5.0. Building 5.5.5 from source would require Leptonica and several
image-library headers that are absent, without root. The project owner explicitly
authorized the distro 5.5.0 contained in the document runtime. The engine version
is pinned in code (`OCR_ENGINE_VERSION = '5.5.0'`) and the parent rejects any
frame that declares another version.

`tesseract.js` was not installed.

### 2.2 Runtime assembly

`prepare-document-ocr-runtime.mjs` is **build-time only** and never runs while a
document is processed. It verifies every artifact by size and SHA-256 and stages:

```
.document-runtime/
  canvas/            @napi-rs/canvas + canvas-linux-x64-gnu
  ocr/bin/tesseract
  ocr/lib/           libtesseract.so.5, libleptonica.so.6, libgif.so.7
  ocr/share/tessdata/{spa,eng}.traineddata + configs/
```

The tree is gitignored. The supervisor mounts it read-only at `/runtime/ocr` and
`/runtime/canvas`; nothing is downloaded during processing.

### 2.3 Engine invocation

Arguments are built entirely by the child from server-owned constants:

```
/runtime/ocr/bin/tesseract stdin stdout -l <closed profile> --psm 3 [--dpi <effective>] tsv
```

- No shell is used; `spawn` receives an argument vector.
- No document-derived value reaches an argument, a path or an environment
  variable.
- Environment: `LANG`, `LC_ALL`, `PATH`, `HOME`, `LD_LIBRARY_PATH`,
  `TESSDATA_PREFIX` only.
- `tsv` is parsed and validated; boxes and rows are dropped after aggregation.

## 3. Language profiles

Closed catalogue, selected by id:

| Id | `-l` argument | Models |
| --- | --- | --- |
| `spa` | `spa` | `spa.traineddata` |
| `eng` | `eng` | `eng.traineddata` |
| `spa+eng` (default) | `spa+eng` | both |

A raw language string can never become a path: the child maps the profile id
through its own frozen table. The protocol decoder rejects unknown ids.

## 4. Evidence per page

`DocumentPageText.quality` carries `engineId`, `engineVersion`,
`languageProfile`, `traineddataRevision`, `charCount`, `wordCount`,
`meanConfidenceTimes100`, `hasText`, the rasterization profile and the sandbox
memory-limit mode. `meanConfidenceTimes100` is Tesseract's mean word confidence
× 100; it is **not** a calibrated probability of correctness.

A page is never invented: when the engine returns no words the page is empty
with an `ocr_no_text` warning, and the pipeline treats it as a page without text.

## 5. Gates and defaults

`DOCUMENT_LOCAL_OCR_ENABLED=false` by default. The OCR adapter is the honest
`UnavailableDocumentOcrAdapter` unless the gate is on, the runtime is present
and the sandbox probes available. Even then:

- the OCR budget operation must have an active policy, or the job is blocked;
- the OCR hold is reserved before any rasterization or recognition;
- authority, capability, gate, source hash and attempt token are revalidated by
  the existing worker.

Installing Tesseract never enables the gate.

## 6. Known limitations

- OCR quality depends on scan resolution, rotation, contrast and layout; the
  synthetic measurements are not evidence for real policies or invoices.
- Reading order for complex layouts follows Tesseract's segmentation.
- TSV confidence is not calibrated.
- The rasterized page is bounded by the pixel caps; a page that cannot be
  rendered within them is reported as skipped with an explicit warning.
- Object streams, active content, unsupported encryption and embedded files
  remain blocked by the F.5.1 structural policy.

## 7. Non-claims

- No production isolation approval: Tier 1 local evidence is not Tier 2.
- No OCR accuracy claim on real documents.
- No tenant, grant, provider, AI or commercial operation.
- No remote OCR, no Document AI for private documents.
