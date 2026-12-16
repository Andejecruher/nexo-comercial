# PDF Parser Dependency Approval (Phase 2.8F.5.0)

**Status:** evaluated candidate with an exact version. **Not approved, not installed.**
No PDF parser is authorized in this repository. The production adapters remain
`UnavailableNativePdfExtractor`.

**Related:** `AI_DOCUMENT_PARSER_AND_OCR_EVALUATION.md`,
`AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_PARSER_OCR_AND_PROVIDER_APPROVAL_REGISTER.md`,
`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`, `AI_DOCUMENT_CONTENT_SECURITY.md`,
`AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`.

---

## 1. Decision requested

| Item | Value |
| --- | --- |
| Package | `pdfjs-dist` (Mozilla PDF.js distribution) |
| Exact version | **6.5.438** |
| License | Apache-2.0 |
| Integrity (npm) | `sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==` |
| Tarball shasum | `e7f8986ec4ea04057b5d9d2f0e5b63ea94d2303f` |
| Unpacked size | 37,616,588 bytes |
| Node engines | `>=22.13.0 || >=24` |
| Runtime dependencies | none; optional peer `@napi-rs/canvas` for rendering |
| Repository | `github.com/mozilla/pdf.js` |
| Approval state | **PENDING EXPLICIT APPROVAL** |

The repository runs Node `v24.22.3`, inside the declared engine range.

> Evidence collected on **2026-12-15** from the npm registry, Context7 PDF.js
> documentation and OSV.dev. Versions and advisory results must be re-checked at
> approval and install time.

## 2. Evidence used

| Evidence | Source | Result |
| --- | --- | --- |
| Package metadata (version, license, engines, dependencies, integrity) | npm registry document for `pdfjs-dist@6.5.438` | as in §1 |
| Maintained line | npm `dist-tags` and release timestamps | `latest = 6.5.438`, published 2026-11-01 |
| Previous major | `5.7.284`, published 2026-04-27 | no 5.x release for ~7 months |
| Known vulnerabilities | OSV.dev query for `pdfjs-dist@6.5.438` | **no advisory returned** at query time |
| API facts | Context7 PDF.js documentation (`/mozilla/pdfjs-dist`) | see §3 |

An empty OSV result means *no known advisory at that moment*, not "structurally
secure". OSV must be re-queried at installation and on every upgrade.

## 3. Verified API properties (official PDF.js documentation)

These facts come from the PDF.js `DocumentInitParameters` and `getDocument`
documents served by Context7; they are not inferred from a blog post:

| Property | Verified behavior | Why it matters here |
| --- | --- | --- |
| In-memory input | `getDocument({ data })` accepts binary data; `Uint8Array` preferred | The sandbox receives bytes over a pipe; no URL, no fetch. |
| Per-page text | `PDFDocumentProxy.getPage(n)` → `page.getTextContent()` | Page evidence keeps its page number and method. |
| Encryption | `password` option and `loadingTask.onPassword(updatePassword, reason)` with `PasswordResponses` | The adapter can **refuse** instead of prompting. The inspector already blocks `/Encrypt`. |
| String evaluation | `isEvalSupported` defaults to **`true`** | Must be explicitly set to `false`. |
| Parse errors | `stopAtErrors` defaults to **`false`** (recovering mode) | Must be explicitly set to `true`. |
| Streaming | `disableStream`/`disableAutoFetch` default to `false` | Must both be `true`; no implicit chunk fetching. |
| Font/CMap assets | `CMapReaderFactory` and `StandardFontDataFactory` are needed in Node; `useWorkerFetch` defaults to `true` in browsers | Vendor CMaps/standard fonts locally and pass local factories. |
| Image bound | `maxImageSize` defaults to `-1` (no limit) | Must be set to a bounded value. |
| Rendering | `page.render({ canvasContext, canvasFactory, viewport })` | Rendering for OCR needs a canvas implementation; text extraction does not. |
| Node defaults | `disableFontFace = true`, `useSystemFonts = false` in Node | No system-font dependency in the sandbox. |

**Consequence:** a correct invocation is not the default invocation. The
adapter must explicitly disable evaluation, stop on errors, disable streaming,
bound images, refuse encryption and supply local assets.

## 4. Property-by-property evaluation

| Criterion | Assessment |
| --- | --- |
| Maintained version | 6.5.438 is the current maintained line (2026-11-01). 5.7.284 is a stale major. |
| Node compatibility | engines `>=22.13.0 || >=24`; repository Node 24.22.3. |
| License | Apache-2.0, compatible with the repository's existing Apache-2.0 tooling. Notice must be preserved. |
| Dependencies | No runtime npm dependencies. Optional `@napi-rs/canvas` only for rendering. Local CMap/font assets are data, not packages. |
| Known vulnerabilities | None returned by OSV at query time. Not a permanent claim. |
| Per-page extraction | Yes, via `getPage` + `getTextContent`. |
| Encryption detection | Yes: password callback / `PasswordException`. Policy: refuse, never prompt. |
| Mixed PDFs | Per page, native text may be empty; the existing merge rule sends only those pages to OCR. |
| Object streams | Supported by PDF.js (it is a full PDF parser), but the existing structural inspector blocks them as `pdf_object_stream_unverifiable`. **Enabling them is a separate security decision** that requires the sandbox plus adversarial tests; it is not automatic. |
| Active content | PDF.js does not execute document scripts by itself, but `isEvalSupported:true` allows string evaluation for font/function handling. With `false`, plus the inspector's `/JS`, `/OpenAction`, `/EmbeddedFile`, XFA and rich-media blocks, active content stays contained. |
| Memory consumption | Pure JS/WASM and **unbounded by itself**. Only a cgroup/`--max-old-space-size` plus input caps make it bounded. |
| Timeout | None built into the library. The supervisor owns wall-clock timeout and process-group kill. |
| Corrupt documents | `stopAtErrors:true` converts recoverable parsing into a rejection; the supervisor classifies it as blocked, not as an empty success. |
| Container compatibility | Pure JS; works headless. Needs local CMap/font assets and, for rendering only, a canvas native addon for the target architecture. |

## 5. Alternatives compared

| Option | Exact state | License | Per page | Isolation | Verdict |
| --- | --- | --- | --- | --- | --- |
| `pdfjs-dist@6.5.438` | current maintained PDF.js | Apache-2.0 | yes | pure JS, sandboxable | **Recommended candidate** |
| Poppler `pdftotext` | installed in this environment, `poppler-utils 26.01.0-2ubuntu0.3` | GPL-family | `-f/-l` | native process, easy cgroup | Acceptable only if a GPL tool is approved. |
| MuPDF | not installed | AGPL or commercial | yes | native/WASM | Requires legal approval; not a default. |
| `pdf-parse` and wrappers | not installed | inherits engine | wrapper | inherits engine and defaults | Not preferred: implicit defaults hide the security configuration. |

Poppler has the operational advantage that it is already a system tool, but it
introduces a GPL-family runtime and a separate native toolchain. PDF.js keeps
one JavaScript runtime and gives explicit, verifiable configuration switches.

## 6. Why exactly 6.5.438 and not "the latest automatically"

- It is the current release of the maintained major, compatible with Node 24.
- The 5.x line has had no release since 2026-04-27; pinning it would pin an
  unmaintained line.
- The exact version, integrity hash and tarball shasum above are recorded so a
  future install cannot silently resolve a different build.
- This is a **candidate**, not an approval: if a newer release exists at
  approval time, the same evidence (license, engines, OSV, integrity) must be
  re-collected and the decision re-made explicitly.

## 7. Conditions before installation

1. Explicit written approval of this dependency and version.
2. `AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md` accepted: the parser runs in an
   isolated process/container, never in the API or document-worker process.
3. Lockfile pin plus integrity verification; vendored CMaps and standard fonts
   with recorded checksums; Apache-2.0 notice preserved.
4. OSV re-query at install time; no High/Critical advisory without a written
   disposition.
5. Synthetic-document quality and adversarial suite (text, scanned, mixed,
   encrypted, malformed, compressed bomb, oversized page tree, embedded font
   without CMap) passing under memory/time limits.
6. The object-stream relaxation, if desired, approved separately with its own
   adversarial evidence.
7. No real customer document, no network, no tenant identifier in the sandbox.

## 8. Non-claims

- No parser is installed or implemented by this document.
- No structural security is claimed from an empty OSV result.
- No extraction quality on real forms is claimed; synthetic documents only.
- This evaluation does not authorize OCR, a rasterizer or a provider.

## Phase 2.8F.5.1 decision (2026-12-15)

**Approved for this checkpoint:** `pdfjs-dist@6.5.438` exactly, conditional on
the recorded validation.

| Check | Result |
| --- | --- |
| Integrity | tarball shasum `e7f8986ec4ea04057b5d9d2f0e5b63ea94d2303f` and `sha512-vg8Pw1x+…` match this document |
| License | Apache-2.0 (notice preserved) |
| Node engines | `>=22.13.0 || >=24`; dev host 24.22.3 OK, backend image node:20 is **not** compatible (the API never imports the parser; a compatible document runtime is required) |
| OSV | no advisory returned at install time (not proof of absence) |
| Runtime deps | none; optional canvas is not used |
| Install scripts | none |

The approval is for the sandbox child only. It does not authorize OCR, canvas or
a provider.

