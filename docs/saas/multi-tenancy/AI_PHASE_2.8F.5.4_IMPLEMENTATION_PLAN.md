# Phase 2.8F.5.4 Implementation Plan

**Current checkpoint: F.5.4.0, evaluation and design only. F.5.4.1 has NOT
started and is not authorized by this plan.** Preserve all default-off gates,
no grants, no real documents, no cloud calls, no dependency installation.

Recommendation pending approval: OpenAI `gpt-5.4-mini-2026-03-17`, one
text-only schema-constrained call over controlled HTTPS; Anthropic
`claude-sonnet-5-5` secondary only, never fallback.

## 1. Dependency order and scope adjustment

```mermaid
flowchart LR
  A["F.5.4.0: decisions and evidence"] --> B["Explicit owner approval"]
  B --> C["F.5.4.1: closed operation, binding, credential, budget, transport"]
  C --> D["F.5.4.2: extraction validation, evidence, local recovery"]
  D --> E["F.5.4.3: bounded AI execution integration"]
  E --> F["F.5.4.4: adversarial security and acceptance"]
  F -. "separate approval" .-> G["Synthetic-only real provider experiment"]
```

The initial consumer is **manual authorized structured extraction**, not the
ReAct/ProviderFactory path. F.5.4.3 follows extraction rather than implementing
generic generation first. QuotationCase receives only locally validated,
authorized evidence through its existing service. No quotation provider,
outbound messaging or autonomous agent enters this sequence.

P-01..P-13 in
[integration plan](AI_PROVIDER_BUDGET_AND_CREDENTIAL_INTEGRATION_PLAN.md)
are prerequisites. In particular the existing physical effect-kind/catalogue
cannot represent extraction: additive migration work is expected in the
future, not optional wiring disguised as a migration-free adapter.

## 2. F.5.4.1 — Authorized adapter, credentials and mandatory budget

| Item | Planned scope |
| --- | --- |
| Objective | Implement one operation-specific text adapter on the existing gateway, not a new effects engine; offline/local transports only |
| Existing files | `backend/src/services/credentials/credential-catalog.ts`; `services/external/{external-operation.catalog.ts,external-effect.contracts.ts,external-effect.gateway.ts,external-effect-binding.repository.ts,external-approval-reconciliation.policy.ts,external-transport.policy.ts,external-output.guard.ts,controlled-https.transport.ts}`; `services/budgets/resource-budget.service.ts`; `services/extraction/extraction-provider.port.ts`; `config/env.config.ts` (all paths beneath `backend/src/` unless stated) |
| Proposed new files | `services/extraction/openai-structured-extraction.provider.ts`, provider codec/meter/policy modules (names proposed, not existing); unit and disposable-PG contract tests |
| Dependencies | Owner decisions A–I/L; completed F.5.3.1 runtime/SDK boundary; zero new npm packages; existing credential/budget/approval/transport ports |
| Potential migrations | **Required before integration:** additive effect-kind/owner/attempt constraints, new closed extraction operation + immutable catalogue mirror, approval/reconciliation policy compatibility, durable versioned provider-policy binding as needed. Change `schema.prisma` only in that separately authorized future checkpoint. Never edit 102–106 |
| Gates | Existing extraction/worker, private credential, Secret Manager, external effect and approval gates; proposed `AI_STRUCTURED_PROVIDER_ENABLED=false` (not added here); unavailable default |
| Permissions | Reuse live document/extraction (`tenant.messaging.read`, `tenant.ai.execution`), credential read and gateway execute/request/approve authorities. No new grant. No owner privilege shortcut |
| Capabilities | Preserve existing messaging-media and gateway external-tools/human-approval preconditions; `external_tools` is a dispatch gate, not permission for arbitrary model tools. No new capability proposed or enabled |
| Tests | Missing policy per unit; atomic three-unit denial/rollback; exact owner/version and wrong credential-kind rejection before secret access; concurrent revocation; no platform/env fallback; immutable model/policy/hash; internal replay; SSRF/TLS/redirect/size/cancel; 4xx/invalid schema with usage; unknown consumption; stale fence; no network while off |
| Acceptance | All prerequisite gaps on the path addressed; one stable internal effect identity; budget before send; usage never derived from hold; secrets only in controlled header; unit and real-PG negatives pass; catalogue remains blocked/default-off until separately approved activation |
| Exclusions | Real API calls, IAM, real credentials, data transfer, SDK install, generic AI provider replacement, real quotation/outbox |
| Blockers | Pending owner decisions; future additive DB approval; transaction composition; no contractual lost-response cost recovery; privacy/identity decisions for any real experiment |

The plan names an existing repository filename; verify effective names again
at implementation time. Offline tests may use a test catalogue, never enable a
production operation as a side effect of test setup.

## 3. F.5.4.2 — Structured fields, evidence and durable response adoption

| Item | Planned scope |
| --- | --- |
| Objective | Preserve E.4 output contract and deterministic validation; minimize per schema; adopt a provider receipt without regenerating after a crash |
| Existing files | `backend/src/services/extraction/{structured-extraction.service.ts,structured-extraction.worker.ts,structured-extraction.repository.ts,structured-extraction.contract.ts,extraction-schema.contract.ts,extraction-schema.registry.ts,extraction-output.validator.ts,extraction-field.contract.ts}`; quotation service/readiness integration and tests |
| Proposed files | Pure minimization/projection and envelope-to-candidate mappers; synthetic text manifests/fixtures; no raw customer fixtures |
| Dependencies | F.5.4.1 closed operation and economic receipt; decision H; approved allowed-field projection and source completeness policy |
| Potential migrations | Additive bounded tenant-owned provider checkpoint/usage receipt reference if F.5.4.1 has not supplied it; composite source/job/attempt binding, immutable pins and retention rules. Domain field schemas need not change |
| Gates | Same extraction/provider/worker gates, default-off; consumer availability must mean all required ports/policies are available |
| Permissions | Existing request/read/cancel/confirm authorization; separate human operation approval; no new grants |
| Capabilities | Existing source/media and gateway preconditions; quotation link retains its independent authorization |
| Tests | Exact/duplicate/wrong-page/fabricated/Unicode spans; redaction mapping; unknown fields; types/catalogues/money/dates; absent/contradictory fields; required human confirmation; partial-source denial; all corpus hostile vectors; receipt adoption after crash; semantic failure still settles usage; cancellation/late worker cannot write |
| Acceptance | Field-level evidence verified against owned persisted pages; valid JSON never treated as truth; both hashes pinned; no automatic new generation on invalid/uncertain result; authorized QuotationCase can consume evidence but not execute real quote |
| Exclusions | New business catalogue approval, real customer documents, PDFs/images to provider, real quotation, new workflow |
| Blockers | Receipt persistence/atomicity; minimization mapping; reference catalogues and currency semantics; retention |

## 4. F.5.4.3 — Bounded integration with AI execution

| Item | Planned scope |
| --- | --- |
| Objective | Let an already-authorized AI execution request/adopt the same owned extraction job, without exposing tools or giving the model provider authority |
| Existing files | `backend/src/services/ai/ai-execution-worker.ts`, `backend/src/ai/adapters/tenant-domain.adapter.ts`, `backend/src/services/extraction/structured-extraction.service.ts`, worker consumer construction in `backend/src/worker.ts`; existing durable effect/checkpoint integration and tests |
| Dependencies | F.5.4.2 acceptance; decision L explicitly approving this bounded consumer; live execution delegation and source binding |
| Potential migrations | None if existing domain-effect/job references suffice; otherwise stop for a separately approved additive binding. Do not invent an `AiToolCall` or quotation request as an LLM-call parent |
| Gates | Existing private-AI/extraction/consumer/provider/gateway gates all off by default; no generic factory fallback |
| Permissions | Intersection of initiating principal, execution delegation, document ownership and existing extraction permissions; no new grant |
| Capabilities | Existing AI execution, media and dispatch/approval capabilities as applicable, independently checked; no enabling by configuration alone |
| Tests | Two tenants, suspended membership, revoked delegation, mismatched source, policy/model change, no duplicate child, same receipt adoption, cancelled parent/late child, no outbound/workflow/tool creation caused by provider |
| Acceptance | One underlying extraction call/reservation set per logical attempt; AI cannot select endpoint/model/credential/tenant; uncertain cannot be laundered through a new run; generic unbudgeted generation remains blocked for this path |
| Exclusions | Autonomous agents, general generation rollout, tool calling, RAG, browser/DB tools, message sending and real quote requests |
| Blockers | Explicit consumer approval; existing global AI execution budget gap is **not closed** by one extraction operation; `RB-INV` |

If the scope would require general LLM execution, defer that expansion to a
separate plan rather than broadening the first consumer implicitly.

## 5. F.5.4.4 — Security and technical acceptance

| Item | Planned scope |
| --- | --- |
| Objective | Verify the complete default-off extraction path and document remaining operational blockers |
| Files | Unit/PG/extraction/AI/external test suites; seven F.5.4 design documents, acceptance report, security/budget/approval/blocker/dependency registers and `TESTING.md` |
| Dependencies | F.5.4.1–.3; approved technical decisions and all local contract tests |
| Potential migrations | None for acceptance itself; fresh and upgrade tests for any authorized earlier additive migrations |
| Gates | Prove all defaults false, unavailable default, consumer fail-closed and all production operations blocked absent explicit activation |
| Permissions / capabilities | Verify catalogue-only/no grants; two-tenant and revoked-principal negatives; no new authority |
| Tests | Full backend/PG/frontend regression when functional changes warrant it; exact transport/header/meter fixtures; process-kill crash windows; multidimensional rollback; missing usage; overage; late receipt; independent review request with honest status; corpus evaluation remains offline unless separately authorized |
| Acceptance | Reproducible evidence, no unsupported privacy/billing/idempotency claims; no open critical/high path flaw silently accepted; commercial verdict remains separate |
| Exclusions | Provider/tenant enablement, deployment, real data, credentials/IAM provisioning; no mandatory real call in local acceptance |
| Blockers | `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`, `D-REC` remain until their distinct evidence is approved |

## 6. Rollout stops

Implementation approval ≠ dependency approval ≠ real synthetic test ≠
credential provisioning ≠ budget configuration ≠ real-data transfer ≠ tenant
enablement ≠ commercial authorization. The
[privacy approval ladder](AI_PROVIDER_PRIVACY_AND_DATA_TRANSFER_APPROVAL.md#4-separate-approval-ladder)
is mandatory. No phase here authorizes commit, push, merge, migration of a
shared database or deployment.

## Phase 2.8F.5.4.1 update (2026-12-15)
F.5.4.1 delivered: P-13, the closed OpenAI Responses operation, the structured
job effect binding, durable attempt receipts, exact three-dimensional holds,
measured settlement and a local TLS contract. F.5.4.2 has NOT started.
Not delivered in F.5.4.1: multiprocess crash injection, automatic adoption of a
durable receipt after a crash, and a full end-to-end extraction dispatch in
PostgreSQL. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.1.1 update (2026-12-15)
F.5.4.1.1 completed the recovery sub-checkpoint (durable adoption, crash
injection A-H, containment). F.5.4.2 has NOT started: field evidence
minimization, response adoption into the quotation contract and the remaining
privacy work stay there. See
[F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
F.5.4.2 delivered the deterministic evidence/value support policy, preservation
of the provider ambiguity marker, the allowed-field (sensitive-withheld)
projection, envelope model-identity checking, source page-method checking,
contradictory-state propagation into QuotationCase consolidation, invoice-value
confirmation in the readiness ruleset, and a reproducible synthetic corpus.
Migration 108 was not created. F.5.4.3 has NOT started. Remaining conditions:
cross-schema field mapping needs product approval; no real-model evaluation has
run. See [F.5.4.2 acceptance](AI_PHASE_2.8F.5.4.2_ACCEPTANCE.md).

## Phase 2.8F.5.4.2.1 update (2026-12-16)
F.5.4.2.1 closed the schema-alignment and integration gaps of F.5.4.2: a
closed versioned mapping contract (extraction `vehicle-quotation` v1/v2 →
quotation v1) with state-capping, explicit-declaration boolean conversion and
durable provenance in the case event; sentinel-verified input-minimization
limits (page text is sent verbatim — real-document transfer stays blocked);
evidence-integrity boundary tests; a readiness fix for absent optional fields;
and a 12-test real end-to-end suite (native PDF.js, scanned Tesseract, mixed
PDF → OpenAI adapter over local TLS → QuotationCase → readiness). Migration
108 was not created. F.5.4.3 has NOT started and needs separate approval. See
[F.5.4.2.1 acceptance](AI_PHASE_2.8F.5.4.2.1_ACCEPTANCE.md).
