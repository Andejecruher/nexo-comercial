# Phase 2.8F.5 Adapter Implementation Plan

**Current status (2026-12-15):** F.5.1 native PDF, F.5.2 local OCR and F.5.3 /
F.5.3.1 Secret Manager/runtime boundaries are implemented default-off.
**F.5.4.0 is design-only; F.5.4.1 has not started.** F.5.5/F.5.6 remain
unimplemented. Earlier checkpoint sections below retain their historical scope;
current implementation details override their original forecasts.

**Companions:** `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`,
`AI_PDF_PARSER_DEPENDENCY_APPROVAL.md`,
`AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md`,
`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`,
`AI_PROVIDER_ADAPTER_BUDGET_COVERAGE_MATRIX.md`,
`AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`.

---

## 1. Sequence and dependency justification

```
F.5.0 readiness + approvals
  ├─ F.5.1 isolated native PDF parser
  ├─ F.5.2 isolated local OCR          (needs F.5.1 rasterization)
  ├─ F.5.3 Secret Manager adapter      (independent of parser; needs IAM)
  ├─ F.5.4 authorized AI adapter       (needs F.5.3 + provider policy)
  ├─ F.5.5 authorized multicotizador   (needs F.5.3 + reconciliation evidence)
  └─ F.5.6 integration and acceptance  (needs all of the above)
```

The numerical order is kept because the dependencies agree with it:

- OCR needs a rasterizer, which is the parser runtime (F.5.1).
- AI and multicotizador adapters need credentials, so Secret Manager (F.5.3)
  precedes them.
- Multicotizador is an external effect: it must reuse the F.3/F.4 gateway and
  reconciliation, not a new path.
- F.5.6 integrates and accepts; it cannot start earlier.

Secret Manager could technically run in parallel with F.5.1; it is sequenced
after because it needs infrastructure (IAM, project) that is not available in
this environment, while F.5.1 can be developed and tested locally.

## 2. Cross-cutting rules

- Every gate stays default-off; every capability stays default-false; no grant.
- The unavailable adapters remain the production default until the replacing
  adapter is approved, tested and explicitly enabled.
- No real customer document; only synthetic fixtures.
- No provider call; fakes and local TLS/sentinel servers only.
- No new migration unless a durable record is genuinely required; additive,
  tenant-leading, never modifying an applied migration.
- No price, billing or tokenizer metering invented.
- The document sandbox gets bytes only: no tenant id, storage key, lease,
  attempt token or credential.

---

## 3. F.5.0 · Readiness and dependency approval (this checkpoint)

| Field | Content |
| --- | --- |
| Objective | Re-validate F.4, inventory the baseline, evaluate exact parser/OCR/Secret Manager candidates, define the isolation contract and the budget coverage, and produce a decision register. |
| Affected files | Six new documents (see §11); updates to ADR-009, the approval register, the F implementation plan, the provider security matrix, the rollout blockers, the dependency register, `TESTING.md`, `odd/tasks/multi-tenancy-phase-2.md`, `odd/acceptance-report.md`. No code, schema or migration. |
| Dependencies | F.4 tree. |
| Configuration changes | None. |
| Potential migrations | None. |
| Permissions | None created or granted. |
| Budget integration | Audit only; no policy. |
| Tests | Fresh targeted runs of the F.4 suites and the frontend suite/typecheck/build; no new test code. |
| Exclusions | Installing anything; implementing F.5.1; enabling a provider. |
| Acceptance criteria | Inventory matches the tree; exact candidate versions with integrity; isolation contract with a test per guarantee; budget matrix distinguishes available from effective; twelve decisions recorded as pending; verdicts emitted. |
| Blockers | Explicit approval of dependencies and sandbox; full PostgreSQL re-run for the F.4 gate. |

## 4. F.5.1 · Isolated native PDF parser

| Field | Content |
| --- | --- |
| Objective | Implement `NativePdfTextExtractor` with pinned `pdfjs-dist` inside the isolated runtime, and make the unavailable adapter replaceable by injection only. |
| Affected files | `backend/src/services/documents/sandbox/document-sandbox.supervisor.ts` (new), `document-parser-child.ts` (new entrypoint), `document-sandbox.protocol.ts` (new), `sandboxed-native-pdf.extractor.ts` (new), `backend/src/worker.ts` (injection), `backend/package.json` + lockfile (pinned dependency), `backend/Dockerfile` (parser runtime/assets), tests under `backend/src/__tests__/unit/documents/` and `postgres/` (sandbox/protocol only, no real DB in the child). |
| Dependencies | F.5.0 approval of `pdfjs-dist@6.5.438`; sandbox design accepted; Tier 1 `bwrap` or Tier 2 container. |
| Configuration changes | A default-off gate (reuse `TENANT_DOCUMENT_PROCESSING_ENABLED` + `DOCUMENT_PROCESSING_WORKER_ENABLED`); a new parser-adapter selection gate if a separate kill switch is wanted; asset paths as server config, never request input. |
| Potential migrations | None. |
| Permissions | Reuses the existing document permissions; no new permission or grant. |
| Budget integration | Reserve `document_pages` for the admitted page maximum before parse and settle by pages actually processed **if** the document budget wiring is approved. A local parse failure releases; it never becomes `uncertain`. If not wired, the parser stays gated off and RB-LIMITS stays open. |
| Tests | ISO-01..ISO-17 of the isolation design; synthetic PDF quality (text, mixed, encrypted refused, malformed, compressed bomb, oversized page tree); determinism; page/text caps; fenced settlement; no tenant id in the child. |
| Exclusions | OCR; object-stream relaxation without separate approval; real documents; network; AI. |
| Acceptance criteria | Text pages carry page numbers and methods; encrypted/malformed inputs are blocked, not empty successes; the child has no network/DB/secret access at the claimed tier; the unavailable adapter is still the default when the gate is off; no real document used. |
| Blockers | Dependency approval; sandbox runtime; quality evidence. |

## 5. F.5.2 · Isolated local OCR

| Field | Content |
| --- | --- |
| Objective | Implement `DocumentOcrAdapter` with a pinned local OCR engine in the same isolated runtime, used only for pages without sufficient native text. |
| Affected files | `sandboxed-document-ocr.adapter.ts` (new), OCR child invocation in the supervisor, `backend/Dockerfile` (OCR stage and traineddata with checksums), `backend/src/worker.ts` injection, tests under `unit/documents/` and `postgres/`. |
| Dependencies | F.5.1 rasterization; OCR dependency approval; language-data checksums. |
| Configuration changes | Default-off; language list fixed server-side (`spa+eng`); DPI/PSM fixed server-side. |
| Potential migrations | None. |
| Permissions | Reuses document permissions; no grant. |
| Budget integration | Same `document_pages` capacity hold as F.5.1; OCR pages count once, not twice. |
| Tests | OCR only on empty pages; native page never OCR-mixed; Spanish/English synthetic scans; timeout and process-group kill; no network; deterministic with pinned versions; all-empty → blocked. |
| Exclusions | Remote OCR; real documents; AI vision. |
| Acceptance criteria | Mixed PDF keeps per-page method; OCR failure does not fabricate text; the engine is killed at the deadline; no CDN/fetch path. |
| Blockers | OCR approval; rasterizer approval; quality evidence. |

## 6. F.5.3 · Secret Manager adapter

| Field | Content |
| --- | --- |
| Objective | Replace the unavailable GCP Secret Manager store with a real, least-privilege implementation behind the existing `SecretStore` port and registry. |
| Affected files | `backend/src/services/credentials/gcp-secret-manager.secret-store.ts`, `secret-store.registry.ts`, `backend/src/config/env.config.ts` (project/reference policy, no values), `backend/package.json` + lockfile (`@google-cloud/secret-manager@8.1.0`), tests under `unit/credentials/` and a gated integration test. |
| Dependencies | F.5.0 SDK approval; IAM and workload identity (`RB-IDENTITY`); an approved project and reference naming policy. |
| Configuration changes | Server-only project id and reference prefix; no secret value in env; ADC locally, Workload Identity in deployment. |
| Potential migrations | None expected; `ProviderCredentialReference` already stores the logical reference and version. |
| Permissions | Runtime identity: `secretmanager.versions.access` (and `versions.get` for describe) on specific secrets. No list/create/destroy. No tenant grant. |
| Budget integration | None (credential resolution is not a budgeted operation). |
| Tests | Fake store for unit/PG; injected client for error mapping (NOT_FOUND, PERMISSION_DENIED, FAILED_PRECONDITION, DEADLINE_EXCEEDED, UNAVAILABLE); negative IAM test in a non-prod project; no real tenant secret. |
| Exclusions | Provisioning secrets; granting IAM; migrating legacy line ciphertext; reading real secrets. |
| Acceptance criteria | The adapter fails closed without ADC/IAM; never falls back to env; version pinned; errors bounded and value-free; registry has no automatic fake selection. |
| Blockers | `RB-IDENTITY`; project/IAM authorization. |

## 7. F.5.4 · Authorized AI provider adapter

| Field | Content |
| --- | --- |
| Objective | Make one approved LLM adapter use the credential, catalogue, budget, ledger, gateway, transport, validation and privacy boundaries instead of `process.env` keys. |
| Affected files | `backend/src/ai/providers/*` (credential source), `backend/src/services/ai/ai-execution-worker.ts`, `backend/src/services/external/external-operation.catalog.ts` (enable one operation only with a destination/schema), `backend/src/services/credentials/*` wiring, tests. |
| Dependencies | F.5.3; provider approval; data-transfer policy; closed output schema. |
| Configuration changes | Provider policy record; default-off gate; no model-selected endpoint. |
| Potential migrations | Only if a durable provider-policy record is required; additive and tenant-leading, in this subcheckpoint only. |
| Permissions | Any new provider-policy permission must be catalogue-only with zero grants. |
| Budget integration | Reserve `input_tokens`/`output_tokens` (or provider-declared units) before the call; settle from validated usage; timeout → `uncertain` and reconcile with evidence. |
| Tests | Hostile model output cannot choose endpoint/headers/credential; budget denied before call; timeout retains hold; replay does not double-charge; privacy sentinel not sent; cross-tenant credential denial. |
| Exclusions | Enabling a provider for tenants; real customer data; model selection by tenants. |
| Acceptance criteria | One provider policy approved; no direct env key on the path; budget and ledger operate; uncertain is reconcilable; all gates default-off. |
| Blockers | Provider and privacy approval; `D-RET`; `RB-IDENTITY`; `D-REC` for uncertain resolution. |

## 8. F.5.5 · Authorized multicotizador adapter

| Field | Content |
| --- | --- |
| Objective | Replace `FakeQuotationAdapter` with a real adapter only after a provider contract exists, reusing the quotation port and the external-effect boundary. |
| Affected files | `backend/src/services/quotations/quotation-adapter.*` (new adapter), `quotation.service.ts` (credential/budget/transport injection), tests. |
| Dependencies | F.5.3; F.5.4 patterns; a real provider contract (§10 of the readiness acceptance); reconciliation evidence. |
| Configuration changes | Endpoint/operation in the closed catalogue; credential reference; default-off gate. |
| Potential migrations | None expected; quote case rows already exist. |
| Permissions | Existing quotation permissions; no new grant. |
| Budget integration | Reserve `quotation_requests` per request; settle by accepted response; timeout → `uncertain`; no automatic retry. |
| Tests | Contract fixtures from the provider; idempotent replay; unknown status → uncertain; no browser; cross-tenant isolation. |
| Exclusions | Browser automation; inventing endpoints; real insurer calls before approval. |
| Acceptance criteria | The adapter never claims exactly-once; every response has a durable receipt; uncertain is reconcilable; the fake remains the default. |
| Blockers | No contract, no endpoint, no auth, no terms. |

## 9. F.5.6 · Integration and acceptance

| Field | Content |
| --- | --- |
| Objective | Integrate the approved adapters, run the full regression and adversarial matrices, and emit final verdicts without enabling tenants. |
| Affected files | Worker wiring, acceptance documents, test matrices; no new feature. |
| Dependencies | F.5.1–F.5.5. |
| Configuration changes | None beyond the per-adapter gates (still off by default). |
| Potential migrations | None. |
| Permissions | None. |
| Budget integration | Verify every enabled consumer reserves; verify no bypass path remains. |
| Tests | Full backend unit and PostgreSQL suites, frontend suite/typecheck/build, migration fresh+upgrade, budget coverage matrix re-check, sandbox matrix, cross-tenant adversarial tests. |
| Exclusions | Commercial enablement; tenant grants. |
| Acceptance criteria | No open Critical/High without an explicit condition; coverage matrix has no unaccepted bypass; evidence levels honest; commercial verdict may remain blocked. |
| Blockers | `D-REVIEW`, `D-RET`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`. |

## 10. What this checkpoint does not do

- It does not install `pdfjs-dist`, Tesseract, `@napi-rs/canvas` or
  `@google-cloud/secret-manager`.
- It does not implement the sandbox, the adapters or any provider.
- It does not add a migration, permission, capability or grant.
- It does not enable a tenant, bot, workflow, tool or provider.

## 11. Deliverables of F.5.0

| Document | Purpose |
| --- | --- |
| `AI_PHASE_2.8F.5_ADAPTER_IMPLEMENTATION_PLAN.md` | This plan. |
| `AI_PDF_PARSER_DEPENDENCY_APPROVAL.md` | Exact parser candidate and conditions. |
| `AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md` | Exact OCR candidates and conditions. |
| `AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md` | Sandbox contract, tiers, controls and tests. |
| `AI_PROVIDER_ADAPTER_BUDGET_COVERAGE_MATRIX.md` | Consumer coverage and provider reconciliation matrix. |
| `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md` | Inventory, validation gate, decisions A–L and verdicts. |

## Phase 2.8F.5.1 progress (2026-12-15)

- Native PDF adapter: **implemented** (`SandboxedNativePdfExtractor`) behind
  `DOCUMENT_NATIVE_PDF_SANDBOX_ENABLED=false`, with the unavailable adapter as
  the default.
- Dependency: `pdfjs-dist@6.5.438` installed exactly; `@napi-rs/canvas` not
  authorized/used (rendering is F.5.2).
- Budget: `document_pages` reservation enforced around every real parser run.
- OCR/Tesseract: not started; deferred to F.5.2.
- Remaining for F.5.2: OCR adapter, rasterization, object-stream decision,
  productive container runtime.

## Phase 2.8F.5.2 progress (2026-12-15)

- OCR adapter: **implemented** (`SandboxedDocumentOcrAdapter`) behind
  `DOCUMENT_LOCAL_OCR_ENABLED=false`, with `UnavailableDocumentOcrAdapter` as
  the default.
- Rasterization: PDF.js render into `@napi-rs/canvas@1.2.1` inside the sandbox.
- Engine: contained native Tesseract `5.5.0` (authorized deviation from 5.5.5)
  with `tessdata_fast` `spa`/`eng` pinned by revision and SHA-256.
- Budget: separate `document.ocr` operation on `document_pages`; migration 106
  widens two CHECKs only.
- Object streams: still blocked (no relaxation approved).
- Tier 2: not deployed; the production container remains a requirement.
- Full evidence and verdicts: `AI_PHASE_2.8F.5.2_ACCEPTANCE.md`.

## Phase 2.8F.5.3 progress (2026-12-15)

- GCP Secret Manager adapter: **implemented** against an injectable SDK
  boundary (`GcpSecretManagerSecretStore`), behind
  `GCP_SECRET_MANAGER_ENABLED=false`; with no gate/config/client it stays
  unavailable.
- Dependency: `@google-cloud/secret-manager@8.1.0` was validated but **not
  installed** (Node `>=22` vs `node:20-alpine`); exact alternative `6.3.0`
  awaits authorization.
- References: closed grammar `gcp-sm:<project>:<namespace>:<provider>:<purpose>:<secret>`
  with exact numeric version; resource names built server-side.
- Integrity: CRC32C, strict UTF-8, size and control-character bounds.
- Tests: 56 unit + 6 real-PostgreSQL tests with an injected client; no GCP
  call.
- IAM/identity: candidate runbook only; no identity exists. `RB-IDENTITY`
  remains open.
- Remaining for F.5.4: SDK version authorization, provider selection, data
  transfer policy, closed output schema, budget wiring.

## Phase 2.8F.5.3.1 progress (2026-12-15)

- Runtime: Node 20 (EOL) → evaluated Node 22.24.0 (rejected: OCR WASM OOM) →
  **Node 24.24.0 LTS pinned** by tag + digest in both Dockerfiles, CI and
  `.nvmrc`.
- SDK: `@google-cloud/secret-manager@8.1.0` installed exactly; two scoped
  transitive pins respect the pnpm release-age policy.
- Contract: real SDK against a local gRPC transport (5 tests) proves one
  attempt with `retry:null`, deadline, payload/CRC and metadata reads.
- Docker: backend API and worker start/stop cleanly; frontend serves HTTP 200.
- Still open: GCP IAM/identity, provider selection, data policy, F.5.4.

## Phase 2.8F.5.4.0 progress (2026-12-15)

- Provider/model recommendation: OpenAI `gpt-5.4-mini-2026-03-17`;
  Anthropic `claude-sonnet-5-5` secondary. **Both pending owner approval**.
- First consumer: structured extraction, not generic ProviderFactory/agents.
  Text-only minimized schema input, deterministic output/evidence, no tools.
- New dependency recommendation: **none**; specialized operation codec on the
  existing controlled HTTPS gateway/transport.
- Required gaps: extraction effect kind/ownership, tenant-only credential
  operation, three-dimensional budget and actual meter, stable replay, receipt/
  cancellation, atomic settlement/checkpoint and remote-timeout containment.
- Future additive migration work is expected; no schema or migration changed
  here. No approval/grant/capability/data transfer is implied.
- Fresh targeted validation: **15 suites, 295/295**, Node 24.24.0; full
  F.5.3.1 regression reused explicitly as historical evidence.
- §7's original generic AI-adapter forecast is refined by
  `AI_PHASE_2.8F.5.4_IMPLEMENTATION_PLAN.md`: .1 authorized boundary, .2
  fields/evidence, .3 bounded AI consumer, .4 security/acceptance.
- Decisions A–L and verdicts: `AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.
  **F.5.4.1 NOT STARTED; commercial authorization remains blocked.**

