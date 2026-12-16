# ADR-009: Provider credentials, resource budgets and the external-effects boundary (proposed)

- **Status:** **Partially accepted**, with implementation updates through
  F.5.3.1 and a **design-only F.5.4.0 recommendation** below. The credential
  reference/ownership/resolution/versioning boundary (2.8F.1), versioned
  budgets, reservations and usage ledger (2.8F.2) and the closed external
  operation catalogue, durable effect binding, controlled HTTPS/SSRF boundary
  and fencing (2.8F.3) are implemented as default-off boundaries. The
  remaining decisions (productive secret backend, tenant self-administration,
  real providers/adapters, reconciliation, human approval, parser/OCR, rollout)
  remain **Proposed**. No provider is enabled, no secret is migrated and no IAM
  is provisioned.
- **Date:** 2026-12-14
- **Phase:** 2.8F.0 (audit and architecture) / 2.8F.1 (credential boundary)
- **Context:** ADR-001 (tenant RBAC), ADR-002 (capabilities), ADR-003
  (PostgreSQL coordination), ADR-004 (invalidation), ADR-005 (AI configuration
  ownership), ADR-006 (AI principal), ADR-007 (bounded workflow engine),
  ADR-008 (conversational and document architecture).
- **Supersedes:** none.
- **Related:** `AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md`,
  `AI_PROVIDER_CREDENTIAL_MANAGEMENT_DESIGN.md`,
  `AI_PROVIDER_IDENTITY_AND_SECRET_BOUNDARY.md`,
  `AI_QUOTAS_BUDGETS_AND_USAGE_LEDGER_DESIGN.md`,
  `AI_EXTERNAL_TOOL_EXECUTION_BOUNDARY_DESIGN.md`,
  `AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`,
  `AI_PROVIDER_DATA_PRIVACY_AND_EGRESS_DESIGN.md`,
  `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md`.

## Historical context at F.0

Nexo Comercial has tenant-owned messaging, an encrypted credential column per
communication line, a bounded AI execution boundary, a workflow engine with
waits, receipts and attempt tokens, a durable quotation case, and simulated
adapters. It has no secret manager boundary, no credential versioning or
revocation, no quotas or usage ledger, no provider-operation catalogue, no
connect-time SSRF protection, and no reconciliation of uncertain external
effects. A timeout after a provider accepted a request is indistinguishable
from one before it.

The question is how to add real providers later without weakening tenant
isolation, authorization, idempotency or recovery.

## Decision (proposed)

1. **References, not secrets.** Provider configuration stores a logical
   reference plus owner scope. A single `CredentialResolver` returns a
   short-lived, operation-scoped lease. Values live in a secret manager
   (recommended: GCP Secret Manager, with the reference row in PostgreSQL);
   no value enters a DTO, log, prompt or tool input.
2. **Exact owner scope.** `platform | tenant | line`. A tenant request never
   resolves another scope. Any documented platform fallback is explicit,
   recorded and audited; silent fallback is a defect.
3. **Versioned lifecycle.** Register, verify, activate, rotate, suspend,
   revoke, delete, audit. Revocation affects future use only; it never
   retroactively cancels a delivered effect.
4. **Workload identities are not commercial authority.** Each workload gets
   least privilege (API, inbound, outbox, workflow, AI, document, extraction,
   quotation, reconciliation, retention, parser, future browser). A parser
   receives bytes only: no network, database or secrets.
5. **Closed provider catalogue.** Declarative metadata (`providerId`,
   `adapterVersion`, `operations`, credential purpose, tenant scope,
   capabilities, timeout, limits, availability, policy digest). The model
   never selects an endpoint, method, header, credential or destination.
   Provider configuration is separate from authorization to invoke it.
6. **Policy-based selection.** Tenant, principal, operation, resource, enabled
   provider, active credential, data policy, budget and limits must all admit.
   No fallback that changes cost, data handling, identity or effect semantics.
7. **Budgets are not rate limits.** Reserve the maximum authorized consumption
   with a single-statement PostgreSQL compare-and-set, execute, settle from
   evidence, release only the unused hold. A timeout is settled as `uncertain`,
   never released as zero. Ledger events are append-only and idempotent;
   projections are rebuildable. No price is invented; this is not billing.
8. **Reconcile uncertain with evidence.** A human reconciler with a dedicated
   permission, the original effect identity, a bounded evidence kind, a reason
   and an audit record. No universal retry, no model-inferred resolution, no
   new identity for the same effect, no automatic compensation without a
   contract.
9. **Approval is bound and single-use.** It names operation, resource,
   principal, payload hash, provider policy version, approver and validity.
   It never expands authority, never approves itself, never reconciles an
   uncertain effect.
10. **Data transfer is a policy decision.** Per-provider data classes,
    minimization, redaction, retention and tenant separation. No real customer
    document until `D-RET` and provider terms are decided.
11. **Reuse existing engines.** Effect intent projects onto `OutboxEvent`,
    `WorkflowStepEffect`, `AiToolCall` and `QuotationRequest`. No fifth queue,
    lease or dispatcher.

## Authority

No provider, parser, OCR engine or multicotizador is authorized by this ADR.
Each requires a separate explicit product and security approval. The Owner has
no automatic grant, and an infrastructure identity confers no commercial
authority.

## Compatibility

- Additive only: new reference/policy/ledger rows and nullable columns on
  existing effect aggregates.
- Existing encrypted line credentials are wrapped, not silently migrated.
- Existing gates remain default-off and existing rate limits/semaphores are
  unchanged. A new work class is ordering, not a budget.
- No change to existing tenant-leading keys or RLS-style scoping.

## Migration (future, not now)

1. Reference rows and resolver behind a feature gate.
2. Dual-read with explicit source; no writes to legacy columns for new lines.
3. Activate verified references per line/purpose.
4. Budget tables and ledger, then projection rebuild.
5. Effect intent columns, then reconciliation, then approvals.
6. Parser sandbox and provider policy, then adapters.
7. Revoke legacy ciphertext after a retention period and a rollback plan.

No migration, reset, push or backfill is executed in Phase 2.8F.0.

## Consequences

Positive: one place to reason about secrets; no silent tenant fallback;
auditable rotation and revocation; budgets that cannot be exceeded by a race;
uncertain effects cannot be laundered; the model cannot invent a destination.

Negative: more operational pieces (secret manager, IAM, ledger, reconciler);
latency from resolution (mitigated by a short lease); added responsibility for
reconciliation; tenant administrators may lose direct credential editing.

## Open decisions

Secret backend; workload identity model; tenant vs platform credential
ownership; approved providers; rotation and cache policy; quota hierarchy;
fairness for quotations; parser/OCR engines and sandbox; AI provider; real
multicotizador; browser automation; approval scope; retention; permissions and
capabilities; rollout. See the decision register in
`AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`. None is approved.

## Phase 2.8F.2 update

Implemented the budget half of this boundary: versioned
`resource_budget_policies`, UTC periods, durable `usage_reservations`,
append-only `usage_ledger_events` and ledger-derived projections. Admission is a
PostgreSQL row lock plus conditional update; settlement is idempotent; an
uncertain hold is retained and resolved only in 2.8F.4. No price, billing,
provider, capability or grant was added, and a budget policy never grants domain
authority. See `AI_RESOURCE_BUDGET_IMPLEMENTATION.md`.


## Phase 2.8F.3 update

Implemented the external-effect half of this boundary: a closed, physically
immutable `provider_operation_catalog` seeded all-blocked with 11 operations;
`external_tools` capability and `tenant.tools.external.execute` permission
rows with no grant; durable `external_effect_bindings`,
`external_effect_budget_bindings` and append-only `external_effect_evidence`;
connect-time DNS resolve-and-pin and private address refusal; a controlled
HTTPS transport that refuses redirects, compression, non-JSON and bounds; an
output guard that strips authority fields before closed-schema validation; and
attempt-token fencing with `uncertain` containment. No production caller or
HTTP surface is wired, all production operations remain blocked and human
approval/reconciliation stay in 2.8F.4. See
`AI_PHASE_2.8F.3_ACCEPTANCE.md`.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 implements the reconciliation and human-approval parts of this boundary, default-off. It does not change the decision that no real provider is enabled.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

---

## Phase 2.8F.5.0 status (2026-12-15)

Phase 2.8F.5.0 is a readiness and dependency-approval gate, not an implementation. It re-validated the F.4 suites, inventoried the effective baseline (111 models, 82 enums, 106 migration directories, 14 capability keys, 13 external-effect routes) and evaluated exact candidates without installing anything: `pdfjs-dist@6.5.438` for native PDF text, system Tesseract 5.5.0 or `tesseract.js@7.0.0` for OCR, `@napi-rs/canvas@1.2.1` for rasterization and `@google-cloud/secret-manager@8.1.0` for the secret backend. It also defined the isolated document runtime contract and audited budget coverage: only the external-effect gateway is wired to the resource ledger, and no consumer is enforced.

No dependency is installed, no sandbox is implemented, no adapter is authorized, no secret is read, no IAM is provisioned and no provider is enabled. Decisions A–L remain **pending explicit approval**. See `AI_PHASE_2.8F.5_ADAPTER_IMPLEMENTATION_PLAN.md`, `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md` and the four F.5.0 approval/design documents.

## Phase 2.8F.5.1 status (2026-12-15)

Native PDF text extraction now has a real implementation behind a default-off
gate: pinned `pdfjs-dist@6.5.438` in a Bubblewrap-isolated child process, a
closed length-prefixed protocol, parent-side validation, process-group kill and
a mandatory `document_pages` budget hold before the parser runs. OCR remains
unavailable and Tesseract stays deferred to F.5.2.

This is **one enforced budget consumer**, not closure of RB-LIMITS or D-REC.
Tier 1 local isolation evidence is **not** production isolation approval; Tier 2
(one container per job) is still required. No tenant, provider, grant or
commercial operation is enabled. The ADR stays **Partially accepted**; the
parser/OCR, rollout and productive-isolation decisions remain Proposed.

Evidence: `AI_NATIVE_PDF_EXTRACTION_IMPLEMENTATION.md`,
`AI_PDF_SANDBOX_SECURITY_VERIFICATION.md`, `AI_DOCUMENT_BUDGET_ENFORCEMENT.md`,
`AI_NATIVE_PDF_SYNTHETIC_CORPUS_REPORT.md`,
`AI_PHASE_2.8F.5.1_ACCEPTANCE.md`.

## Update · Phase 2.8F.5.2 (2026-12-15)

- **Decision (proposed, not commercially approved):** local OCR runs in the
  same isolated document runtime, with its own default-off gate and its own
  `document.ocr` budget operation on the existing `document_pages` unit.
- Rasterization uses the already authorized `@napi-rs/canvas@1.2.1`; the OCR
  engine is the contained native Tesseract `5.5.0` (5.5.5 is not installable
  here; deviation explicitly authorized) with `tessdata_fast` at a pinned
  revision. Intermediate images never leave the sandbox.
- The `document_pages` unit is reused; migration 106 only widens two operation
  CHECKs. No new unit or enum value was added.
- Tier 2, object-stream relaxation, real documents and provider enablement
  remain blocked. Commercial authorization is unchanged.

Evidence: `AI_LOCAL_OCR_IMPLEMENTATION.md`,
`AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`, `AI_OCR_BUDGET_ENFORCEMENT.md`,
`AI_HYBRID_DOCUMENT_EXTRACTION.md`, `AI_OCR_SYNTHETIC_CORPUS_REPORT.md`,
`AI_PHASE_2.8F.5.2_ACCEPTANCE.md`.

## Phase 2.8F.5.3 - GCP Secret Manager backend (2026-12-15)

GCP Secret Manager is adopted as the external backend for secret values behind
the existing `SecretStore` port, but it stays default-off and unavailable.
The adapter is implemented against a narrow injected SDK boundary, uses
Application Default Credentials only, requests an exact numeric version and
verifies CRC32C, UTF-8 and size before returning a value. References are a
closed server-validated grammar (owner, provider, purpose, identifier); a
tenant, model or HTTP payload never supplies a resource name.

`@google-cloud/secret-manager@8.1.0` exists but declares Node `>=22`, while the
production image is `node:20-alpine`; it was **not installed**. The exact
alternative `6.3.0` (Node `>=18`) requires owner authorization. No IAM,
project or secret was created. `RB-IDENTITY` remains open.

Evidence: `AI_GCP_SECRET_MANAGER_ADAPTER_IMPLEMENTATION.md`,
`AI_SECRET_MANAGER_REFERENCE_AND_VERSION_SECURITY.md`,
`AI_GCP_SERVICE_IDENTITY_AND_IAM_RUNBOOK.md`,
`AI_SECRET_MANAGER_ADAPTER_SECURITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.

## Phase 2.8F.5.3.1 - Node.js runtime modernization (2026-12-15)

The Node.js 20 runtime was EOL and incompatible with the Secret Manager SDK
(`engines.node >= 22`). Node 22.24.0 LTS was evaluated and **rejected**: the
isolated OCR child aborted with a WebAssembly OOM under its 768 MiB cgroup
limit. **Node.js 24.24.0 LTS (Krypton)** is now pinned by tag and digest in the
backend/frontend Dockerfiles, CI and `.nvmrc`; the document runtime keeps its
independent sandbox. `@google-cloud/secret-manager@8.1.0` is installed exactly
and its real contract was verified on a local gRPC transport (no GCP call).
No tenant, provider, grant or IAM was enabled.

Evidence: `NODE_RUNTIME_MODERNIZATION_REPORT.md`,
`AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md`.

## Phase 2.8F.5.4.0 — structured extraction provider design (2026-12-15)

Recommend **OpenAI commercial API / `gpt-5.4-mini-2026-03-17`** first and
**Anthropic commercial API / `claude-sonnet-5-5`** secondary. Both are
**pending explicit owner approval**, not available providers or fallback
targets. Official model/lifecycle/schema/price/retention evidence is recorded
in `AI_PROVIDER_SELECTION_AND_MODEL_EVALUATION.md`; deprecated/shut-down
models are not selected from historical source defaults.

Proposed first consumer: owned `StructuredExtractionJob`, authorized page text
only, closed existing candidate schemas, deterministic evidence/validation,
then separately authorized `QuotationCase` linking. No autonomous tools,
browser/RAG/DB access, real quotation or outbound message.

Reuse the existing gateway and controlled HTTPS transport with an
operation-specific codec (**zero new dependencies**), exact tenant-owned
CredentialResolver lease (`openai/llm/api_key`), and mandatory atomic
`input_tokens`/`output_tokens`/`requests` reservation under
`extraction.structured`. Conservative first hold: 272,000 input, 8,192 output,
one request; settle validated usage, not estimates. Tenant limits require
separate Product/SRE approval. No real-data transfer; `store:false` is not ZDR.

The gateway does not currently accept extraction jobs, meter actual tokens,
carry cancellation/receipt headers or atomically checkpoint settlement/results.
The current worker can retry timeout errors and cannot be wired to a real
provider unchanged. New tenant-only operations, stable internal-only replay,
ownership constraints and durable receipts require future code and additive
migration approval. No old migration is edited.

Execution certainty, usage certainty and semantic validity are distinct.
Schema-invalid output may still cost tokens. Never release because of schema
failure, invent provider dedupe, auto-retry uncertain work or promise
exactly-once. Lost-response consumption may remain unreconcilable; `D-REC`
stays open.

Node 24.24.0, pinned image digest, Secret Manager 8.1.0, scoped overrides,
dependency-age policy and independent 768 MiB document runtime are preserved.
No implementation, dependency, migration, grant or enablement occurs here.
`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`,
`D-REC` remain open; commerce blocked. **F.5.4.1 not started.**

Decision details A–L and verdicts A–K:
`AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`. Future sequence:
`AI_PHASE_2.8F.5.4_IMPLEMENTATION_PLAN.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
The first specialized LLM adapter is the OpenAI Responses API on the exact
snapshot `gpt-5.4-mini-2026-03-17`, with `store:false`, no tools and no
streaming. `StructuredExtractionJob` joins the closed external effect kinds
through a composite foreign key (not a polymorphic reference), and measured
provider usage replaces automatic full-hold settlement for this operation.
Credential kind is now part of the authorization tuple (P-13). The production
operation stays BLOCKED and the adapter is not constructed by `worker.ts`.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
The provider boundary now includes an allowed-field projection (sensitive fields
withheld, digest-pinned), a model-identity check on the consumed envelope, and a
deterministic evidence/value support policy. A verified quote that does not
support the value, or whose support cannot be decided deterministically, yields
a reviewable `candidate`, never `validated`; a provider ambiguity marker yields
`ambiguous`/`contradictory`, never a winner. Consolidation preserves extraction
conflicts and human decisions keep precedence. No migration was added
(108 not required). The operation stays BLOCKED. See
[F.5.4.2 acceptance](AI_PHASE_2.8F.5.4.2_ACCEPTANCE.md).
