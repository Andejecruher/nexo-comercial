# Local OCR Dependency Approval (Phase 2.8F.5.0)

**Status:** evaluated candidates with exact versions. **Not approved, not
installed.** The production adapter remains `UnavailableDocumentOcrAdapter`;
the only working OCR adapter is `FakeDocumentOcrAdapter` in tests.

**Related:** `AI_DOCUMENT_PARSER_AND_OCR_EVALUATION.md`,
`AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_PARSER_OCR_AND_PROVIDER_APPROVAL_REGISTER.md`,
`AI_PDF_PARSER_DEPENDENCY_APPROVAL.md`,
`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`.

---

## 1. Decision requested

Two shapes were evaluated. Only one is recommended.

| Item | Candidate A (recommended) | Candidate B |
| --- | --- | --- |
| Engine | **System Tesseract 5.5.0** (`tesseract-ocr` apt package) | **`tesseract.js@7.0.0`** (WASM) |
| Language data | `tesseract-ocr-spa` / `tesseract-ocr-eng` 4.1.0 packages | `tesseract.js-core@7.0.0` + `@tesseract.js-data/spa@1.0.0` |
| License | Apache-2.0 (engine); language data Apache-2.0 | Apache-2.0 (wrapper/core); MIT (spa data package) |
| Availability in this environment | apt candidate `5.5.0-1build1`; **not installed** | npm registry only; **not installed** |
| Node coupling | none; native CLI process | runs inside Node worker threads |
| Approval state | **PENDING EXPLICIT APPROVAL** | not recommended |

Exact evidence collected for Candidate B:

| Field | Value |
| --- | --- |
| `tesseract.js` | 7.0.0, Apache-2.0, integrity `sha512-exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==` |
| `tesseract.js-core` | 7.0.0, Apache-2.0, **45,262,431 bytes unpacked** |
| `@tesseract.js-data/spa` | 1.0.0, MIT, **10,464,043 bytes unpacked** |
| Runtime dependencies of `tesseract.js` | `bmp-js`, `is-url`, `zlibjs`, `idb-keyval`, **`node-fetch@^2`**, `tesseract.js-core`, `regenerator-runtime`, `wasm-feature-detect`, `opencollective-postinstall` |
| OSV query for `tesseract.js@7.0.0` | no advisory returned at query time |

Candidate A is an OS package: it has no npm dependency tree, but its exact
binary and traineddata must be pinned by container image digest in production.
`apt-cache` in this development host reports candidate 5.5.0; that is
environment evidence, not a repository lock.

> Evidence collected on **2026-12-15**. OS package versions come from the
> development host and must be pinned by image digest in deployment.

## 2. Why system Tesseract is recommended over the WASM wrapper

1. **Isolation.** The approval requires a separate process with no network, no
   database, no secrets and a killable process group. A native CLI is exactly
   that. `tesseract.js` runs the engine inside a Node worker thread in the same
   process family as the parser, so the Node runtime, its module graph and its
   heap stay inside the sandbox.
2. **No fetch path.** `tesseract.js` depends on `node-fetch` and, by default,
   may fetch `traineddata` and core assets from a CDN. Offline operation is
   possible only with `cacheMethod:'none'`, explicit `langPath`/`corePath` and
   language data passed as `{code, data}` objects (verified in the official
   Tesseract.js API docs). Every one of those switches must be correct; one
   omission is a data-egress path.
3. **Footprint.** The WASM core is ~45 MB and Spanish traineddata ~10 MB,
   versus a ~2 MB system language package and a small native binary.
4. **Attack surface.** A native OCR engine parses hostile images; the WASM
   wrapper adds a JavaScript/Node module graph, a worker-thread protocol and
   `node-fetch` on top.

`tesseract.js` remains an acceptable **fallback** if the deployment policy
forbids OS packages, but only with the offline configuration above and the same
sandbox.

## 3. Facts that do not change with the candidate

- **Tesseract does not read PDF.** It consumes images. A PDF page must first be
  rasterized. The rasterizer is a separate dependency decision
  (`AI_PDF_PARSER_DEPENDENCY_APPROVAL.md` §1: `@napi-rs/canvas@1.2.1` is the
  recommended renderer for PDF.js; `pdftoppm` from Poppler is the native
  alternative).
- OCR is applied only to pages whose native text is below
  `MIN_NATIVE_TEXT_CHARS_PER_PAGE` (16 characters). A page with native text is
  never silently OCR-mixed.
- Language data is data, not code, but it is still pinned by checksum: a
  changed `traineddata` changes results.
- Remote OCR (Google Document AI, Textract) is **not approved for tenant
  documents**; `GoogleDocumentAiOcrProvider` remains unwired to the private
  pipeline.

## 4. Evaluation

| Criterion | System Tesseract 5.5.0 | `tesseract.js@7.0.0` |
| --- | --- | --- |
| Installation | OS package in the worker image; pin image digest | npm package; vendor core + language data |
| Native dependencies | libtesseract, leptonica, image libraries (from apt) | WASM; no native deps, but a 45 MB core |
| Container image | Install in a dedicated parser/OCR stage, not in the API image | Copy assets into the sandbox image |
| Language data | `tesseract-ocr-spa`, `tesseract-ocr-eng` (4.1.0) | `@tesseract.js-data/spa@1.0.0`, `eng` equivalent |
| Spanish / English | yes, `-l spa+eng` | yes, `langs: ['spa','eng']` |
| CPU | bounded by cgroups; one page per invocation | bounded by cgroups; worker threads |
| Memory | bounded per process | WASM heap plus Node heap; larger |
| Resolution | caller renders at a fixed DPI (e.g. 200–300); cap pixels | same, but through canvas |
| Pages rasterized | supervisor, one page at a time | supervisor/worker, one page at a time |
| Timeout | supervisor wall clock + process-group kill | supervisor wall clock; thread termination is cooperative |
| Termination | `SIGKILL` to the process group is reliable | Node cannot forcibly kill a WASM worker mid-call |
| Maintenance | distro/Tesseract upstream | active npm package |
| Known vulnerabilities | must be tracked from distro advisories; OSV does not fully cover OS packages | OSV: none returned at query time |

The termination row is decisive: a WASM OCR call that ignores an abort signal
leaves the process holding CPU and memory. The approval requires effective
termination, not best effort.

## 5. Required measurements before approval

None of these has been run; no engine is installed.

1. OCR quality on **synthetic** scanned pages (clean, rotated, low-DPI,
   noisy), Spanish and English, with a fixed `--psm` and DPI.
2. Peak RSS and wall time per page at 200/300 DPI, for both engines, on the
   target container size.
3. Behavior on a 30-page mixed PDF: native pages skipped, OCR only for empty
   pages.
4. Process-group kill under a stuck engine.
5. No network syscall in the sandbox during OCR.
6. Determinism across repeated runs with the same bytes and pinned versions.

## 6. Conditions before installation

1. Explicit approval of engine, exact version and language-data checksums.
2. Sandbox accepted (`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`).
3. Rasterizer decision approved (no implicit PDF-to-image library).
4. Pin by image digest / lockfile; vendor every asset; record checksums.
5. Quality and resource evidence from §5 on synthetic documents only.
6. No real customer document and no remote OCR.

## 7. Non-claims

- No OCR engine is installed or implemented by this document.
- No OCR quality is claimed; no real document was used.
- A JavaScript wrapper is not the Tesseract engine, and a WASM build is not a
  system binary; the distinction is kept throughout.
- OCR text remains untrusted data: it never selects a tenant, schema, tool,
  destination or permission.

---

## Phase 2.8F.5.2 decision (2026-12-15)

**Engine selected:** native Tesseract **5.5.0**, contained in the document
runtime. The requested 5.5.5 is not installable in this environment (upstream
publishes source only; the OS repository has 5.5.0; no root). The project owner
explicitly authorized the 5.5.0 deviation. `tesseract.js` was **not** installed.

**Pinned artifacts** (verified by size and SHA-256 at build time by
`backend/scripts/prepare-document-ocr-runtime.mjs`):

| Artifact | Version | SHA-256 |
| --- | --- | --- |
| `tesseract-ocr_5.5.0-1build1_amd64.deb` | 5.5.0 | `b3c3dc68fdc96ddad655f523194bc2a84c243648cffb9dc6a734877acc31ede8` |
| `libtesseract5_5.5.0-1build1_amd64.deb` | 5.5.0 | `67a4c0589b2178ea82db69cb83d0fdcee21f3e509b52819fcc359d8461555d6d` |
| `libleptonica6_1.86.0-1_amd64.deb` | 1.86.0 | `02cf6d56ec1b2b906a4039e93119ba04a56098efb775ca7c5791528a41ec43f0` |
| `libgif7_5.2.2-1ubuntu3.2_amd64.deb` | 5.2.2 | `fce81875eaab4e01ca97ed7de1cc41e3ab589a09beb95b09c8ddd2caf2581284` |
| `spa.traineddata` (tessdata_fast `8741641`) | 2,294,433 B | `6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464` |
| `eng.traineddata` (tessdata_fast `8741641`) | 4,113,088 B | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |

**Rasterizer:** `@napi-rs/canvas@1.2.1` (MIT) is now a declared backend dependency
and is used only inside the sandbox child. It is compatible with PDF.js 6.5.438,
which declares it as an optional peer (`^1.0.13`); the installed platform binary
is `@napi-rs/canvas-linux-x64-gnu@1.2.1`. Verified working on Node 24.22.3 inside
Bubblewrap.

**Conditions honored:** sandbox accepted (Tier 1 local; Tier 2 production still
required), rasterizer approved, every asset vendored at build time with a hash,
quality and resource evidence produced on synthetic documents only, no real
customer document and no remote OCR.

**Residual risk:** Tesseract parses hostile images and is an OS package; its
CVEs must be tracked through distro advisories. OSV emptiness is not proof of
absence. The sandbox bounds what a compromise can reach.
