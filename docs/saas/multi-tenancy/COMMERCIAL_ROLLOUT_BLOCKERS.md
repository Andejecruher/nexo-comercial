# Commercial Rollout Blockers

**Phase:** 2.7H.
**Purpose:** one register for every commercial or operational condition that is
still open after Phase 2.7. Technical acceptance of the infrastructure is not
commercial authorization.

A row blocks rollout unless its **Bloquea rollout** column says `No`.
`Responsable requerido` names the decision owner, not an implementation owner.

| ID | Origen | Riesgo | Contención | Responsable requerido | Decisión pendiente | Fase destino | Criterio de aceptación | Bloquea rollout |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D-REVIEW | 2.6H / 2.7H | No independent review of the accumulated 2.1–2.7 change set | Internal matrices and adversarial tests | Security reviewer (external) | Who reviews and with what access | Pre-rollout | Signed independent review covering the package in `INDEPENDENT_SECURITY_REVIEW.md` | Sí |
| D-CONSENT | 2.6F / 2.7G | No transversal consent model; only stored consent + exclusion at send | Eligibility re-check before send | Product + Legal | What consent means per channel and how it is proven | Pre-rollout | Approved policy and a test for every private send path | Sí |
| D-OPTOUT | 2.6F / 2.7H | No operational opt-out registration workflow | `campaign_exclusions` blocks sends | Operations + Product | Who can register an opt-out and with what evidence | Pre-rollout | Audited operational procedure, not a manual DB edit | Sí |
| D-REC | 2.6G / 2.7G | No audited administrative reconciliation or recovery of revoked/uncertain work | Uncertain stays quarantined; no auto-resend | Product + Operations | Which results may be reconciled and by whom | Pre-rollout | Approved policy, evidence requirements, no arbitrary "mark delivered" | Sí |
| D-REC-REVOKED | 2.7G / 2.7H | Revoked executions have no recovery path | Never auto-reactivated | Product | Whether revoked work is ever resumed | Pre-rollout | Explicit decision; default stays blocked | Sí |
| D-RET | 2.4–2.7 | Retention periods are technical defaults, not approved legal periods | Dry-run default; protected states never deleted | Legal + Product | Approved period per data class | Pre-rollout | Approved schedule and deletion enablement decision | Sí |
| D-HIST | 2.1–2.6 | Historical backfill never executed | Explicit historical partition scopes | Data owner | When and how to backfill | Production prep | Dry-run counts, rollback plan, separate approval | Sí |
| D-PUBLIC | 2.6D | Historical public media objects | New tenant media is private | Infrastructure + Legal | Bucket policy for legacy objects | Production prep | Inventory and approved policy | Sí |
| P-006 / RB-SCHED | 2.6A / 2.7G | Maintenance handlers have no deployed Scheduler job | Handlers callable and tested locally | Infrastructure | Production schedule, OIDC identity, dry-run first | Pre-rollout | Deployed Scheduler with verified identity and idempotent handler | Sí |
| RB-IDENTITY | 2.7H | Service identities for tasks/scheduler are platform-level, not in the repository | Private Cloud Run ingress + IAM/OIDC | Infrastructure | Which service accounts and least-privilege roles | Pre-rollout | Verified identity per caller, no broad invoker | Sí |
| RB-LIMITS | 2.7C/D | Technical limits are local configuration, not sized for production | Conservative defaults | SRE + Product | Production values for buckets, semaphores, admission | Pre-rollout | Capacity plan approved; no Meta limit claimed | Sí |
| RB-CAPACITY | 2.7H | Load evidence is a bounded local experiment, not a capacity certificate | Documented in `INFRASTRUCTURE_LOAD_TEST_REPORT.md` | SRE | Required production capacity and scaling policy | Pre-rollout | Capacity plan validated in a production-like environment | Sí |
| RB-SIGNED-URL | 2.7F/G | A signed URL is bearer-like and not single use; 15 min default | Download token is single use; storage private | Security + Product | Whether shorter TTL or proxy download is required | Pre-rollout | Approved TTL and abuse model | Sí |
| RB-LEGACY | 2.4–2.7 | Historical consumers are outside the new coordination (inbox/realtime fairness, campaigns poller, AI paths) | Documented per domain | Architecture | Which consumers must be migrated before tenant enablement | Pre-rollout | Inventory closed with tests or explicit containment | Sí |
| RB-INV | 2.7E/F/H | Invalidation is at-least-once with bounded convergence; a commit beyond holdback + recheck can be missed | HTTP authoritative checks, heartbeat, TTL, bypassCache | Architecture + Security | Accepted convergence bound | Pre-rollout | Bound accepted by review; no claim of instant revocation | Sí |
| D-EXPORT | Legacy exports / 2.7F | `ExportJob` has no tenant owner; private tenant exports are blocked | Explicit `platform_admin` classification; global dataset historical only | Product | Whether a private export product exists | Phase 2.8 or product track | Tenant-owned export contract with actor revalidation | Sí for private exports |
| RB-BOT | 2.7F | `activate_bot` / `deactivate_bot` are blocked for tenants | Rejected at creation and execution | Product + AI track | AI context that can authorize bot operations | Phase 2.8 | Verifiable AI context and per-operation authorization | Sí |
| RB-RLS | 2.7A–H | No PostgreSQL RLS as a second isolation layer | Application scopes + FKs + triggers | Architecture + DBA | Whether RLS is required | Future hardening | Design and migration with no service bypass | No (defense in depth) |
| RB-AI-TENANCY | 2.8A | AI configuration (agents, topics, prompts, tools, bindings) has no tenant owner; one agent can serve different tenants | Tenant AI execution blocked; platform-only admin | Product + Architecture | Shared platform catalogue vs tenant-owned agent instances | 2.8B | Ownership ADR approved and two-tenant PostgreSQL matrix green | Sí |
| RB-AI-CONTEXT | 2.8A | No AI principal/execution identity; tools trust model-supplied resource IDs; no per-call authorization | Historical scopes; tenant inbound blocked | Architecture + Security | AI execution context and per-call authorization contract | 2.8C | Manipulated tool call denied with no cross-owner effect; attempt fencing proven | Sí |
| RB-AI-QUOTA | 2.8A | No AI token/cost accounting, rate limit, semaphore or fairness; provider budget is global | Per-run iteration/tool caps only | SRE + Product | Budget dimensions and capacity policy | 2.8F | Two tenants do not share budget; aggregate concurrency bounded | Sí |
| RB-AI-SECRETS | 2.8A | Global AI provider credentials; plaintext verify/webhook secrets and tool auth headers; credential material in admin DTOs | Platform-only access; WhatsApp tokens encrypted | Security + Infrastructure | Secret store, DTO minimization and tenant provider credential model | 2.8B / 2.8F | No secret in prompt, log or DTO; rotation invalidates authorization | Sí |
| RB-AI-PRODUCER | 2.8D.0 | No authenticated HTTP producer calls the private execution boundary; legacy `AILogger` remains a second `AiRun` writer; no 90→91 upgrade proof | Gate/capability/permission off; no route | Architecture + Security | Producer contract, denial taxonomy, result redaction, legacy-writer containment | 2.8D.1 | Only the admission service creates admitted runs; 90→91 upgrade suite green; two-tenant HTTP matrix green | Sí |
| RB-WF-ENGINE | 2.8D.0 | No workflow engine or durable step runtime exists; proposal is a bounded PostgreSQL engine | Design only; no workflow enabled | Architecture + SRE | Approve ADR-007, step scope, graph representation and persistence | 2.8D.1–2.8D.5 | Version immutability, claim/fence, recovery and limit tests green | Sí |
| RB-WF-AUTONOMY | 2.8D.0 | Autonomous principals (`inbound_provider`, `automation`) have no persisted policy producer; representing them as users is forbidden | Principals denied by default | Product + Architecture + Security | Policy schema, approval evidence, non-escalation and revocation | 2.8D.4+ | Approved policy, two-tenant tests and revocation proof | Sí |
| RB-WF-AI-STEP | 2.8D.0 | `ai_runs.source_message_id` is unique; a workflow cannot create two AI runs for one source message | MVP limited to one AI step per execution | Architecture | Abort/restate uniqueness scope for a future multi-AI-step branch | 2.8D.3 | Approved extension ADR and migration-91-compatible tests | Sí |
| RB-WF-EVENTS | 2.8D.0 | Ticket effects made by AI omit the durable realtime/outbox event when no notifier is wired | AI execution disabled | Domain + Architecture | Decide which workflow effects require durable events | 2.8D.3 | Effect + event commit together; no pre-commit publication | Sí |

## Rollout rule

Rollout remains blocked while any row marked `Sí` is open. Technical acceptance
of Phase 2.7 (verdict B in `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`) does
not lift these blockers, and no tenant is enabled by this phase.

## Explicit non-claims

- No consent policy is implemented by this register.
- No retention period is approved by this register.
- No independent review is performed here.
- No Scheduler job or service identity is deployed by this phase.

---

## Phase 2.8B update

| Blocker | Status after 2.8B |
| --- | --- |
| RB-AI-TENANCY | Partially addressed: configuration ownership exists; execution tenancy is 2.8C |
| RB-AI-CONTEXT | Open |
| RB-BOT | Open (private bot operations remain blocked) |
| RB-AI-QUOTA | Open |
| RB-AI-SECRETS | Partially contained: DTOs/credential catalogue; provider keys and plaintext line metadata remain |
| RB-IDENTITY | Open (external) |
| RB-LEGACY | Partially contained (historical-only admin/runtime) |
| D-REVIEW / D-CONSENT / D-OPTOUT / D-RET | Open |

No blocker is closed by configuration ownership alone.

## Phase 2.8C containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain bounded historical execution evidence; private producers and domain policies remain blocked. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, and `RB-LEGACY` remain commercial blockers. AIR-02 and AIR-12 regression evidence does not enable private AI, outbound messaging, external tools or bot actions.

## Phase 2.8C.1 containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain a tested human-initiated runtime boundary: live
membership/permission/capability delegation, tenant-owned configuration binding, transactional
domain adapters and abandoned-run recovery. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`,
`RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open. No tenant,
capability, permission or bot was enabled; commercial execution remains blocked by insufficient
evidence (see [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md)).

## Phase 2.8D.2 containment

The deterministic workflow engine is implemented with tenant-owned executions, pinned published versions, durable admission, fenced claims, checkpoints and recovery. `RB-WF-ENGINE` has a tested core; `RB-WF-AI-STEP`, `RB-WF-EVENTS` and `RB-WF-AUTONOMY` remain blocked. `workflows_execution` and `TENANT_WORKFLOW_EXECUTION_ENABLED` are default-off, `WORKFLOW_EXECUTION_WORKER_ENABLED` is off, no execution permission is granted and no tenant is enabled. The AI producer still has no consumer. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open; commercial execution stays blocked by insufficient evidence (see [2.8D.2 acceptance](WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md)).

## Phase 2.8D.1 containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain an authenticated, contained producer and tenant-owned workflow configuration with immutable publications. The producer has no durable consumer, so no AI run can be admitted through HTTP. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open. No tenant, capability, permission, bot or workflow was enabled; commercial execution remains blocked by insufficient evidence (see [2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md)).

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 status

`RB-WF-EVENTS` is partially closed: durable waits, correlation, authorized resume,
expiration and cancellation are implemented and tested, but no autonomous event
producer is enabled and the event catalogue has one enabled type. `RB-WF-AUTONOMY`
remains blocked. Workflow commerce, bots, messaging, private inbound agents,
external tools, real multicoters and browser automation remain disabled. No
tenant capability, workflow or grant was enabled.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective checkpoint

- SEC-WF-01 is corrected technically; it does **not** lift `RB-LIMITS`,
  `RB-CAPACITY` or any commercial blocker.
- SEC-WF-02 has wiring behind default-off gates, but no deployed consumer or
  identity exists (`RB-IDENTITY`, `RB-WF-ENGINE` remain).
- No tenant, bot, workflow, external tool, provider or automation was enabled.
- Evidence: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint

Design-only; no blocker is lifted. New designs
(`AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`,
`AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`,
`AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
`AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
`AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`) and the acceptance record
`AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md` confirm that `D-REVIEW`, `D-RET`,
`D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS` and
`RB-WF-AUTONOMY` remain open. No tenant, bot, workflow, provider or automation
was enabled.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 checkpoint

No blocker is lifted. The inbound event producer and conversational resource
binding are implemented behind a default-off gate; no tenant, bot, workflow,
capability or grant was enabled. `RB-WF-EVENTS` conditions are reduced (durable
candidate, idempotency, binding, handover containment) but the payload-schema
ownership, full handover contract, retention and independent review remain open.
`RB-WF-AUTONOMY` stays blocked: the event cannot start a workflow or create an
AI run. Adversarial #9 remains open for 2.8E.2. Evidence:
`AI_PHASE_2.8E.1_ACCEPTANCE.md`.

## 2.8E.2 update

Adversarial #9 is now DIRECT with no side effect. The handover boundary is
implemented and tested, but this does **not** clear any rollout blocker:
`RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS`,
`RB-WF-AUTONOMY`, `D-REVIEW`, `D-RET` and `D-REC` remain open. Approval remains
design-only and no tenant, line, bot, workflow or provider is enabled.
Evidence: `AI_PHASE_2.8E.2_ACCEPTANCE.md`.

## Phase 2.8E.3 additions (2026-12-14)

Still open: `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`,
`RB-WF-EVENTS`, `RB-WF-AUTONOMY`, `D-REVIEW`, `D-RET`, `D-REC`. New document
conditions: an authorized and isolated PDF parser, an OCR engine decision, and
parser process isolation. The pipeline is default-off with no grant, so it adds
no commercial authority. Evidence: `AI_PHASE_2.8E.3_ACCEPTANCE.md`.

## Phase 2.8E.4 update (2026-12-14)

- Adversarial #18 (untrusted document text consumed by an AI runtime) now has
  DIRECT application-boundary evidence with a hostile fake provider. Real-model
  behavior remains unevaluated and is not claimed.
- Still open: `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS`,
  `RB-WF-AUTONOMY`, `D-REVIEW`, `D-RET`, `D-REC`.
- Still blocked: real PDF parser/OCR authorization, parser sandbox, real AI
  provider, final business schema/catalogues, full quotation workflow.
- No tenant, agent, bot, workflow, grant or commercial channel was enabled.

## Phase 2.8E.5

Quotation cases remain non-commercial: `TENANT_QUOTATION_CASES_ENABLED`,
`QUOTATION_SIMULATED_ADAPTER_ENABLED` and `QUOTATION_REQUEST_WORKER_ENABLED`
default off, and no real multicotizador exists. RB-INV remains open (p95
invalidation latency under load). Real insurer integration, productive OCR/PDF
parsing/AI, credentials and autonomous continuation stay blocked.


## Phase 2.8E.6

Commercial authorization remains BLOCKED BY INSUFFICIENT EVIDENCE. D-REVIEW, D-RET, D-REC, RB-INV, RB-IDENTITY, RB-LIMITS and RB-CAPACITY stay open. New observation: quotation claiming is global FIFO, not tenant-fair (E6-F04).


## Phase 2.8F.0 (2026-12-14)

Commercial authorization remains **BLOCKED BY INSUFFICIENT EVIDENCE**. The 2.8F.0
audit adds these blockers, all still open:

- No secret manager boundary, credential versioning, rotation or revocation
  records; line credentials are decrypted into a process cache.
- No quotas, budgets, reservations or usage ledger.
- No connect-time SSRF protection or egress policy; `external_tool` remains
  blocked (empty credential catalogue).
- No reconciliation for `uncertain` effects (`D-REC`).
- No per-provider data-processing policy; `D-RET` still open.
- Quotation fairness (`E6-F04`) is confirmed as a gap: the claim is global FIFO
  outside the fair cursor.
- No parser/OCR engine approved and no sandbox implemented.
- `RB-IDENTITY`, `RB-INV`, `RB-LIMITS`, `RB-CAPACITY`, `D-REVIEW` remain open.

No provider, tenant, bot, workflow or tool was enabled. See
`AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md`.

## Phase 2.8F.1 update

A credential reference/version/lifecycle boundary now exists with exact-owner
resolution, no silent fallback, authoritative revocation and a fail-closed
SecretStore port. `RB-AI-SECRETS` gains technical evidence but is **not closed**:
no productive secret backend is available, no IAM identity exists and no legacy
credential was migrated. `RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW` and `D-RET`
remain open. Commercial authorization stays **BLOCKED BY INSUFFICIENT
EVIDENCE**. See `AI_PHASE_2.8F.1_ACCEPTANCE.md`.

## Phase 2.8F.2 update

`RB-LIMITS` moves from "quotas/budgets absent" to **PARTIAL**: the reservation,
settlement, ledger and projection boundary exists and is tested, but no
productive limit or price is approved, no tenant policy exists, and no real
provider usage has been counted. `RB-CAPACITY`, `RB-INV`, `RB-IDENTITY`,
`D-REVIEW`, `D-RET`, `D-REC` and the parser/OCR/provider blockers remain open.
Commercial authorization stays **BLOCKED BY INSUFFICIENT EVIDENCE**.

## Phase 2.8F.5.0 update (2026-12-15)

No blocker is lifted. The readiness gate adds precision, not authority:

- **RB-LIMITS stays PARTIAL/open.** Seven consumers were audited; only the
  external-effect gateway is wired to the resource ledger, and no consumer is
  enforced (no tenant policy, all 11 external operations blocked). AI execution,
  document processing, structured extraction, OCR, quotation requests and outbox
  can run work without a ledger hold if their default-off gates are enabled.
- **RB-IDENTITY stays open.** No workload identity or IAM exists; the GCP Secret
  Manager adapter remains unavailable.
- **D-REC stays open.** The reconciliation domain exists, but provider evidence
  contracts for a real adapter are unknown.
- **D-RET and D-REVIEW stay open.** No provider data policy or independent
  review exists.
- **Parser/OCR/provider blockers stay open.** Exact candidates were evaluated
  (`pdfjs-dist@6.5.438`, Tesseract 5.5.0/`tesseract.js@7.0.0`,
  `@napi-rs/canvas@1.2.1`, `@google-cloud/secret-manager@8.1.0`); none was
  installed or approved and no sandbox is implemented.

Commercial authorization remains **BLOCKED BY INSUFFICIENT EVIDENCE**. See
`AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.1 update (2026-12-15)

- Native PDF extraction: implemented, default-off, synthetic evidence only.
- Budget enforcement: two enforced document consumers (native `document.process`
  and OCR `document.ocr`); RB-LIMITS remains open.
- Still blocking commercial rollout: productive Tier 2 runtime, real provider
  adapters, RB-LIMITS/D-REC/RB-IDENTITY/RB-INV/RB-CAPACITY/D-REVIEW/D-RET, and
  tenant enablement.
- Commercial authorization remains **blocked**.

## Update · Phase 2.8F.5.2 (2026-12-15)

Local OCR is implemented and sandboxed behind `DOCUMENT_LOCAL_OCR_ENABLED=false`.
It does not unblock commercial rollouts: Tier 2 is still required, object streams
remain blocked, and D-REVIEW/D-RET/RB-LIMITS/RB-INV/RB-CAPACITY/RB-IDENTITY/D-REC
remain open. The OCR engine is a local OS-package binary whose vulnerabilities
must be tracked through distro advisories; an empty OSV result is not proof.
Evidence: `AI_PHASE_2.8F.5.2_ACCEPTANCE.md`.

## Phase 2.8F.5.3 (2026-12-15)

The GCP Secret Manager adapter does not unblock anything. In addition to the
open items above:

- the official SDK is not installed: 8.1.0 requires Node `>=22` and the image
  is `node:20-alpine`; the exact alternative `6.3.0` needs owner authorization;
- no GCP identity, IAM binding, project or secret exists;
- `CredentialResolver` still has no verified productive consumer;
- the gate `GCP_SECRET_MANAGER_ENABLED` is off.

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
`D-REC` remain open. Commercial authorization remains **BLOCKED**. Evidence:
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.

## Phase 2.8F.5.3.1 (2026-12-15)

Node.js 20 was EOL; Node 22 was rejected for the OCR sandbox; **Node 24.24.0
LTS** is now pinned. The Secret Manager SDK 8.1.0 is installed and its contract
verified locally. This does not unblock any rollout: no GCP identity, IAM,
project or secret exists, and no provider or tenant is enabled. `RB-IDENTITY`,
`RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and `D-REC` remain
open; commercial authorization remains **BLOCKED**. Evidence:
`AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md`, `NODE_RUNTIME_MODERNIZATION_REPORT.md`.

## Phase 2.8F.5.4.0 — provider selection does not authorize rollout

Design recommendation: OpenAI `gpt-5.4-mini-2026-03-17`, controlled text-only
structured extraction; Anthropic `claude-sonnet-5-5` secondary. **Both pending
explicit approval.** No provider, tenant, operation, credential or grant was
enabled. No real-data transfer or real synthetic API experiment was authorized.

| Open item | Required evidence beyond F.5.4.0 |
| --- | --- |
| RB-IDENTITY | Separately approved/provisioned tenant credential and least-privilege workload IAM; real negative identity tests |
| RB-LIMITS | Extraction tokens+requests enforcement and actual meter; finite approved policies; AI execution/quotations/outbox gaps remain |
| RB-INV | Accepted distributed revocation bounds; exact version/live principal checks do not imply atomic cross-provider revocation |
| RB-CAPACITY | Production-like limits/concurrency/latency and isolation evidence, not the proposed synthetic corpus |
| D-REVIEW | Independent security review; this design review and green local tests are not independent |
| D-RET | Executed provider terms/DPA, data classes, region/subprocessors/retention/deletion and real-data authorization; `store:false` is not ZDR |
| D-REC | Bound provider usage evidence and durable local recovery; lost responses may remain unknown, no exactly-once or automatic retry |

Additional technical prerequisites: explicit extraction effect kind and
tenant/attempt constraints, new closed operation, actual-usage dimensional
settlement, cancellation/receipt support and atomic result checkpointing.
These need future code and additive migration approval, **not implemented**.
No second effects engine is proposed.

Fresh local validation **295/295**; F.5.3.1 full regression remains historical.
Commercial authorization: **BLOCKED BY INSUFFICIENT EVIDENCE**.
**F.5.4.1 NOT STARTED.** Decisions A–L and verdicts A–K:
`AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
F.5.4.1 adds no closure. `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`,
`D-REVIEW`, `D-RET` and `D-REC` remain OPEN. New condition: multiprocess crash
injection and automatic receipt adoption are still missing for the extraction
dispatch path. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.1.1 update (2026-12-15)
No blocker is closed by F.5.4.1.1. `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`,
`RB-CAPACITY`, `D-REVIEW`, `D-RET` and `D-REC` remain OPEN. Recovery conditions
reduced: never re-invoke a possibly executed attempt, never double settle,
adopt pinned results. Still open: orphan hold after a pre-fence crash,
post-settlement recovery, provider idempotency and real-provider privacy.

## Phase 2.8F.5.4.2 update (2026-12-15)
No blocker is closed. `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`,
`D-REVIEW`, `D-RET` and `D-REC` remain OPEN. New explicit condition: the
extraction reference schema and the quotation reference schema are not
name-compatible for every field (brand/make, particularUse/privateUse,
person-type vocabulary, adaptations/specialEquipment type); no automatic
mapping was invented and product approval is required before one is encoded.

## Phase 2.8F.5.4.2.1 update (2026-12-16)
No blocker is closed. `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`,
`D-REVIEW`, `D-RET` and `D-REC` remain OPEN. The F.5.4.2 cross-schema mapping
condition is technically resolved (closed versioned contract, real
PDF.js/OCR → adapter → QuotationCase E2E), but a new explicit condition is
recorded: provider input minimization for real documents is not demonstrated
(page text is sent verbatim; sentinel-verified), so real-data transfer stays
blocked pending a minimization design and privacy/retention approval. Runtime
condition: full-suite evidence on the pinned Node.js 24.24.0 image is still
owed for release.
