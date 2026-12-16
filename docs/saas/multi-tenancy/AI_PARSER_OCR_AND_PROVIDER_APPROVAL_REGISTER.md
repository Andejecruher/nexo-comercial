# Parser, OCR and Provider Approval Register (Phase 2.8F.0)

**Current status (F.5.4.0):** local PDF/OCR and Secret Manager dependencies
were separately approved/installed through F.5.3.1, behind default-off gates.
**No remote AI provider/model, real-data transfer or tenant enablement is
approved here.** Historical tables below are superseded by the dated updates.

Related: `AI_DOCUMENT_PARSER_AND_OCR_EVALUATION.md`,
`AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
`AI_PROVIDER_DATA_PRIVACY_AND_EGRESS_DESIGN.md`.

---

## 1. Effective state

| Adapter | File | Default behaviour | State |
| --- | --- | --- | --- |
| `NativePdfTextExtractor` | `backend/src/services/documents/document-extraction.adapters.ts` | `UnavailableNativePdfExtractor` → `native_pdf_parser_not_authorized` | stub |
| `DocumentOcrAdapter` | same | `UnavailableDocumentOcrAdapter` → `ocr_adapter_not_authorized` | stub |
| `StructuredExtractionProvider` | `backend/src/services/extraction/extraction-provider.adapters.ts` | `UnavailableStructuredExtractionProvider` | stub |
| PDF structural inspector | `backend/src/services/documents/pdf-structure.inspector.ts` | detects `/Encrypt`, blocks encrypted documents, bounds structure | functional (inspection only) |
| Document AI OCR | `backend/src/services/ine/google-document-ai-ocr.provider.ts` | OCR via remote Google service | functional for INE/test, **not approved for tenant documents** |
| Multimodal native text | `backend/src/services/multimodal-test/providers/native-document-text.stub.ts` | stub | internal test only |

A fake extractor is never evidence of extraction quality.

---

## 2. Native PDF extraction candidates

| Option | License | Maintenance | Per page | Encryption | Isolation | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `pdfjs-dist` (PDF.js) | Apache-2.0 | active (Mozilla) | yes | password callback → refuse | pure JS/WASM, sandboxable | **Recommended candidate** |
| Poppler `pdftotext` | GPL-family | mature | yes (`-f/-l`) | reports encrypted | native process, easy cgroup | acceptable if GPL is acceptable |
| MuPDF (native/WASM) | AGPL or commercial | active | yes | yes | native/WASM | requires legal approval |
| `pdf-parse` and wrappers | inherits | varies | wrapper | wrapper | inherits engine | not preferred (implicit defaults) |

Pinning: an exact version must be pinned at approval. No version is approved
now.

## 3. OCR candidates

| Option | License | Notes | Verdict |
| --- | --- | --- | --- |
| `tesseract.js` (WASM) | Apache-2.0 | must self-host language data, `cacheMethod:'none'`, no CDN | **Recommended candidate** |
| System Tesseract | Apache-2.0 | native binary, same sandbox | acceptable alternative |
| PaddleOCR / others | varies | extra runtime and models | not evaluated |
| Remote OCR (Document AI, Textract) | proprietary | ships content to a third party | **not approved for tenant documents**; requires privacy decision |

## 4. Sandbox contract (design, not implemented)

```
ParserSandbox.run({ bytes, mimeType, maxBytes, maxPages, timeoutMs, memoryLimitMb })
  -> { pages: [{ pageNumber, text, warnings }], quality } | { blocked, code }
```

Requirements:

- network namespace disabled (no DNS, no sockets) unless an approved remote OCR is explicitly bound;
- read-only root, no repository, no storage credentials, no tenant data;
- non-root, no capabilities, no shell, no child processes;
- cgroup CPU/memory/PID limits, wall-clock timeout, output cap, kill the whole process group;
- input only the validated bytes of one document over a pipe;
- output untrusted JSON re-validated by the parent (page numbers, duplicates, byte caps, hashes);
- empty environment except locale and bounded parser configuration;
- deterministic for the same bytes and pinned version.

## 5. Provider approval register

| Provider / runtime | Type | Approved? | Blocking condition |
| --- | --- | --- | --- |
| `pdfjs-dist` | local parser | **No** | version pin, license verification, sandbox, quality tests |
| Tesseract (self-hosted) | local OCR | **No** | same + language data packaging |
| Google Document AI | remote OCR | **No for tenant documents** | data-transfer approval, DPA, retention, per-tenant policy |
| NVIDIA LLM/vision/Riva | remote AI | **No for tenant documents** | provider policy, data classes, cost, budget |
| Anthropic | remote LLM | **No for tenant documents** | same |
| Real multicotizador | commercial API | **No** | no contract, no endpoint, no auth, no terms |
| Browser automation | local/remote | **No** | architecture only; no session, no credentials |
| External tools with credentials | provider | **No** | empty catalogue, SSRF gap, no approval |

## 6. Tests required before approval

- Synthetic PDFs: text, scanned, encrypted, malformed, huge page count,
  compressed bombs, embedded fonts without CMaps.
- Memory/CPU/time bounds and process-group kill.
- No network syscall succeeds in the sandbox.
- Output validation: fabricated page, duplicate page, oversized text.
- Determinism across runs.
- OCR quality on synthetic scans (not real customer documents).
- Cross-tenant: the sandbox receives no tenant identifier at all.

## 7. Update strategy

Pin exact versions, vendor all assets, record checksums, re-run the sandbox and
quality suite on upgrade, and keep the previous version until acceptance. No
automatic upgrade.

## 8. Verdict

**F. Parser, OCR and real adapters: BLOCKED BY INSUFFICIENT EVIDENCE.**
The honest adapters exist, the contract is defined, but no engine is approved,
no sandbox is implemented and no quality evidence on real forms exists.

---

## Phase 2.8F.5.0 update (2026-12-15)

The register is still a register: nothing below is approved or installed. Exact
candidates and their evidence were added:

| Runtime | Exact candidate | License | Evidence | Approved? |
| --- | --- | --- | --- | --- |
| PDF text parser | `pdfjs-dist@6.5.438` | Apache-2.0 | npm metadata + integrity, official PDF.js docs, OSV clean at query | **No** |
| OCR engine (recommended) | System Tesseract 5.5.0 + `spa`/`eng` data | Apache-2.0 | apt candidate, process-isolatable | **No** |
| OCR engine (fallback) | `tesseract.js@7.0.0` + core 7.0.0 + spa data 1.0.0 | Apache-2.0 / MIT data | npm metadata, official offline configuration docs, OSV clean | **No** |
| PDF rasterizer | `@napi-rs/canvas@1.2.1` (or Poppler `pdftoppm`) | MIT (Poppler GPL) | Tesseract cannot read PDF; PDF.js render API | **No** |
| Secret backend SDK | `@google-cloud/secret-manager@8.1.0` | Apache-2.0 | npm metadata, OSV clean, Node >=22 | **No** |

The sandbox contract is now specified in
`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md` with isolation tiers (child_process is
not isolation), a control matrix and one test per guarantee. The parser and OCR
documents record the exact conditions before installation. Verdict F remains
**BLOCKED BY INSUFFICIENT EVIDENCE** until the dependencies are explicitly
approved, installed, isolated and measured on synthetic documents.

## Phase 2.8F.5.1 update (2026-12-15)

- PDF parser: `pdfjs-dist@6.5.438` approved for the isolated native stage.
- `@napi-rs/canvas`: **approved for rasterization only** in F.5.2 (MIT,
  1.2.1), inside the sandbox.
- OCR engine (`tesseract`): **native Tesseract 5.5.0 contained in the document
  runtime** approved for F.5.2 after explicit owner authorization of the version
  deviation (5.5.5 is source-only upstream and not in this OS repository);
  `tessdata_fast` `spa`/`eng` pinned by commit and SHA-256. Still default-off and
  unavailable until the runtime is prepared and the gate enabled.
- Provider adapters: unchanged, none enabled.

F.5.2 evidence: `AI_LOCAL_OCR_IMPLEMENTATION.md`,
`AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md`, `AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.2_ACCEPTANCE.md`. No real document, tenant or provider was
used.

F.5.3 evidence: `AI_GCP_SECRET_MANAGER_ADAPTER_IMPLEMENTATION.md`,
`AI_SECRET_MANAGER_REFERENCE_AND_VERSION_SECURITY.md`,
`AI_GCP_SERVICE_IDENTITY_AND_IAM_RUNBOOK.md`,
`AI_SECRET_MANAGER_ADAPTER_SECURITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`. The GCP Secret Manager adapter does not
approve Google Document AI or remote OCR, and the parser/OCR sandbox still has
no credential access.

F.5.3.1 evidence: `NODE_RUNTIME_MODERNIZATION_REPORT.md`,
`AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md`. Node 22 was rejected for the OCR runtime;
Node 24.24.0 is pinned. The SDK version decision is **resolved** (8.1.0 exact).

## Phase 2.8F.5.4.0 — pending AI decisions (2026-12-15)

| Item | Recommendation | Approval / effective state |
| --- | --- | --- |
| First provider | OpenAI commercial API | **Pending explicit owner approval**, no integration/traffic |
| Exact model | `gpt-5.4-mini-2026-03-17` | Pending; no measured extraction quality |
| Secondary | Anthropic `claude-sonnet-5-5` | Pending, never automatic fallback |
| Transport | Specialized codec on existing controlled HTTPS gateway | Design only; no arbitrary HTTP client/SDK bypass |
| New dependency | **None** | No installation; installed historical SDKs unchanged |
| Credential | Exact tenant `openai/llm/api_key`, new closed extraction operation, versioned resolver lease | Design only; no secret/reference/IAM/grant created |
| Budget | Three dimensions, mandatory existing resource ledger | Not wired; policies/limits unapproved |
| Output | Existing closed fields, deterministic evidence and human confirmation | Existing fake boundary tested; real envelope/schema compilation pending |
| Real synthetic-only test | Separate approval with finite call/spend cap | **Not authorized** |
| Real-data transfer | Data-class/region/terms/retention/tenant approval | **Blocked**, D-RET open |

NVIDIA hosted and self-hosted alternatives were evaluated, not approved.
Deprecated GPT-4.1 mini and shut-down GPT-5 mini were excluded from a new
integration using current official documentation. All decisions A–L remain
pending in `AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.
**F.5.4.1 not started; commercial authorization blocked.**


## Phase 2.8F.5.4.1 update (2026-12-15)
LLM provider row: OpenAI Responses API, `gpt-5.4-mini-2026-03-17`, is the first
implemented adapter. Technical authorization does NOT include real-data
transfer, key creation, commercial enablement or real calls. Status: PENDING
for execution, privacy and commercial approval; local contract only.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
