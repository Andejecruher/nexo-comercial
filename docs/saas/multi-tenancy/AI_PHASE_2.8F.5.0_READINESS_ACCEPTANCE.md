# Phase 2.8F.5.0 Readiness Acceptance

**Scope:** readiness and dependency-approval gate after Phase 2.8F.4. No
functional provider implementation was started, no dependency was installed and
no migration was created.

**Repository:** `Andejecruher/nexo-comercial`, branch `develop`, HEAD
`d8bc1b2` (no commit, push, merge, reset, rebase or deploy was made).

**Last applied migration:** `00000000000105_external_effect_reconciliation_and_human_approvals`.

---

## 1. Baseline inventory (measured in this working tree)

| Item | Effective value | Method |
| --- | --- | --- |
| Prisma models | **111** | `grep -c '^model ' backend/prisma/schema.prisma` |
| Prisma enums | **82** | `grep -c '^enum ' backend/prisma/schema.prisma` |
| Migration directories | **106** (init 00 … 105) | `ls -d backend/prisma/migrations/*/` |
| Last migration | 105 | directory listing |
| Tenant capability keys | **14** | closed catalogue in `tenant-capability.catalog.ts` |
| Catalogued `tenant.*` permission slugs | **35** unique across migrations | `grep` over migration SQL |
| `_ENABLED` environment keys | **26** (18 default false, 8 default true) | `env.config.ts` |
| Tenant external-effect routes | **13** (the F.4 report said 11) | `tenant-external-effects.routes.ts` |
| Tracked modified files | 78 | `git diff --name-only` |
| Untracked files | 219 | `git ls-files --others --exclude-standard` |
| Branch | `develop` | `git branch --show-current` |

The working tree contains a large uncommitted 2.8E/2.8F change set. It was
preserved; nothing was reverted, stashed or committed.

### 1.1 Gates (default values)

Default **false** in `env.config.ts` (operational/security enablement):

`EXTERNAL_EFFECTS_ENABLED`, `EXTERNAL_EFFECT_RECONCILIATION_ENABLED`,
`EXTERNAL_OPERATION_APPROVALS_ENABLED`, `TENANT_DOCUMENT_PROCESSING_ENABLED`,
`DOCUMENT_PROCESSING_WORKER_ENABLED`, `TENANT_STRUCTURED_EXTRACTION_ENABLED`,
`STRUCTURED_EXTRACTION_WORKER_ENABLED`, `TENANT_QUOTATION_CASES_ENABLED`,
`QUOTATION_SIMULATED_ADAPTER_ENABLED`, `QUOTATION_REQUEST_WORKER_ENABLED`,
`TENANT_OUTBOUND_MESSAGING_ENABLED`, `TENANT_PRIVATE_AI_EXECUTION_ENABLED`,
`TENANT_WORKFLOW_EXECUTION_ENABLED`, `WORKFLOW_EXECUTION_WORKER_ENABLED`,
`AI_EXECUTION_WORKER_ENABLED`, `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED`,
`PUBLIC_TENANT_REGISTRATION_ENABLED`, `SOCKETIO_PUBSUB_ADAPTER_ENABLED`.

Pre-existing infrastructure switches that default to **true** (`WS_ENABLED`,
`WORKERS_ENABLED`, polling, realtime durable/immediate, inbound eager
ingestion, `MULTIMODAL_TEST_ENABLED`) are not commercial enablement of a
tenant; they are not changed by this checkpoint.

### 1.2 Capabilities

All 14 capability keys exist in a closed catalogue and every snapshot field
defaults to `false`. `provider_reconciliation` and `human_approval` are absent
for every tenant unless explicitly inserted, and no role receives a grant.
No capability was enabled.

### 1.3 Permissions and grants

- The four F.4 permissions are catalogued: `tenant.tools.external.read`,
  `request`, `approve`, `reconcile` (plus the pre-existing `execute`).
- Migrations 104 and 105 contain **no** `INSERT INTO role_permissions` and no
  Owner grant. The F.4 permissions are granted to no role.
- This is a statement about the new permissions, not a global claim that every
  historical permission has no grant.

### 1.4 Discrepancies found

| Finding | Evidence | Effect |
| --- | --- | --- |
| 13 routes, not 11, under `/tenant/external-effects` | route file lines 51–89 | The F.4 report count is stale. No security effect: the extra routes are read/request/approve/reconcile, never `execute`. |
| LLM adapters still read provider keys from environment (`env.ANTHROPIC_API_KEY`, `env.NVIDIA_API_KEY`) | `anthropic.provider.ts:143`, `openai.provider.ts:181`, `nvidia.service.ts:98` | The 2.8F.1 credential boundary has **no production consumer**. Recorded as a gap in §8; it does not grant authority. |
| `ResourceBudgetService` has only two non-test importers | `external-effect.gateway.ts`, `external-effect-reconciliation.service.ts` | Budget coverage is incomplete (see the matrix). |
| `@anthropic-ai/sdk` is dynamically imported but not a declared dependency | `anthropic.provider.ts` | The Anthropic adapter is effectively unavailable in this repository. |
| Two handoff document names do not exist | `AI_RECONCILIATION_BUDGET_SETTLEMENT.md`, `AI_APPROVAL_BINDING_AND_EXECUTION_BOUNDARY.md` | Effective documents: `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md`, `AI_USAGE_RESERVATION_AND_SETTLEMENT.md`, `AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`, `AI_HUMAN_APPROVAL_EXECUTION_BINDING.md`. |

---

## 2. Validation gate of Phase 2.8F.4 (fresh evidence)

No historical number is presented as new. Runs below were executed in this
checkpoint on this tree (Node 24.22.3, disposable PostgreSQL).

| # | Item | Evidence | Verdict |
| --- | --- | --- | --- |
| 1 | Fresh full suite | Backend unit: **234 suites passed, 2 skipped; 2414 tests passed, 3 skipped, 0 failed** (55 s). Full PostgreSQL: **95 suites passed; 1128 passed, 1 skipped** | PASS |
| 2 | Real 104 → 105 upgrade | `external-effect-reconciliation-upgrade.postgres.test.ts`: **1/1 passed**; preserves the uncertain binding, adds the surfaces, no grants | PASS |
| 3 | Permission inventory without grants | §1.3: four permissions, no `role_permissions` insert in 104/105 | PASS |
| 4 | Gates default-off | §1.1: all F.2–F.4 gates default false | PASS |
| 5 | Approval integrity | PostgreSQL suite: exact request hash, wrong binding, expiry, self-approval | PASS |
| 6 | Single consumption of an approval | PostgreSQL suite: consumed only by the matching dispatched binding | PASS |
| 7 | Concurrent reconciliation | PostgreSQL suite: double decision from independent connections → exactly one settlement | PASS |
| 8 | Crash injection with SIGKILL | PostgreSQL suite: child killed mid-transaction → no committed state, then reconciles | PASS |
| 9 | Budget settlement | PostgreSQL suite: settled only through a decisive reconciliation; released only with non-execution evidence | PASS |
| 10 | No resend of `uncertain` | PostgreSQL suite: non-decisive outcome keeps the reservation uncertain; gateway replay tests | PASS |

Additional fresh runs: F.4 unit suite **17/17**; F.4 PostgreSQL suite **19/19**;
F.3 boundary + F.2 budget PostgreSQL regression **38/38**; backend
`typecheck` and `typecheck:test` pass; frontend **111 files / 674 tests**
pass, frontend typecheck and build pass.

### 2.1 Full PostgreSQL suite

Run in this checkpoint with `npm run test:postgres` on the disposable database
harness (one database created, all 106 migrations applied, dropped at the end):

```
Test Suites: 95 passed, 95 total
Tests:       1 skipped, 1128 passed, 1129 total
```

### 2.2 Full PostgreSQL result

**PASS (fresh, 2026-12-15):** 95/95 suites, 1128 passed, 1 skipped, exit 0. The
count is one higher than the F.4 report because the multiprocess crash test
added after that run is now included. No shared database was migrated.

### 2.3 Trigger scenarios for migration 105

The question is whether any path can release or settle an `uncertain`
reservation improperly.

| Scenario | Physical control | Executed test |
| --- | --- | --- |
| Settlement does not exist | `prevent_usage_reservation_identity_mutation`: `uncertain → settled/released` requires a matching decided settlement | **yes** — "forbids resolving an uncertain reservation without a settlement" |
| Settlement not committed | deferred `assert_reconciliation_settlement_committed` checks the reservation reflects the settlement at commit | commit-time path exercised by settlement tests; no dedicated negative test |
| Settlement of another tenant | scope trigger requires `r.tenant_id = NEW.tenant_id` and reservation tenant | **yes** — cross-tenant SQL rejection |
| Settlement of another effect, same tenant | settlement reservation must be linked to `r.binding_id` in `external_effect_budget_bindings` | predicate inspected; no dedicated negative test |
| Settlement of another attempt | the linked reservation identity includes attempt ordinal and the binding attempt; unique link | predicate inspected; no dedicated negative test |
| Incompatible budget unit | 104 link trigger compares reservation unit and binding/operation; budget service validates | **yes** in the external-effect boundary suite |
| Unconfirmed quantity | CHECK: `settled` requires `confirmed_quantity IS NOT NULL`; commit trigger compares `settled_quantity` | **yes** at the table constraint level |
| Reconciliation without a sufficient decision | policy accepts only decisive outcomes; trigger requires `status = decided` and matching outcome | **yes** — non-decisive outcome keeps uncertain |

No inspected or executed case allows an `uncertain` reservation to be released
or settled without a committed, same-tenant, same-binding, same-attempt,
matching-outcome decision. Four scenarios are enforced by inspected trigger
predicates without a dedicated negative test; that is recorded as a test gap,
not as a guarantee proven by execution.

---

## 3. Budget audit

Full matrix: `AI_PROVIDER_ADAPTER_BUDGET_COVERAGE_MATRIX.md`.

Summary: 7 consumers audited; **1 wired** to the resource ledger (external
tools) and **0 enforced** (no tenant policy; all 11 operations blocked).
AI execution, document processing, structured extraction, OCR, quotation
requests and outbox can perform work without a ledger hold if their default-off
gates are enabled with a real adapter. They must not be enabled. RB-LIMITS stays
open.

## 4. Parser, OCR and isolation

- Parser candidate: `pdfjs-dist@6.5.438` (Apache-2.0, Node `>=22.13 || >=24`,
  OSV clean at query time). Not approved, not installed.
- OCR candidate: system Tesseract 5.5.0 (recommended) or `tesseract.js@7.0.0`.
  Neither installed or approved.
- Rasterization: Tesseract cannot read PDF; PDF.js rendering needs a canvas
  (`@napi-rs/canvas@1.2.1`, MIT) or Poppler `pdftoppm`. Decision pending.
- Isolation design: process/container, non-root, cgroup CPU/memory/PIDs,
  read-only root, tmpfs, no network, no credentials, no `DATABASE_URL`, empty
  env, effective timeout, process-group kill, bounded I/O, cleanup, recovery,
  with one test per guarantee. `child_process` alone is explicitly not claimed
  as isolation. Details: `AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`.

## 5. Integration with `DocumentProcessingJob`

The worker keeps ownership of tenant/attachment/source hash/extractor version/
page evidence/deadline/attempt token/immutable result/fenced settlement. Only the
injected adapters change:

```
nativeExtractor: approved ? SandboxedNativePdfExtractor : UnavailableNativePdfExtractor
ocrAdapter:      approved ? SandboxedDocumentOcrAdapter  : UnavailableDocumentOcrAdapter
```

The adapter receives bytes, MIME, page numbers, timeout and abort signal only.
It never receives a tenant id, attachment id, storage key, lease, attempt token,
permission set or credential. No `AiRun` is fabricated and no document is copied
into another aggregate.

## 6. Document budget units

- Operation: `document.process`; unit: `document_pages` (both already in the
  closed catalogue).
- Recommended: reserve the maximum authorized pages for the admitted job, then
  settle by pages effectively processed and release the rest on block/failure.
- A local parser/OCR failure **releases**; it never becomes `uncertain`.
  `uncertain` is for external effects whose side effect may exist.
- This is local capacity accounting, not external economic consumption. No
  price is invented. Synthetic documents in tests are not commercial usage.
- No unit is added. If the hold is not wired, the parser stays gated off and
  RB-LIMITS stays open.

## 7. Secret Manager readiness

| Field | Effective value |
| --- | --- |
| Candidate SDK | `@google-cloud/secret-manager@8.1.0` (Apache-2.0, Node `>=22`, integrity recorded) |
| Transitive dependency | `google-gax ^6.5.0` |
| Existing GCP dependencies | `@google-cloud/pubsub`, `@google-cloud/storage`, `@google-cloud/tasks`, `google-auth-library`, `@googleapis/drive` |
| Known vulnerabilities | OSV: none returned for 8.1.0 at query time |
| Authentication | Application Default Credentials: local `gcloud auth application-default login`; deployed Workload Identity (GKE/Cloud Run service account) |
| Minimum runtime permission | `secretmanager.versions.access` on the specific secret; `secretmanager.versions.get` for metadata. No list/create/destroy. |
| Version access | Numeric version pinned in `ProviderCredentialReference`; `latest` is never used for a durable operation |
| Timeout | Per-RPC deadline (bounded, e.g. 2 s) plus the lease TTL |
| Errors | Map `NOT_FOUND`, `PERMISSION_DENIED`, `FAILED_PRECONDITION` (disabled), `DEADLINE_EXCEEDED`, `UNAVAILABLE`, `INVALID_ARGUMENT` to the bounded port errors; retry only on transient |
| Revocation | Disable/destroy the version; the resolver reads the active version from PostgreSQL on every call; short cache TTL + epoch; an in-flight lease is not retroactively undone |
| Redaction | Never log or DTO the payload; audit stores reference/version only; physical memory zeroization is not claimed |
| Testing | `FakeSecretStore` for unit/PG; injected client for error mapping; gated integration test with a synthetic secret in a non-prod project; negative IAM test with a second identity |

The adapter stays `available=false` until authorized. No IAM is provisioned and
no real secret is read.

## 8. AI provider inventory and boundary compatibility

| Adapter | Credential source | Endpoint | Structured outputs | Result validation | Token usage | Timeout / abort | Uncertain | Reconciliation | Privacy policy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `AnthropicProvider` | `env.ANTHROPIC_API_KEY` | Anthropic SDK (dynamic import; **SDK not installed**) | tool schema only | caller | normalized from provider usage | SDK request options; not proven | not modelled | none | no provider policy |
| `OpenAIProvider` | `env.NVIDIA_API_KEY` | fixed NVIDIA base URL | tool calls | caller | normalized | not proven | not modelled | none | no provider policy |
| `NvidiaService` | `env.NVIDIA_API_KEY` | NVIDIA API | no | caller | provider usage | configured timeout | not modelled | none | no provider policy |
| `GoogleDocumentAiOcrProvider` | GCP ADC | remote Document AI | n/a | caller | n/a | provider client | not modelled | none | not approved for tenant documents |
| `UnavailableStructuredExtractionProvider` | none | none | n/a | n/a | n/a | n/a | n/a | n/a | n/a |

Minimal changes needed for a real authorized provider (not done): credential
lease from `CredentialResolver`; operation from the closed catalogue; budget
reserve/settle; ledger; secure transport; closed output schema validation;
bounded timeout mapped to `uncertain`; reconciliation evidence; approved
privacy policy. No provider is selected.

## 9. Multicotizador: missing requirements

The fake adapter proves the port, not a provider contract. Before implementation
the provider must supply:

1. **Authorized interface** (API base URL, environment, versioning) or an
   explicitly authorized alternative.
2. **Authentication** scheme, credential owner, rotation and scopes.
3. **Catalogues**: insurer/product/coverage codes, currency, effective dates.
4. **Mandatory fields** and their schema, with field-level evidence.
5. **Request schema** and version.
6. **Response schema**: options, premiums, currency, validity, exclusions, quote id.
7. **Idempotency**: key support, replay semantics, duplicate window.
8. **Status query** by quote id, for uncertain resolution.
9. **Timeout** expectations (p95/max) and provider timeout behavior.
10. **Error taxonomy** mapped to `rejected` / `uncertain` / retryable.
11. **Evidence**: receipt/id, signed response, digest, retention.
12. **Privacy**: data classes, DPA, region, training use, deletion.
13. **Terms of use**: automation allowed, rate limits, resale, liability.

Browser automation remains blocked. No endpoint or contract is invented.

## 10. Reconciliation per provider

Included in `AI_PROVIDER_ADAPTER_BUDGET_COVERAGE_MATRIX.md` §5. No provider is
assumed covered by the new reconciliation domain; `D-REC` remains open.

## 11. Implementation plan

`AI_PHASE_2.8F.5_ADAPTER_IMPLEMENTATION_PLAN.md` defines F.5.0–F.5.6 with
objective, files, dependencies, configuration, migrations, permissions, budget,
tests, exclusions, acceptance and blockers.

---

## 12. Approval register (all decisions pending)

No decision is approved without explicit authorization from the project owner.

| ID | Decision | Alternatives | Recommendation | Evidence | Risks | Consequences | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | PDF parser and version | `pdfjs-dist@6.5.438`; `5.7.284`; Poppler `pdftotext`; MuPDF | **`pdfjs-dist@6.5.438`**, pinned with integrity | npm metadata, official PDF.js docs via Context7, OSV clean at query, Apache-2.0, Node 24 | 37 MB assets; parser memory bugs; object streams currently blocked | Enables F.5.1 only inside the sandbox; no default change | **PENDING** |
| B | OCR engine and version | System Tesseract 5.5.0; `tesseract.js@7.0.0`; remote OCR | **System Tesseract 5.5.0** + pinned `spa`/`eng` data | apt candidate; Apache-2.0; process isolation; WASM core is 45 MB and pulls `node-fetch` | native CVEs; language-data drift; OCR quality | Enables F.5.2 only with the sandbox; remote OCR stays forbidden | **PENDING** |
| C | Rasterization dependency | `@napi-rs/canvas@1.2.1`; Poppler `pdftoppm`; `sharp` (libvips) | **`@napi-rs/canvas@1.2.1`** when PDF.js renders; `pdftoppm` only if GPL is accepted | Tesseract cannot read PDF; PDF.js render API; MIT license; OSV clean | native canvas bugs; DPI memory; GPL if Poppler | Adds one native renderer to the sandbox image | **PENDING** |
| D | Isolation strategy | child_process only; `bwrap`/namespace; container; gVisor | **Container (Tier 2) in production; `bwrap` (Tier 1) for dev/CI; never child_process alone** | `bwrap`, `unshare`, `prlimit`, cgroup v2 verified in this host; design §4–§6 | container misconfiguration; dev/prod drift | Requires deployment work; F.5.1 tests can run locally at Tier 1 | **PENDING** |
| E | Secret Manager SDK | `@google-cloud/secret-manager@8.1.0`; Vault; DB-only; env | **`@google-cloud/secret-manager@8.1.0`** behind the existing port | npm metadata, OSV clean, existing GCP stack | IAM misconfiguration; lock-in | Enables F.5.3 after IAM; unavailable until then | **PENDING** |
| F | Service identities | one app identity; per-workload | **Per-workload least privilege** (parser gets bytes only) | `AI_SERVICE_IDENTITY_REQUIREMENTS.md`; no IAM exists | operational overhead; misbound roles | RB-IDENTITY remains open until deployed and reviewed | **PENDING** |
| G | AI provider | NVIDIA; Anthropic; other; none | **None until a provider policy is approved** | Inventory §8; no privacy policy | data transfer; cost; lock-in | F.5.4 cannot start without it | **PENDING** |
| H | Data-transfer policy | per provider; blanket; none | **Per-provider policy record, no training, deletion mechanism required** | `AI_PROVIDER_DATA_PRIVACY_AND_EGRESS_DESIGN.md` | personal data exposure; legal exposure | No provider handles tenant documents until approved; `D-RET` open | **PENDING** |
| I | Budget units | reuse `document_pages`; add new units; no budget | **Reuse `document_pages` for parser/OCR; add nothing** | Closed catalogue already has `document.process`/`document_pages`; coverage matrix | capacity hold mistaken for price; bypass if unwired | Parser/OCR must be wired or gated off; RB-LIMITS open | **PENDING** |
| J | Multicotizador | real API; browser automation; keep fake | **Real API only after the contract in §9; browser blocked** | `AI_QUOTATION_ADAPTER_CONTRACT.md`; no contract exists | fragility; ToS; data transfer | F.5.5 blocked until the provider supplies the contract | **PENDING** |
| K | Reconciliation per operation | universal retry; evidence-based; compensation | **Evidence-based per operation, human, audited; no auto-retry** | F.4 policies cover 11 operations; provider evidence unknown | laundering an uncertain effect | D-REC stays open until provider evidence exists | **PENDING** |
| L | Retention | per data class; indefinite | **Per data class, legal approval required** | `D-RET` open | legal exposure; storage growth | No real document until approved | **PENDING** |

---

## 13. Verdicts

Legend: **APPROVED** · **APPROVED AS DESIGN** · **APPROVED WITH EXPLICIT
CONDITIONS** · **CHANGES REQUIRED** · **BLOCKED BY INSUFFICIENT EVIDENCE**.

| # | Axis | Verdict |
| --- | --- | --- |
| A | Validation gate of F.4 | **APPROVED WITH EXPLICIT CONDITIONS** — full unit (2414 passed), full PostgreSQL (95/95 suites, 1128 passed, 1 skipped), targeted F.4 suites, 104→105 upgrade, frontend suite/typecheck/build and typechecks pass; the condition is a dedicated negative test for the four trigger scenarios listed in §2.3. |
| B | Effective budget coverage | **CHANGES REQUIRED** — 6 of 7 consumers can bypass the ledger; only the external gateway is wired, and no operation is enabled. |
| C | Technical parser selection | **APPROVED WITH EXPLICIT CONDITIONS** — `pdfjs-dist@6.5.438` as candidate; not installed; sandbox and quality tests required. |
| D | Technical OCR selection | **APPROVED WITH EXPLICIT CONDITIONS** — system Tesseract 5.5.0 recommended; not installed; rasterizer and quality tests required. |
| E | Isolation design | **APPROVED AS DESIGN** — tiers, controls and tests defined; no sandbox is implemented and Tier 0 is not isolation. |
| F | Secret Manager readiness | **APPROVED WITH EXPLICIT CONDITIONS** — SDK candidate and permission model defined; IAM/identity/provisioning absent, so the adapter stays unavailable. |
| G | AI provider readiness | **BLOCKED BY INSUFFICIENT EVIDENCE** — no provider approved; adapters use env keys and are outside the credential/budget boundary. |
| H | Multicotizador readiness | **BLOCKED BY INSUFFICIENT EVIDENCE** — no contract, endpoint, auth or terms. |
| I | Readiness for F.5.1 | **APPROVED WITH EXPLICIT CONDITIONS** — design and exact dependency are ready; implementation may start only after explicit approval, installation authorization and sandbox acceptance. It is not started. |
| J | Commercial authorization | **BLOCKED BY INSUFFICIENT EVIDENCE** — `D-REVIEW`, `D-RET`, `D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY` remain open. |

## 14. Non-claims

- No parser, OCR engine, sandbox, provider or multicotizador is implemented.
- No dependency was installed.
- No IAM is productive; no provider is available.
- No structural security is claimed from an empty OSV result.
- No tenant, bot, agent, workflow, tool, capability or grant was enabled.
- No real customer document, secret or provider was used.
- No commercial authorization is implied by any technical verdict.
