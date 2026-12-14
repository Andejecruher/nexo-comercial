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
