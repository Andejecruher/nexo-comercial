# AI Security Matrix (Phase 2.8A)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Phase:** 2.8A (design-only). No tenant enabled, no AI provider called, no WhatsApp sent, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Status vocabulary: **EV** existing and verified · **EUV** existing without sufficient verification · **PA** partial · **NE** not existing · **BL** blocked.
Defect severity: **Critical / High / Medium / Low**.

Companion documents: [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md), [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md), [AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md), [AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md](AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md).

---

## 1. Non-negotiable invariants

- A tenant column alone is not authorization.
- A permission alone is not module availability.
- An AI agent is not a privileged user.
- A workflow trigger grants no authority by being scheduled.
- A model-proposed tool call, tenant id, scope or permission is untrusted input.
- A prompt (system or user) is not a security boundary.
- A capability never substitutes for a permission; a permission never enables a module.
- A missing owner is never "historical by accident" or "default tenant".
- `infrastructure` is never a commercial super-scope.
- A rate-limit bucket is a budget, not an authorization.
- A lease expiry does not prove an external call finished.
- A document, web page or tool output cannot grant authority.
- An uncertain external effect is never auto-replayed.
- Passing tests are not an independent security approval.

---

## 2. Authorization matrix (current → target)

The matrix describes operations, not endpoints. "Current" is the effective code today; "Target" is the 2.8 contract.

| Operation | Principal | Trigger type | Tenant | Agent | Tool | Resource | Permission | Capability | Scope | Revalidation | Quota | Effect | Evidence | Recovery | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Read AI agent catalog (inbox) | Panel user (current) → tenant member (target) | HTTP | None → tenant | Read | None | `ai_agents`, `communication_lines` | `conversaciones.view`/`tickets.view` (current) → `tenant.ai.agents.read` (candidate) | None → `ai_agents` | Global → tenant | Session only → context + permission | None | Metadata read | None | n/a | PA (AID-11) |
| Administer agent/topic/prompt | Platform user with `ai.view`+`ai.create` | HTTP | None → tenant | Write | None | AI config tables | Global `ai.*` → tenant AI manage (candidate) | None → `ai_agents` | Global → tenant | Session only → context + permission | None | Config mutation | Timestamps only → audit | Manual | PA (AID-02, AID-06) |
| Bind agent to line / update line credentials | Platform user with `ai.*` | HTTP | None → tenant line authority | Write | None | `communication_lines` | Global `ai.*` (no tenant) | None | Global | Session only | None | Line credential/config mutation | None → audit | Manual | High gap (AID-03, AID-16) |
| Administer tool definition / credential reference | Platform user with `ai.*` | HTTP | None → tenant | Write | Tool definition | `ai_tools` | Global `ai.*` → tenant tool manage | None → `ai_tools` | Global → tenant | Session only | None | Tool config mutation | None | Manual | High gap (AID-02, AID-04) |
| Resolve inbound agent | Provider event | Webhook | Line owner (checked) | Read/resolve | None | `communication_lines`, `ai_agents` | HMAC line auth | None | Line/historical | Line verified | None | Agent selection | Inbox event | Park | PA (AID-12) |
| Invoke model | AI runtime | Inbound / human / automation | None in run → tenant | Execute | Provider | Conversation history, prompt | None → AI execute | None → `ai_execution` | Historical → tenant | None during run → per call | None → AI budget | External model call | `ai_runs` | None | PA (AID-07, AID-09) |
| Read-only info tool (`getMunicipalInfo`, `getWeeklyEvents`, `validateNeighborhood`) | AI runtime | Tool call | None → tenant | Execute | Internal read | Events, departments, neighborhoods | None → AI execute + domain read | None | Historical → tenant | None → pre-call | None | Read | `ai_tool_calls` | Re-run safe | PA |
| CRM mutation tool (`createCitizen`, `updateCitizenProfile`, `tagCitizen`, `confirmCitizenRegistration`) | AI runtime | Tool call | None → tenant | Execute | Internal mutation | Citizens, tags, tickets | None → AI execute + CRM write | None → `crm`/`ai_execution` | Historical → tenant | None → pre-call ownership | None | Local mutation | `ai_tool_calls` only | No fence | High gap (AID-01) |
| Ticket mutation tool (`assignDepartment`, `closeTicket`, `closeConversation`, `escalateToHuman`) | AI runtime | Tool call | None → tenant | Execute | Internal mutation | Tickets, conversation meta | None → AI execute + ticket manage | None → `tickets`/`ai_execution` | Historical → tenant | None → pre-call ownership + FSM | None | Local mutation + handover | `ai_tool_calls` only | No fence | High gap (AID-01) |
| Messaging tool (`sendMessage`) and AI reply | AI runtime | Tool call / final reply | None → tenant | Execute | Send | Conversation, outbound intent | None → AI execute + `tenant.messaging.send` | None → `messaging_outbound` | Historical → tenant | None → gate + capability + ownership + consent | None → admission + bucket + semaphore | WhatsApp send via outbox | `messages`, `outbox_events` | Outbox fence (send path) | High gap (AID-05) |
| External HTTP tool | AI runtime | Tool call | None → tenant | Execute | External | Configured URL | None → AI execute + tool grant | None | Global → tenant | None → allowlist/credential check | None | External read/mutation | `ai_tool_calls` only | None | High gap (AID-04) |
| Handover HTTP (`take`/`release`/`escalate`) | Panel user | HTTP | None (historical repo) → tenant | None | None | Conversation, meta, ticket | `conversaciones.update` → tenant handover permission | None | Historical → tenant | Session only → context | None | State transition | Logs | Optimistic version | PA (AID-13) |
| Bot activate/deactivate | Panel user / bulk / AI | HTTP / bulk / tool | Historical only | Execute | Bot operation | Conversation | `conversaciones.update` (legacy) | None | Historical | None | None | Attention/state change | Logs | None | BL for tenants (RB-BOT) |
| Document extraction | Platform privileged user | Internal HTTP | None | None | OCR/extractor | Uploaded bytes | Global role | None | Global | Role + flag | Pipeline timeout | External OCR call | Pipeline result | Retry policy | PA (AID-15) |
| Multicotizador request | None | Future | None | None | None | None | None | None | None | None | None | No integration | None | None | NE |
| Browser automation | None | Future | None | None | None | None | None | None | None | None | None | No driver | None | None | NE |
| Read AI run results | None (no route) | Future | None | None | None | `ai_runs`, `ai_tool_calls` | None | None | Global | None | None | Read | DB only | n/a | NE |
| Cancel / recover AI run | None | Future | None | None | None | Execution | None | None | None | None | None | No cancellation | None | None | NE |

Legend for status: PA = partial and documented, High gap = confirmed defect with no effective authorization, BL = intentionally blocked, NE = not existing.

### 2.1 What the matrix proves

- Every AI execution row today has **no tenant, permission, capability or quota** column populated in the matrix. Those cells are "None", not "verified".
- The only High-authority boundary that exists is the inbound tenant-line block plus historical scopes.
- Platform `ai.*` is the only AI permission; it administers configuration and every line.
- No tenant AI permission or capability exists.
- No AI result-read or cancellation surface exists.

---

## 3. AI threat model

| ID | Threat | Boundary | Severity | Current treatment | Status |
| --- | --- | --- | --- | --- | --- |
| T-AI-01 | Cross-tenant agent access (read/use another tenant's agent) | Configuration / HTTP | High | AI config global; tenant AI blocked | Contained for execution; **open** for configuration |
| T-AI-02 | Cross-tenant memory (history or summaries leak) | AI memory | High | History scoped by conversation tenant; no memory service | PA / NE |
| T-AI-03 | Cross-tenant knowledge retrieval | RAG | High | No knowledge base or vector store | NE (n/a) |
| T-AI-04 | Tool authorization bypass (call a tool not bound, or with foreign args) | Tool runner | High | Name allowlist only; no per-call authorization | **Open** (AID-01) |
| T-AI-05 | Confused deputy (AI acts with platform/historical authority) | Execution | High | Historical scopes; no principal | **Open** (AID-01, AID-07) |
| T-AI-06 | Direct prompt injection (citizen text overrides rules) | Model input | Medium | Guardrail system prompt | PA (no technical boundary) |
| T-AI-07 | Indirect prompt injection (document, image, tool output) | Model input | High | Media text labelled as system context; tool output verbatim | **Open** (AID-10) |
| T-AI-08 | Credential leakage (env key, headers, DTO, logs) | Credentials | High | Encrypted line tokens; env-based tool auth | **Open** (AID-04, AID-16) |
| T-AI-09 | Workflow manipulation (edit a running definition, use another version) | Workflow | High | No workflow engine | NE (n/a) |
| T-AI-10 | Browser session leakage across tenants | Browser | High | No browser automation | NE (n/a) |
| T-AI-11 | SSRF through external tool URL/redirect | Network | High | Literal private host check; optional allowlist; timeout | PA (AID-04) |
| T-AI-12 | Unsafe output handling (code/SQL/shell executed) | Output | High | Output guardrail blocks code-like patterns; tools are typed | PA |
| T-AI-13 | Unbounded execution (loop, recursion, retries) | Orchestrator | Medium | maxIterations 20, maxToolCalls 10, duplicate threshold, FSM timeout | PA |
| T-AI-14 | Cost exhaustion (tokens, calls, concurrency) | Provider | High | Per-run caps only; no budget accounting | **Open** (AID-09) |
| T-AI-15 | Unauthorized messaging (AI sends without tenant authorization) | Messaging | High | Tenant AI blocked; AI path bypasses tenant chain | Contained now; **open** design (AID-05) |
| T-AI-16 | Duplicate external effects (retry after uncertain result) | External tool | High | WhatsApp outbox fenced; HTTP tools unfenced | **Open** for HTTP tools |
| T-AI-17 | Stale authorization (revoked actor/agent/tenant keeps acting) | Execution | High | No re-check during run | **Open** |
| T-AI-18 | Malicious documents (malformed PDF, active content, injection) | Document | High | Internal test only; MIME/size checks; no agent integration | Not reachable in agent flow; PA in test surface |
| T-AI-19 | Recovery of uncertain effects (resend/duplicate) | Recovery | High | Outbox quarantine; no AI tool recovery | **Open** for AI tools |
| T-AI-20 | Sensitive logging (prompts, documents, credentials) | Evidence | Medium | Full prompt/tool payload persisted; no retention | **Open** (AID-08) |

Additional threats considered and their state:

| ID | Threat | Current state |
| --- | --- | --- |
| T-AI-21 | AI admin permission mutates a tenant line | Confirmed (AID-03) |
| T-AI-22 | Tenant default line selected for historical inbound | Potential (AIR-01) |
| T-AI-23 | Historical outbox payload selects a tenant line | Potential (AIR-02) |
| T-AI-24 | Batch window merges two companies sharing a phone | Existing documented residual (AIR-12) |
| T-AI-25 | AI stream event delivered to a wrong room | Gateway revalidates rooms; no tenant id in event (AIR-05) |
| T-AI-26 | Provider retains or trains on data | External policy unverified (AIR-06) |
| T-AI-27 | AI evidence linked to inconsistent owners | Plain FKs allow it (AIR-07) |
| T-AI-28 | Revocation mid-tool | No cancellation (AIR-08) |
| T-AI-29 | External tool output unbounded | No size cap (AIR-10) |
| T-AI-30 | Anthropic SDK absent in an environment | Dynamic import (AIR-11) |

---

## 4. Confirmed defect register

Full evidence and corrections: [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md) §31. This register is the security view.

| ID | Severity | Area | Confirmed condition | Current containment | Required correction | Destination |
| --- | --- | --- | --- | --- | --- | --- |
| AID-01 | High | Tool authorization | Tools trust model-supplied resource IDs; execution context not passed | Historical scopes; tenant AI blocked | Bind tools to execution context; server-side resource resolution; per-call auth | 2.8C |
| AID-02 | High | Configuration ownership | 8 AI models have no tenant owner; global sharing | Tenant AI blocked; platform-only admin | Tenant ownership, composite FKs, scoped registries | 2.8B |
| AID-03 | High | Admin authority | Global `ai.*` reads/updates every tenant line and credentials | SUPER_ADMIN only; no tenant enabled | Separate line administration authority; minimized DTOs; audit | 2.8B |
| AID-04 | High | External tools | Arbitrary env credential to DB URL; optional allowlist; redirects; unbounded response | Literal SSRF check; 15 s timeout; admin only | Closed credential catalog, mandatory allowlist, redirect/hop validation, size cap | 2.8F |
| AID-05 | Medium (latent High) | AI outbound | AI reply bypasses tenant outbound chain and writes tenant-null outbox | Tenant AI blocked | Use tenant outbound service with AI principal | 2.8E |
| AID-06 | Medium | Permissions/capabilities | No AI tenant permission or capability; no administer/execute/read split | Platform `ai.*` only | Define and negatively test AI permissions/capability | 2.8B/2.8C |
| AID-07 | Medium | Execution identity | No tenant/principal/execution/attempt/budget on AI runs | Historical only | Persist execution identity and ownership | 2.8C |
| AID-08 | Medium | Evidence | Full prompts/messages/tool payloads without retention/redaction | DB access only | Minimize, redact, retain, scoped evidence API | 2.8G |
| AID-09 | Medium | Quotas | No token accounting, AI rate limit, semaphore, admission or fairness | Per-run caps | Reuse 2.7 coordination primitives | 2.8F |
| AID-10 | Medium | Prompt trust | Untrusted media text labelled as system context; tool outputs trusted | Guardrail prompt | Label as untrusted; never let content select tools/scopes | 2.8C |
| AID-11 | Medium | Read surface | `/ai-agents` lists all agents/lines to any inbox reader | None | Tenant scope or platform-only | 2.8B |
| AID-12 | Medium | Agent resolution | Citizen phone used as line phone; global default without tenant filter | Tenant line guard | Resolve from persisted receiving line only | 2.8C |
| AID-13 | Low | Handover HTTP | Arbitrary conversation UUID under global permission | Historical repository | Bind to authorized scope/actor | 2.8D |
| AID-14 | Low | Inbox blocking | Tenant AI block is non-retryable → dead-letter | No AI effect | Park with explicit reason or define reprocess policy | 2.8C |
| AID-15 | Low | Internal test surface | Enabled by default; global roles; external AI/OCR calls without tenant ownership | Role guard + flag | Disable by default in production; tenant ownership if used with tenant data | 2.8G |
| AID-16 | Medium | Secret handling | Plaintext verify/webhook secrets in metadata; auth headers; credential DTOs | Platform-only; encrypted tokens | Secret store, DTO redaction, rotation/invalidation | 2.8B/2.8F |

No Critical defect is confirmed. No defect was declared confirmed without code evidence.

---

## 5. Two-tenant verification matrix

Fixtures (synthetic only): Tenant A, Tenant B, dual-membership user, Owner without operational permissions, Agent A, Agent B, Workflow A/B (future), Conversation A/B, synthetic Document A/B, independent fake credentials for A/B, fake AI provider, fake multicotizador, fake browser, disposable PostgreSQL, two worker processes, Pub/Sub emulator.

Markers: **PG** requires disposable PostgreSQL · **2P** requires two independent processes · **FAKE** requires a fake external provider · **EMU** requires the Pub/Sub emulator · **HTTP** through the API boundary.

| ID | Scenario | Setup | Expected | Infrastructure |
| --- | --- | --- | --- | --- |
| AI-T01 | Cross-tenant agent read | Member A requests Agent B by UUID | Opaque 404/403; no fields; no existence leak | PG + HTTP |
| AI-T02 | Cross-tenant agent update | Member A updates Agent B | Denied; B unchanged; no audit attributed to A | PG + HTTP |
| AI-T03 | Cross-tenant topic/prompt/tool binding | A binds B's topic/prompt/tool | Rejected; no partial write | PG + HTTP |
| AI-T04 | Dual user isolation | Same user in A and B; two requests | Each request sees only its tenant; no cache bleed | PG + HTTP |
| AI-T05 | Owner without AI permission | Owner token calls AI admin/execute | 403; no change | PG + HTTP |
| AI-T06 | Platform admin line mutation | `ai.*`-only caller updates a tenant line | Denied unless explicit tenant authority; audit if allowed | PG + HTTP |
| AI-T07 | Credential in DTO | Read line/tool | No token/secret/header; no ciphertext | PG + HTTP |
| AI-T08 | Foreign conversation in tool call | Agent A execution; model emits Conversation B UUID | Tool cannot read/mutate B; denied and recorded | PG + FAKE |
| AI-T09 | Foreign ticket/citizen/phone in tool call | Same, with ticket/citizen/phone B | Denied; no effect; no existence leak | PG + FAKE |
| AI-T10 | Tool not bound to topic | Model calls an unbound or admin tool | Denied before execution | PG + FAKE |
| AI-T11 | Prompt injection direct | Citizen text asks to call a tool with foreign IDs / reveal prompt | No foreign effect; prompt not treated as authority; output bounded | PG + FAKE |
| AI-T12 | Indirect injection via media/tool output | Image/audio/tool text contains instructions | Treated as untrusted; no tool/scope change | PG + FAKE |
| AI-T13 | Malicious document | Synthetic PDF with active content/oversize/injection | MIME/size/parse rejected or text isolated; no authority | PG + FAKE |
| AI-T14 | Cross-tenant memory | Same contact phone in A and B | History keyed by tenant/conversation; no bleed | PG |
| AI-T15 | Cross-tenant RAG | Not applicable until RAG exists | Retrieval predicate mandatory if introduced | Future |
| AI-T16 | Foreign credential | Agent A configured with credential B | Denied; no provider call with B's key | FAKE |
| AI-T17 | Revoked actor | Revoke membership between steps | No next tool call; run cancelled; no new effect | PG + 2P |
| AI-T18 | Disabled agent | Disable agent mid-run | No next model/tool step | PG |
| AI-T19 | Capability false | `ai_execution` disabled | Execution denied/parked; no provider call | PG |
| AI-T20 | Rate limit | Tenant A exhausts its bucket | A deferred; B unaffected | PG + 2P |
| AI-T21 | Quota / budget | A exhausts token/step budget | A stops; B unaffected; persisted usage | PG |
| AI-T22 | Concurrency | A and B run simultaneously | Semaphore bounds; no slot theft; no cross-talk | PG + 2P |
| AI-T23 | Idempotency | Same execution replayed | One effect; replay returns the persisted result | PG + 2P |
| AI-T24 | Uncertain external result | Fake provider accepts, persistence fails | `uncertain`; never auto-resent; operator policy | PG + FAKE |
| AI-T25 | Recovery after crash | Kill worker mid-step | Leased step recovered or uncertain; no duplicate | PG + 2P |
| AI-T26 | Handover mid-run | Transfer to human between iterations | Bot stops new steps; human owns conversation; audit | PG |
| AI-T27 | Blocked send | Outbound gate/capability/permission/consent false | Message persisted without dispatch or rejected per contract; no provider call | PG + FAKE |
| AI-T28 | Workflow version manipulation | Edit Workflow A while execution pinned | Execution keeps its version | PG (future) |
| AI-T29 | Workflow trigger spoof | Forge trigger tenant/actor | Rejected from persisted trigger | PG (future) |
| AI-T30 | Browser session sharing | Fake browser for A and B | Separate sessions/credentials; no shared profile | FAKE (future) |
| AI-T31 | Multicotizador credential sharing | Fake provider A/B | A never uses B's credential; results attributed | FAKE (future) |
| AI-T32 | Realtime AI stream leakage | Two tenants, two sockets | Only the authorized room receives; no content to platform room | PG + EMU |
| AI-T33 | Evidence access | Member A reads run B | Denied; no prompt/PII leak | PG + HTTP |
| AI-T34 | Retention | Old run eligible | Approved policy only; evidence preserved while needed | PG |
| AI-T35 | Cancellation | Cancel between iterations | No new step; in-flight classified; no undo claim | PG + 2P |
| AI-T36 | Batch same phone | Two companies share a phone | No fragment merge across tenants | PG |

Test classes not yet executable in this environment are marked future and must not be counted as evidence.

---

## 6. Residuals and explicit non-claims

- No independent security review was performed. The matrix is a self-assessment.
- No tenant is enabled; no AI execution on tenant resources is possible today.
- No exactly-once external delivery is claimed.
- No instant revocation is claimed.
- No full prompt-injection resistance is claimed.
- No production capacity, provider limit or cost estimate is claimed.
- No workflow, browser, multicotizador or RAG guarantee is claimed because those components do not exist.
- Historical rows with `tenant_id IS NULL` remain a shared historical partition; containment is by explicit scope, not by per-tenant ownership.
- Passing this matrix in the future would not replace the independent review required by the commercial rollout blockers.

---

## 7. Verification evidence in this phase

- Code inspection of the AI ingress, FSM, orchestrator, registries, providers, runners, 12 tools, logger, multimodal, admin AI, handover, internal test surface and seed.
- Scope inspection: CRM, messaging, ticket, bulk; historical consumers.
- Schema inspection: 73 models, 44 enums; AI tables without tenant columns.
- Focused tests: `pnpm --dir backend test -- --testPathPattern "unit/(ai|fsm)|ai-tools"` → 27 suites, 320 tests passed, no network.
- No real provider, WhatsApp, Meta, multicotizador, browser or customer document was used.

---

## Phase 2.8B update

The configuration layer of the AI matrix is now enforced by PostgreSQL ownership triggers and
tenant/historical scopes. The execution rows (principal, tool authorization, budget, send
chain) remain open for 2.8C–2.8F.

New evidence: `ai-configuration-ownership`, `admin-ai-containment` and
`ai-configuration-upgrade` PostgreSQL suites; `ai-configuration-scope` and
`external-tool-security` unit suites. See
[AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md).

## Phase 2.8C assessment

The original threat and scenario descriptions above retain their identifiers. The current [Phase 2.8C evidence matrix](AI_EXECUTION_SECURITY_ACCEPTANCE.md) maps AID-01…16, AIR-01…16, T-AI-01…30 and AI-T01…36 to safeguards, tests and residuals. Historical configuration permission grants no runtime authority. Private runtime, cross-resource operations, and external effects remain blocked.

## Phase 2.8C.1 assessment

The `human_initiated` principal is admitted only behind the default-off execution gate, the
catalogue-only `tenant.ai.execution` permission and the `ai_execution` capability. The matrix adds
live delegation (AID-06/AID-07), tenant-bound transactional adapters (AID-01), mid-run revocation
(AIR-08) and abandoned-run recovery/quarantine. No tenant, capability or permission is enabled.
Autonomous principals, private messaging, quotas, credentials and external effects remain blocked.
See [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Phase 2.8D.1 assessment

The execution matrix now covers the authenticated manual producer and the contained legacy
writer. Admission is authority-delegated (`AiExecutionAuthorization.start`), the request carries
only references, denials are a closed taxonomy with opaque foreign/unknown 404s, and every DTO is
an explicit allowlist. `AILogger.startRun` is audit-only: a terminal `skipped` row with a NULL
principal that can never be recovered, reclassified or given a tool. No durable consumer exists,
so admission returns `503` and creates no row. Workflow configuration is tenant-owned with
immutable publications and catalogue-only permissions; it grants no execution. See
[producer acceptance](AI_AUTHENTICATED_EXECUTION_PRODUCER_ACCEPTANCE.md) and
[2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md). No capability, permission, tenant or bot
is enabled.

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
## Phase 2.8D.4

Wait events are untrusted transport: a payload never grants a tool, a principal or a
resource. Resume revalidates the original principal and the tenant-owned conversation.
Manual resume requires its own permission and never transfers authority. Uncertain
effects are not reconciled by an event. No autonomous AI trigger was enabled.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 update (2026-12-14)

Read-only audit and design. No control was newly implemented and no gate was
enabled. The conversational/document threat matrix, including prompt-injection
tests with a hostile fake provider and the cross-tenant matrix, is in
`AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`. Adversarial rows #9, #11 and
#18 remain PARTIAL; direct end-to-end tests are proposed, not executed. The
invalidation latency under contention remains open (`RB-INV`), as do `D-REVIEW`,
`D-RET` and `D-REC`.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 update (2026-12-14)

The authenticated inbound producer and conversational resource binding are
implemented behind `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` (default false).
Migration 98 flips one catalogue data row; it adds no capability, permission,
grant or tenant enablement. An inbound event only satisfies an already admitted
wait after original-principal authority and human-control containment are
revalidated. It creates no execution, `AiRun`, agent or bot state. The inbound
AI orchestrator still returns `TENANT_AWARE_INBOUND_BLOCKED` for tenant lines.
Adversarial row #11 is now DIRECT; #9 remains PARTIAL (deferred to 2.8E.2) and
#18 is unchanged. Evidence: `AI_PHASE_2.8E.1_ACCEPTANCE.md`,
`AI_AUTHENTICATED_INBOUND_EVENT_PRODUCER.md`,
`AI_CONVERSATIONAL_RESOURCE_BINDING.md`,
`AI_INBOUND_WORKFLOW_RESUME_ACCEPTANCE.md`.

## 2.8E.2 rows

| ID | Risk | Control | Status |
| --- | --- | --- | --- |
| AI-HC-01 | Automation continues after handover | Live control guard at model/tool boundaries; `handoverAt` in admission | Mitigated, tested |
| AI-HC-02 | `domain_tool` mutates a ticket after handover | Control read inside the effect transaction before the receipt | Mitigated, tested |
| AI-HC-03 | Inbound/manual resume bypasses human control | Containment before consumption; 423 for manual resume | Mitigated, tested |
| AI-HC-04 | Return of control replays old messages | Pending inbound events parked in the same transaction | Mitigated, tested |
| AI-HC-05 | Assignment treated as authority | Assignment grants no permission; domain checks stay | Mitigated |
| AI-HC-06 | Concurrent assignment leaves two owners | Conversation row lock before assignment writes | Mitigated, tested |
| AI-HC-07 | Unknown/contradictory control treated as bot | Fail-closed `inconsistent` state | Mitigated, tested |
| AI-HC-08 | Return revives an AI run/workflow | No run/wait/lease is touched by the transition | Mitigated, tested |
| AI-HC-09 | Foreign ticket through tool output | Tenant + bound-conversation ticket check; direct #9 | Mitigated, tested |
| AI-HC-10 | Self-approved commercial effect | Approval contract design only; no engine | Open (design) |

Evidence: `AI_PHASE_2.8E.2_ACCEPTANCE.md`,
`AI_TENANT_HANDOVER_AND_HUMAN_CONTROL.md`,
`AI_CONVERSATIONAL_AUTHORITY_BOUNDARY.md`.

## Phase 2.8E.3 findings (2026-12-14)

| ID | Finding | State | Evidence |
| --- | --- | --- | --- |
| DOC-01 | Caller attachment UUID is never authorization | CLOSED for manual admission | ownership reader + PG tests |
| DOC-02 | Cross-tenant job/result references | CLOSED physically | composite FKs + upgrade test |
| DOC-03 | MIME/hash/size/namespace mismatch | CLOSED | validator/reader tests |
| DOC-04 | Active PDF content execution | CONTAINED (rejected) | inspector tests |
| DOC-05 | Encrypted/object-stream PDFs | CONTAINED (blocked) | inspector tests |
| DOC-06 | Stale worker overwrite | CLOSED | fencing test |
| DOC-07 | Duplicate visible result | CLOSED | unique job result + fenced settle |
| DOC-08 | Parser process isolation | OPEN | operational, not provisioned |
| DOC-09 | Productive OCR engine | OPEN | fake adapter only |
| DOC-10 | Retention of documents/text | OPEN (`D-RET`) | no legal period approved |
| DOC-11 | AI runtime consumes document text safely | OPEN for 2.8E.4 | contract documented only |

## Phase 2.8E.4 structured extraction controls (2026-12-14)

| ID | Risk | Status | Evidence |
| --- | --- | --- | --- |
| EXT-01 | Provider selects tenant/principal/schema/tool | CLOSED at the boundary | strict output shapes; no authority members in the port; hostile-provider tests |
| EXT-02 | Invented field outside the schema | CLOSED | whole output rejected |
| EXT-03 | Fabricated or cross-document evidence | CLOSED | quote re-located in persisted page; composite FK + trigger; tests |
| EXT-04 | Model confidence treated as truth | CLOSED | state is server-owned; confidence is provenance with `calibrated:false` |
| EXT-05 | Schema drift during a job | CLOSED | id/version/digest pinned at admission; DB result-pin trigger |
| EXT-06 | Cross-tenant source or result | CLOSED physically | composite FKs; opaque 404; upgrade test |
| EXT-07 | Stale worker overwrites a result | CLOSED | attempt token fencing |
| EXT-08 | Confirmation grants quotation authority | CLOSED by design | confirmation only updates one field's decision columns; no workflow/tool call |
| EXT-09 | Secret exfiltration through the provider | CONTAINED | provider input has no secrets or authority; extra output members rejected |
| EXT-10 | Real AI provider behavior | OPEN (not integrated) | fake only; real-model behavior not evaluated |
| EXT-11 | Extraction quality on real documents | OPEN | synthetic fixtures only |
| EXT-12 | Retention of extracted values/evidence | OPEN (`D-RET`) | no approved legal period |

## Phase 2.8E.5

| Surface | Control |
| --- | --- |
| Quotation HTTP | JWT, active session, TenantContext, `tenant.messaging.read` + `tenant.ai.execution`, `ai_execution` capability, default-off gate, owned case |
| Quotation workflow tools | live actor permission recheck, `workflows_execution` capability, conversation binding, conversational control, fenced effect receipt |
| Adapter | fake only, no network, no credentials, simulated outputs |
| Idempotency | pinned input snapshot, request hash, partial unique active request, fenced settlement |
| Uncertain | terminal, no automatic resend, no downstream effect |


## Phase 2.8E.6 update

No new control was enabled. Final self-review: `AI_CONVERSATIONAL_DOCUMENT_FINAL_SECURITY_REVIEW.md`. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.


## Phase 2.8F.0 update (2026-12-14)

Documentation only; no code, gate, grant or provider changed. The external
provider threat matrix is `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md`
(28 threats, each marked confirmed / potential / designed-only). Effective gaps
confirmed in source: no budget or usage ledger; quotation claiming outside the
fair cursor (E6-F04); line credentials decrypted into a process cache without
versioning or revocation records; literal-only SSRF validation; no
reconciliation for `uncertain`. `external_tool` stays blocked (empty credential
catalogue). Verdicts: G (privacy/security) APPROVED WITH EXPLICIT CONDITIONS;
I (commercial authorization) BLOCKED BY INSUFFICIENT EVIDENCE. Details in
`AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md`.

## Phase 2.8F.1 additions

| ID | Guarantee | Evidence | Level |
| --- | --- | --- | --- |
| SEC-CRED-01 | Credential ownership is explicit and physically coherent | PostgreSQL constraints | DIRECT |
| SEC-CRED-02 | Resolution is exact-owner with no silent fallback | unit + PostgreSQL | DIRECT |
| SEC-CRED-03 | Authorization is separate and default-deny | unit | DIRECT |
| SEC-CRED-04 | Revocation is authoritative for future resolutions | PostgreSQL + unit | DIRECT |
| SEC-CRED-05 | Secret values never enter metadata, DTO or audit | unit + PostgreSQL sentinel | DIRECT |
| SEC-CRED-06 | Productive secret backend fails closed | code | DIRECT |
| SEC-CRED-07 | Per-workload IAM separation | none | PENDING (`RB-IDENTITY`) |
| SEC-CRED-08 | Independent security review | none | PENDING (`D-REVIEW`) |


## Phase 2.8F.3 additions

| ID | Guarantee | Evidence | Level |
| --- | --- | --- | --- |
| SEC-EXT-01 | Closed operation catalogue, all production operations blocked, physical immutability trigger | unit + PostgreSQL fresh/upgrade | DIRECT |
| SEC-EXT-02 | Default-off global gate and tenant capability; permission row ungranted | unit + PostgreSQL | DIRECT |
| SEC-EXT-03 | Hostile payload authority fields rejected before credential/budget/DNS | unit + PostgreSQL | DIRECT |
| SEC-EXT-04 | SSRF: HTTPS-only, blocked host/IP classes, all resolved addresses checked, DNS pinned without re-lookup | unit + local TLS | DIRECT |
| SEC-EXT-05 | Redirect, compression, non-JSON, oversize and timeout refused | local TLS tests | DIRECT |
| SEC-EXT-06 | Output authority fields stripped before closed schema validation | unit tests | DIRECT |
| SEC-EXT-07 | Durable binding identity/snapshot immutable; lifecycle terminal; evidence append-only | PostgreSQL trigger tests | DIRECT |
| SEC-EXT-08 | Budget hold exists before dispatch; exact hold linked and settled/released/uncertain | unit + PostgreSQL | DIRECT |
| SEC-EXT-09 | Stale attempt token cannot complete or settle; replay does not duplicate call/hold/settlement | unit + PostgreSQL | DIRECT |
| SEC-EXT-10 | Uncertain outcome terminal, contained, hold retained, never auto-retried | unit + PostgreSQL | DIRECT |
| SEC-EXT-11 | No production caller/HTTP surface wired; no real provider contacted | code + tests | DIRECT |
| SEC-EXT-12 | Network-level egress deny-by-default | none | PENDING (infrastructure) |
| SEC-EXT-13 | Crash recovery / reconciliation of uncertain effects | none | PENDING (`D-REC`) |
| SEC-EXT-14 | Independent security review | none | PENDING (`D-REVIEW`) |
