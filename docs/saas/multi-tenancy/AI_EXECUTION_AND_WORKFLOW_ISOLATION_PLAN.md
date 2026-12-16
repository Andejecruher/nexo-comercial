# AI Execution and Workflow Isolation Plan (Phase 2.8, design only)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Phase:** 2.8A output. No checkpoint below is implemented. No code, schema or migration was changed.
**Constraints preserved:** no tenant enabled, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`, no real AI provider call, no real WhatsApp send, no Meta production query, no browser with productive credentials, no multicotizador query, no new dependency, broker, vector database or workflow engine.

This plan defines the contracts that must exist before any AI tool can touch a private tenant resource. It reuses the Phase 2.7 guarantees and does not replace them.

Related documents:

- [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md) — effective state and defects.
- [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) — components, tools, models, routes.
- [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md) — authorization matrix and test matrix.
- [AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md](AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md) — document-to-quotation case.

---

## 1. Design principles (non-negotiable)

1. **The agent is not a privileged user.** An AI run is a principal with a persisted owner, not a global actor.
2. **The model is not an authority.** Tool names, arguments, scopes, tenant IDs and permissions proposed by the model are untrusted input.
3. **A run is not an authorization.** Authorization is per tool call, re-read from persisted state before the effect.
4. **Configuration is not authority.** An agent configuration selects capabilities; it does not grant them.
5. **No implicit tenant.** A missing owner is never "historical by accident" and never "default tenant".
6. **No infrastructure super-scope.** `infrastructure` has a closed operation catalog with no commercial powers.
7. **No invented human.** An automated run is represented by an automation/agent principal, never by a fake user.
8. **No prompt as boundary.** System prompts and guardrails are defense in depth, never the security boundary.
9. **No parallel engine.** Workflows and automations reuse jobs, outbox, fairness, admission and scopes.
10. **No external effect without evidence.** An uncertain external result is quarantined, never auto-replayed.
11. **Least privilege, default deny.** Unknown capability, permission, agent, tool, workflow or tenant state denies.
12. **One owner per artifact.** Definition, version, execution, step, credential, result and trigger each have an explicit owner.

---

## 2. Target ownership model

Three distinct layers must not be conflated:

| Layer | Artifacts | Owner | Authority |
| --- | --- | --- | --- |
| Configuration | Agent, topic, prompt, tool definition, bindings, workflow definition/version, trigger definition | Tenant (or platform catalogue as read-only template) | Manage permission + tenant context; no execution authority |
| Execution | AI execution, step, tool invocation, workflow execution, attempt, cancellation | Tenant derived from the trigger and persisted immutable | Execution permission + capability + resource ownership |
| Evidence | Run record, tool-call record, result, artifact, audit event | Derived from execution (immutable) | Read permission only; never an authorization source |

Rules:

- A configuration row never grants execution. An execution row never grants configuration rights.
- Evidence is append-only for security-relevant fields; results may be updated only by the owning attempt token.
- A platform-global catalogue, if kept, is read-only for tenants and must be explicitly copied or overridden into a tenant-owned instance. A tenant cannot mutate a shared definition.
- Ownership is **direct** when an artifact is queried or written independently (agent, tool, workflow definition, execution). It is **derived** when the artifact cannot exist without an owned parent (tool call, step, binding) and access always goes through that parent. Derived ownership still requires the parent relation in every query; it is not a substitute for the parent check.
- `tenantId` is never added indiscriminately to a table whose access is always through an owned parent, but sensitive evidence (run, tool call, result) benefits from an immutable denormalized owner for retention, analytics and incident queries.

---

## 3. AI principal model

A principal is the identity under which an execution acts. It is not a user row, not a role, not an agent configuration and not a scope.

```mermaid
flowchart TD
  TRIGGER{Trigger} -->|verified inbound line| PROVIDER[Provider event principal]
  TRIGGER -->|tenant user action| HUMAN[Human operator principal]
  TRIGGER -->|workflow / schedule / webhook| AUTOMATION[Automation principal]
  TRIGGER -->|maintenance cron| INFRA[Infrastructure principal]
  PROVIDER --> AGENT[AI agent delegation]
  HUMAN --> AGENT
  AUTOMATION --> AGENT
  AGENT --> CONTEXT[AI execution context]
  CONTEXT --> AUTHZ[Per-call authorization]
  AUTHZ --> EFFECT[Effect]
```

| Principal kind | Who it represents | Required identity | Allowed authority | Forbidden |
| --- | --- | --- | --- | --- |
| `human_operator` | A real tenant member | `tenantId`, `userId`, `membershipId`, current permissions | Configure agents/workflows, start a run if permitted | Impersonating another member, platform role as tenant authority |
| `ai_agent_act` | An AI agent acting for a verified trigger | `agentId`, `agentConfigVersion`, `executionId`, delegated trigger identity | Only operations authorized by the trigger owner and the agent's tool grants | Self-granting tools, choosing its tenant, acting after revocation |
| `automation` | A workflow/schedule/webhook automation | `tenantId`, `workflowId`, `workflowVersionId`, `triggerEventId`, `automationId` | Only the workflow's persisted steps and permissions | Inventing a human actor, using `infrastructure` as commercial authority |
| `provider_event` | A verified external provider event | Verified line, provider identity, event ID, signature evidence | Start an inbound turn for that line's owner | Choosing another tenant/line, reading other lines |
| `platform_admin` | A real platform administrator | `userId`, platform role/permissions | Configure platform catalogue, operate explicit platform surfaces | Being used as tenant principal inside a run |
| `infrastructure` | Internal maintenance | Closed operation from `INFRASTRUCTURE_OPERATIONS` | Claim, recover, publish, retention, reconcile | Any commercial effect, any tenant resource mutation |
| `historical_compat` | Legacy data path | Explicit `platform_historical` scope | Only rows with owner NULL | Any tenant row, any new tenant-bound effect |

Rules:

- The principal is persisted at execution creation and is immutable.
- The principal's authority is re-evaluated at each tool call; it is not a cached permission list.
- An agent may act **on behalf of** a trigger (for example an inbound message) but the trigger's owner is the tenant authority. The agent cannot exceed it.
- A workflow principal is not a human. It has no personal permissions; it has the workflow's configured operation grants, checked against the tenant and the resource.
- A platform administrator configuring an agent is not thereby a principal of the agent's executions.
- `infrastructure` never authorizes a business operation.

---

## 4. AI execution context contract

The context is a discriminated union, branded and validated like `DurableJobContext`. It describes origin and ownership; it **grants nothing**.

```mermaid
flowchart LR
  INPUT[Persisted trigger row] --> RESOLVE[Resolver: line/tenant/membership/agent/workflow]
  RESOLVE --> VALIDATE[Validate trigger state and resource ownership]
  VALIDATE --> AUTHZ[Re-read current authorization]
  AUTHZ --> BUILD[Build context through factory]
  BUILD --> RUN[AI execution]
  RUN --> CALL[Each tool call re-reads authorization]
```

### 4.1 Common fields

| Field | Required | Meaning | Source |
| --- | --- | --- | --- |
| `kind` | always | Trigger discriminant | Factory |
| `executionId` | always | Unique execution identity, generated server-side | Factory |
| `correlationId` | always | Trace across inbox/outbox/logs | Persisted event |
| `createdAt` / `authorizedAt` | always | DB-clock timestamp | PostgreSQL |
| `attempt` / `attemptToken` | always for effectful runs | Fence against a late writer | Claim operation |
| `agentId` | when an agent runs | Agent identity | Persisted line/agent resolution |
| `agentConfigVersion` | when an agent runs | Immutable configuration version or snapshot hash | Configuration read at start |
| `model` / `provider` | when a model call is possible | Declared model identity | Agent configuration, validated against a server catalog |
| `operation` | when a tool/workflow runs | Closed operation name | Tool registry, server-side |
| `resourceId` | when the operation targets one resource | Persisted target identity | Resolved server-side, never model input |
| `budget` | always | Max steps, tool calls, duration, tokens, cost | Server policy |
| `deadline` | always | Absolute deadline | Server policy |

### 4.2 Discriminants

| Kind | Extra required fields | Extra forbidden fields | Notes |
| --- | --- | --- | --- |
| `inbound_provider` | `providerIdentity`, `communicationLineId`, `conversationId`, `inboxEventId`, `ownerTenantId` (nullable only for an explicit historical line) | `userId`, `membershipId` (unless a human agent is involved in the same execution) | The line is the authority; payload tenant is ignored |
| `human_initiated` | `ownerTenantId`, `actorUserId`, `membershipId`, `conversationId?`, `resourceId?` | `providerIdentity` as authority | Permissions re-read from membership |
| `automation` | `ownerTenantId`, `automationId`, `workflowId`, `workflowVersionId`, `triggerEventId` | `userId` invented as actor | The workflow's grants are checked, not a user's |
| `platform_maintenance` | `operation` from a closed catalog | `ownerTenantId`, commercial operation | No business effect |
| `historical_compat` | `scope: platform_historical`, explicit operation | tenant owner, "default tenant" | Only owner-NULL rows |

### 4.3 Explicitly forbidden in any AI context

- JWT, refresh token, session ID as authority, API keys, OAuth tokens, WhatsApp tokens, browser cookies.
- A permission list proposed by a model or by the request.
- A `tenantId` produced by the model, the prompt, the document or the tool output.
- A `conversationId`, `ticketId`, `citizenId` or `workflowId` taken from model output as the execution target.
- An unvalidated `agentId` or tool ID.
- `infrastructure` as a fallback for a missing AI kind.
- A `historical` fallback for a tenant-owned row.

The context may carry a `lineId`, but line ownership is re-read; it may carry a `conversationId`, but the conversation's tenant/line is re-read and must agree.

### 4.4 Persistence and lifecycle

The execution record must persist: tenant owner (immutable), principal kind, trigger kind and trigger row ID, agent and config version, conversation/line when applicable, workflow/version when applicable, operation, resource, correlation, attempt token, budget/deadline, state, result summary, error class, uncertain flag, created/started/finished timestamps. It must not persist credentials or full prompts by default.

States: `pending → claimed → running → (succeeded | failed | cancelled | blocked | uncertain)`. A lease-expired `running` row with an effect attempt and no external reference becomes `uncertain`, never `pending`. Only an explicit, audited recovery policy may move it.

---

## 5. Tool authorization boundary

Every tool call passes the same pipeline. The model proposes; the backend decides.

| # | Step | Inputs | Failure behavior | Current state |
| --- | --- | --- | --- | --- |
| 1 | Model proposes tool call | Tool name + arguments | Malformed call is dropped and logged | Exists |
| 2 | Identify the tool instance | Topic/agent/version persisted binding, not model name alone | Unknown or inactive tool → deny | Partial (name allowlist) |
| 3 | Validate parameters against the server schema | Strict Zod; bounded strings/arrays/objects; UUID formats | Invalid → deny, no effect | Partial |
| 4 | Reconstruct persisted context | Execution row, conversation, line, tenant, workflow | Missing/inconsistent → deny | Does not exist |
| 5 | Verify principal and delegated authority | Principal kind, trigger owner, agent grant | Mismatch → deny | Does not exist |
| 6 | Verify target ownership | Resource tenant/line/conversation equals execution owner | Mismatch → opaque deny, no existence leak | Partial (historical scopes) |
| 7 | Verify permission and capability | Tenant membership permission, module capability, tenant status, membership status, user status | Missing → deny | Does not exist |
| 8 | Apply domain rules | FSM state, ticket state/assignment, consent/exclusion, department membership, document MIME | Invalid → domain error, no effect | Partial |
| 9 | Apply quota and coordination | Rate bucket, semaphore, admission, per-execution budget | Unavailable → defer or deny, never local unlimited fallback | Does not exist |
| 10 | Execute through a contextualized domain service | Scoped repository/service bound to the verified owner | Any exception → classify, never retry blindly | Partial (historical services) |
| 11 | Record result and evidence | Attempt token, outcome class, external reference, duration, error class | Late writer cannot overwrite | Partial (`ai_tool_call` only) |

Hard rules:

- The tool instance is selected from the **persisted** agent/topic/version binding. The model cannot select a tool that is not bound, a historical tool, an administrative tool or a tool from another tenant.
- Model-supplied `conversationId`, `ticketId`, `citizenId`, `tenantId`, `departmentSlug`, `phone`, `url` or `workflowId` is either removed from the schema or validated against the execution context. When the operation needs a target, the backend resolves it from persisted state.
- A tool call has its own `toolInvocationId` and attempt identity. A duplicate proposal with a different idempotency identity is a new decision, not a retry.
- A tool that produces an external effect must persist its intent and idempotency identity **before** the call and must classify the result as succeeded, failed-before-effect, or uncertain.
- A blocked or denied call is recorded with a reason code. It does not consume the retry budget of a provider error.
- Tool output is untrusted data for the model and untrusted input for the next tool. It is bounded, redacted and labelled.

---

## 6. Permissions and capabilities

ADR-001 and ADR-002 require separate platform RBAC and tenant RBAC, and separate capability from permission. The AI domain currently has neither a tenant permission nor a capability.

Candidate operation families (conceptual, not approved):

| Operation family | Candidate permission | Candidate capability |
| --- | --- | --- |
| Read agent catalog and own config | `tenant.ai.agents.read` | `ai_agents` |
| Create/update/delete agents, topics, prompts, bindings | `tenant.ai.agents.manage` | `ai_agents` |
| Read tools and own tool config | `tenant.ai.tools.read` | `ai_tools` |
| Create/update/delete tools, credentials references | `tenant.ai.tools.manage` | `ai_tools` |
| Read workflows and versions | `tenant.ai.workflows.read` | `ai_workflows` |
| Create/update/delete workflow definitions | `tenant.ai.workflows.manage` | `ai_workflows` |
| Execute an AI run / workflow | `tenant.ai.execute` | `ai_execution` |
| Read run results and evidence | `tenant.ai.results.read` | `ai_execution` |
| Manage provider credentials | `tenant.ai.credentials.manage` | `ai_credentials` |

Rules:

- No universal `ai.*` grant that reaches every business service.
- Owner receives nothing automatically.
- A capability never substitutes for a permission; a permission never enables a module.
- Platform `ai.view`/`ai.create` stay platform-only for the platform catalogue or are retired from tenant operations.
- Every new permission is a catalogue row, not an automatic grant; no grant is created in 2.8A.
- The final names and split are decided in 2.8B/C with negative tests.

---

## 7. Quotas and coordination

Reuse, do not duplicate:

| Dimension | Mechanism | Key | Policy |
| --- | --- | --- | --- |
| Model calls per tenant | `DistributedRateLimiter` | tenant + provider + model class | Refill/DB clock; fail closed |
| Model calls per agent | same | tenant + agent | Prevents one agent starving a tenant |
| Concurrent model calls | `DistributedSemaphore` | global + tenant + provider | Lease above provider timeout |
| Concurrent tool calls | same, separate resource | global + tenant + agent | External effects need a longer TTL |
| AI-originated outbound | `OutboxAdmissionService` + tenant outbound path | tenant | Depth limit; no bypass |
| Durable AI jobs | `TenantWorkScheduler` / `FairWorkSelector` | tenant | Only if AI becomes queue-based |
| Per-execution | Context budget | execution ID | Max steps/tool calls/duration/tokens/cost |

The token bucket is a budget, not an authorization boundary. Capacity values must come from a documented policy, not invented numbers. No AI scheduler is created in 2.8A.

Token usage must be persisted per execution (prompt, completion, total, provider, model) and attributed to a tenant. Billing is out of scope; cost accounting is not.

---

## 8. Revocation and cancellation

| Moment | What must happen | What cannot be claimed |
| --- | --- | --- |
| Before run starts | Re-read tenant, membership, permission, capability, agent, line, resource; deny if any fails | n/a |
| Model request in flight | Abort signal; mark request cancelled; provider may still have processed it | Cannot know whether the provider generated a response |
| Tool call proposed | Re-read authorization before the call; deny if revoked | Model may have already seen the proposal |
| Tool call authorized, not started | Attempt token check; no effect | n/a |
| Local operation persisted | Transactional result; can be compensated only by a domain operation | Not an automatic rollback |
| External operation started | Persist attempt before the call; on revocation, do not start a new one; classify in-flight as uncertain if no reference | Cannot undo the external effect |
| Result uncertain | Quarantine; no auto-resend; operator policy required | Cannot claim exactly-once |

Sources of revocation to honor: tenant suspended/disabled, membership suspended, user deactivated, permission removed, capability disabled, agent disabled, tool disabled, workflow disabled, credential rotated, conversation transferred to human, execution cancelled, session revoked (for human-initiated). Reuse the 2.7E invalidation events for cached authorization; the AI execution must still re-read the database at the decision point.

Cancelling a run stops **new** steps. It does not undo persisted local effects or external effects already started.

---

## 9. Idempotency, recovery and uncertain effects

Required identities:

| Identity | Purpose | Persistence |
| --- | --- | --- |
| `executionId` | One logical AI execution | AI execution row |
| `stepId` | One ReAct iteration | Step row or step counter with attempt |
| `toolInvocationId` | One tool decision | Tool invocation row |
| `idempotencyKey` | One effect intent | Domain row/outbox unique key |
| `attemptToken` | Fence a late writer | Claim row, random per attempt |
| `externalReference` | Provider's proof of effect | Tool invocation row |

Recovery rules:

- A crash before any effect attempt: safe to retry.
- A crash after a local transaction: read the persisted result; never repeat.
- A crash after an external attempt with a provider reference: reconcile by reference; never resend.
- A crash after an external attempt without a reference: `uncertain`; no automatic resend; an approved operator procedure with evidence.
- A timeout is not a failure proof.
- A name/phone/date match is not proof of identity of an external effect.
- Re-running a whole AI turn must not repeat tool effects: the execution identity must be reused or the prior tool invocations recognized.

---

## 10. Workflow and automation ownership

No workflow engine exists. If one is introduced, it must not be a second job system.

Ownership matrix:

| Artifact | Owner | Mutability | Access rule |
| --- | --- | --- | --- |
| Definition | Tenant | Versioned | Read/manage permission |
| Version | Tenant | Immutable once used | Execution pins a version |
| Configuration | Tenant | New version | Manage permission |
| Execution | Tenant + trigger + principal | Immutable owner | Read results permission |
| Step | Derived from execution | Attempt-fenced | Through execution |
| Input | Execution | Immutable snapshot | Minimized, no secrets |
| Output | Execution | Append-only per attempt | Redacted evidence |
| Credential | Tenant (or platform for platform services) | Versioned/rotated | Never in context or prompt |
| Result | Execution | Terminal state | Read permission |
| Artifact | Execution/tenant | Immutable or versioned | Signed access, owner check |
| Trigger | Tenant | Versioned definition | Execution re-reads it |

Rules:

- An execution pins an immutable definition version. Editing a definition never changes a running execution.
- A trigger is data, not authority. A scheduled automation does not acquire authority by being scheduled.
- A workflow cannot trigger itself recursively without a cycle guard and a budget.
- Cross-tenant references are rejected by composite ownership, not by application-only checks.
- Credentials are resolved server-side by the adapter; the model never receives them.

Bot activation/deactivation ownership: the conversation and the bot state are tenant resources. A tenant AI operation must be authorized by the AI execution context, the tenant membership permission and the bot capability (to be defined). The historical bulk worker and global handover routes remain historical-only. No tenant bot action is enabled in 2.8A.

---

## 11. Checkpoints 2.8B–2.8H

The division below is adjusted to the components that actually exist. Each checkpoint is design-first, test-gated and does not enable the next one.

### 2.8B — AI Agent Data Ownership and Configuration Isolation

| Field | Contract |
| --- | --- |
| Objective | Give the AI configuration graph an explicit owner and scope every configuration surface; keep execution blocked. |
| Dependencies | 2.8A; ADR-001/002; table classification; tenant context; authorization invalidation. |
| Files | `backend/prisma/schema.prisma`; `backend/src/{ai/registry,controllers/admin-ai*,repositories/admin-ai*}`, `backend/src/routes/{admin-ai,ai-agents}`, tenant membership/capability catalogs, seeds. |
| Models | AI configuration models (`ai_agents`, `ai_topics`, `ai_prompts`, `ai_tools`, `ai_topic_tools`, `ai_agent_topics`) and `communication_lines` boundary. Execution models are read-only in this checkpoint. |
| Migrations proposed | Additive ownership and constraints only: owner column(s)/relations, composite FKs, tenant-leading indexes, explicit historical partition, immutability where required. Exact shape deferred to the 2.8B design. |
| Functional changes | Scoped configuration reads/writes; tenant-aware admin or platform-with-explicit-tenant-selector; minimized DTOs; no AI turn on tenant lines. |
| Containment | Keep `TENANT_AWARE_INBOUND_BLOCKED` and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`; no AI capability. |
| Permissions | Catalogue only if approved; no grant. |
| Capabilities | Design only; no AI capability row. |
| Tests | Two tenants A/B; dual user; Owner without AI permission; platform admin without tenant authority; cross-UUID read/update; credential redaction; historical partition preserved; admin line mutation denied without authority. Disposable PostgreSQL + HTTP. |
| Acceptance | No configuration row of Tenant B is readable or mutable by Tenant A; no credential material in DTOs; historical rows preserved; all existing AI/FSM unit tests still pass. |
| Risks | Shared agent compatibility; tenant lines created before ownership; migration of global rows; platform catalogue decision. |
| Blockers | Product decision on shared vs tenant-owned agents; RB-AI-TENANCY; D-REVIEW for commercial. |

### 2.8C — AI Execution Context and Tool Authorization

| Field | Contract |
| --- | --- |
| Objective | Implement the AI principal/execution identity and the per-call authorization boundary; enable at most one private read-only tool after its matrix passes. |
| Dependencies | 2.8B; durable job context; scoped repositories; authorization invalidation; session policy. |
| Files | `backend/src/services/jobs/durable-job-context.ts` (AI kind); `backend/src/ai/{services/ai.service.ts,orchestrator/orchestrator.ts,runners/*,registry/*,logging/*}`, `backend/src/services/orchestrator/*`, `backend/src/services/tenants/*`, new AI execution service/repository, tests. |
| Models | AI execution and tool-invocation ownership; `ai_runs`/`ai_tool_calls` extended or superseded; relations to inbox/conversation/line/agent/workflow. |
| Migrations proposed | Additive execution identity/ownership/attempt/budget fields and constraints. No destructive change. Exact shape deferred. |
| Functional changes | Resolve persisted context; bind tool inputs; remove model-controlled resource selectors; per-call tenant scope; classify outcomes; no tenant send. |
| Containment | Only one read-only private tool enabled; messaging and mutations remain blocked; historical path preserved. |
| Permissions | `tenant.ai.execute` and `tenant.ai.results.read` only if approved; negative tests. |
| Capabilities | `ai_execution` design; no enablement. |
| Tests | Manipulated tool call with foreign conversation/ticket/citizen; prompt injection; revoked actor between iterations; agent disabled; tenant suspended; capability false; two workers; idempotency; uncertain effect. Disposable PostgreSQL + HTTP. |
| Acceptance | A tool can only act on the execution's owner and resource; a denied call produces no effect; a late writer cannot overwrite; no cross-tenant read/write by UUID/phone; the read-only tool's full matrix passes. |
| Risks | Context propagation through the FSM; historical compatibility; tool schema changes; prompt injection still possible but bounded. |
| Blockers | RB-AI-CONTEXT; AIR-01/AIR-02; no tenant AI capability. |

### 2.8D — Tenant-aware Workflows and Automation

| Field | Contract |
| --- | --- |
| Objective | Define and implement durable workflow/automation ownership and triggers, including bot activation authorization, without a second engine. |
| Dependencies | 2.8C; durable job context; outbox; fairness; admission; bot state. |
| Files | New workflow domain services/repositories/routes; `backend/src/services/{jobs,events,concurrency}`, `backend/src/ai/fsm`, bulk bot action policy, tests. |
| Models | Workflow definition/version/execution/step/trigger/artifact ownership; bot operation audit. |
| Migrations proposed | Additive workflow tables or reuse of existing durable job tables; ownership FKs; immutable version snapshot. Exact shape deferred; no workflow model exists today. |
| Functional changes | Trigger registry; version pinning; step execution as durable job items; cycle/budget guards; bot activate/deactivate only through an authorized AI/workflow context. |
| Containment | All workflows disabled by default; no tenant bot operation until its matrix passes. |
| Permissions | Workflow read/manage/execute candidates; bot operation permission. |
| Capabilities | `ai_workflows`; bot operation capability. |
| Tests | Tenant A/B definitions and executions; run pinned to old version after edit; trigger spoof; recursive trigger; bot action authorized/denied; handover race. |
| Acceptance | No execution uses another tenant's definition/version/credential; no trigger grants authority; no cycle escapes budget; bot state changes only through an authorized principal. |
| Risks | Over-engineering before real workflow needs; FSM confusion; bot state races. |
| Blockers | RB-BOT; product workflow requirements; D-REVIEW. |

### 2.8E — Messaging, Handover and Document Integration

| Field | Contract |
| --- | --- |
| Objective | Connect AI results to authorized tenant messaging, handover and document processing with tenant ownership. |
| Dependencies | 2.8C/D; TenantOutboundMessagingService; private media; tickets; handover. |
| Files | `backend/src/ai/{services,fsm,tools}`, `backend/src/services/{tenants,media,whatsapp,tickets,orchestrator}`, document pipeline, routes, tests. |
| Models | AI-originated outbox ownership; document/attachment ownership; handover audit; AI result artifacts. |
| Migrations proposed | Additive only; reuse `outbox_events` tenant ownership and private media. Exact shape deferred. |
| Functional changes | AI reply via tenant outbound service; handover as a domain operation; document received → private attachment → extraction → validated data; no document grants authority. |
| Containment | Outbound gate stays false; document pipeline disabled for tenants until tested; no real documents. |
| Permissions | `tenant.ai.execute`, `tenant.messaging.send`, ticket/handover permissions. |
| Capabilities | `ai_execution`, `messaging_outbound`, `tickets`, `messaging_media`. |
| Tests | Send blocked when gate/capability/permission/consent fails; handover mid-run; document A/B ownership; prompt injection in document; oversized/malformed file; cross-tenant storage key; outbox owner. |
| Acceptance | Every AI send passes the tenant chain; no AI document from A reaches B; handover is audited; uncertain sends quarantine. |
| Risks | TOCTOU before send; document parser vulnerabilities; handover race. |
| Blockers | D-CONSENT/D-OPTOUT; document provider contracts; multicotizador absent. |

### 2.8F — AI Quotas, Credentials and External Effects

| Field | Contract |
| --- | --- |
| Objective | Bound AI consumption and external effects; make credentials tenant/provider owned; harden SSRF and recovery. |
| Dependencies | 2.8C/E; distributed rate limiter; semaphore; admission; secret management. |
| Files | `backend/src/ai/providers/*`, `backend/src/services/{rate-limit,concurrency,events,tenants}`, external tool runner, env config, tests. |
| Models | AI usage/cost records; credential references; external effect evidence. |
| Migrations proposed | Additive usage/evidence fields or tables; no plaintext secret column. Exact shape deferred. |
| Functional changes | Token/cost accounting; AI rate policies; semaphores; per-tenant/provider credentials; closed credential catalog; mandatory allowlist/redirect validation; response caps; attempt fence for external tools. |
| Containment | No tenant enabled; fake providers only; no real token spend. |
| Permissions | Credential management; execution. |
| Capabilities | `ai_credentials`; `ai_execution`. |
| Tests | Two tenants exhaust budgets independently; provider key A never used by B; SSRF redirect/DNS/private host/metadata; oversized response; uncertain external result; retry does not duplicate. |
| Acceptance | No tenant can consume another's budget/credential; no SSRF to private/metadata; uncertain never auto-resent; all limits fail closed. |
| Risks | Provider contracts unknown; capacity values; secret migration. |
| Blockers | RB-LIMITS; provider policy; D-REVIEW. |

### 2.8G — Security, Recovery and Observability

| Field | Contract |
| --- | --- |
| Objective | Make AI evidence safe, bounded and operable; define cancellation and recovery policy. |
| Dependencies | 2.8C–F; operational observability; retention. |
| Files | AI logger/evidence, retention service, observability, recovery runbook/service, tests. |
| Models | AI evidence retention/redaction; recovery audit. |
| Migrations proposed | Additive indexes/owner fields for retention; no destructive purge without policy. Exact shape deferred. |
| Functional changes | Redacted evidence, retention periods (pending approval), AI lifecycle metrics, cancellation, uncertain quarantine and approved recovery. |
| Containment | Dry-run retention; no automatic destructive cleanup. |
| Permissions | Results read; recovery admin. |
| Capabilities | `ai_execution`. |
| Tests | Sensitive fields redacted; retention preserves evidence; cancelled run stops new steps; uncertain cannot be auto-resumed; metrics labels bounded. |
| Acceptance | No credentials/full documents in logs; no AI evidence deleted while needed; cancellation semantics proven; recovery requires evidence. |
| Risks | Legal periods unknown; product policy. |
| Blockers | D-RET; D-REC; D-REC-REVOKED. |

### 2.8H — Security Verification and Final Acceptance

| Field | Contract |
| --- | --- |
| Objective | Adversarial verification of the AI domain and final technical acceptance. |
| Dependencies | All previous checkpoints. |
| Files | Full AI test matrix, docs, acceptance report. |
| Models | No new model; schema acceptance. |
| Migrations proposed | None in 2.8H unless a verified defect requires an additive fix with its own review. |
| Functional changes | Only verified defect corrections. |
| Containment | No tenant enabled; outbound gate false. |
| Permissions | No new grants. |
| Capabilities | No new enablement. |
| Tests | Two-tenant PostgreSQL, two workers, Pub/Sub emulator, fake AI/multicotizador/browser providers, prompt injection, malicious documents, cross-tenant UUID/phone, revocation, quotas, idempotency, uncertain recovery, handover, blocked send. |
| Acceptance | No open High/Critical AI isolation defect; every claimed guarantee has executable evidence; residual risks documented; independent review still separate. |
| Risks | Environment limits; no independent reviewer. |
| Blockers | D-REVIEW; commercial blockers remain. |

---

## 12. Test strategy (summary)

Full matrix: [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md) §5.

Fixtures: Tenant A, Tenant B, dual-membership user, Owner without operational permissions, Agent A/B, Workflow A/B (future), Conversation A/B, synthetic Document A/B, independent fake credentials, fake AI provider, fake multicotizador, fake browser, disposable PostgreSQL, two worker processes, Pub/Sub emulator.

Every test asserts both the positive (authorized path works) and the negative (foreign UUID, phone, tool name, tenant, workflow version, credential, revoked actor are denied with no effect).

Mandatory infrastructure by scenario:

| Scenario | Required |
| --- | --- |
| Ownership and cross-tenant reads/writes | Disposable PostgreSQL + HTTP |
| Tool-call manipulation, prompt injection | Unit/integration with fake provider + PostgreSQL |
| Two workers / concurrency / idempotency | Two processes + PostgreSQL |
| Rate limiting / quotas / semaphore | PostgreSQL + two processes |
| Realtime stream / invalidation | Pub/Sub emulator |
| Document extraction | Synthetic files + fake OCR provider |
| Multicotizador / browser | Fake provider (no real service) |
| Blocked send | Fake WhatsApp provider + capability/gate tests |

No test uses real customer documents, productive credentials, real AI tokens, Meta production, real WhatsApp sends or real multicotizador.

---

## 13. Acceptance criteria for the AI domain

1. Every AI configuration artifact has an explicit owner; a tenant cannot read or mutate another's.
2. Every execution has a persisted principal, tenant, trigger, agent/config version and budget; none is derived from model output.
3. Every tool call is authorized per call against persisted state; model arguments cannot select a resource outside the execution.
4. No AI tool reaches a private tenant resource until its full two-tenant matrix passes.
5. AI-originated messages use the tenant outbound chain; no bypass.
6. No AI credential is global when a tenant owns the provider relationship; no secret reaches the model, prompt, log or DTO.
7. AI work is rate limited, concurrency limited and budgeted per tenant; one tenant cannot starve another.
8. Cancellation stops new steps; uncertain external effects are quarantined; no auto-resend.
9. Workflows and automations have immutable versions, explicit owners and triggers that grant no authority.
10. Documents are private media; extracted text is untrusted; no document grants authority.
11. Evidence is redacted, retained per approved policy and queryable only with permission.
12. All claims are backed by executable tests; unverified claims are marked as such.

---

## 14. Explicit non-goals and open decisions

Non-goals for 2.8A:

- Implement 2.8B or any later checkpoint.
- Add fields, models or migrations.
- Enable AI on tenant conversations.
- Enable bots, tools or workflows.
- Create AI permissions or capabilities.
- Add dependencies, brokers, vector databases or workflow engines.
- Call real providers, WhatsApp, Meta, multicotizador or browser sessions.
- Modify `docker_nuke.sh` or personal configuration.

Open decisions for 2.8B/C:

1. Shared platform agent catalogue vs tenant-owned agent instances.
2. Whether `AiRun`/`AiToolCall` are extended or replaced by an execution/step/invocation model.
3. Whether AI evidence keeps full prompt snapshots or redacted hashes plus excerpts.
4. AI capability granularity and permission names.
5. Token/cost budget policy and provider credential ownership (tenant vs platform).
6. Whether inbound tenant AI is enabled at all in 2.8, and under which capability.
7. Bot activation permission and whether it requires human confirmation.
8. Document extraction provider and whether document text may enter the model context.
9. Workflow engine scope: reuse durable jobs only vs a small declarative step model.
10. Uncertain external effect recovery policy and its approver.

---

## 15. Phase 2.8B execution record

2.8B is implemented at the configuration layer:

- Ownership decision recorded in [ADR-005](ADR-005-ai-configuration-ownership.md).
- Additive migration `00000000000089_ai_configuration_ownership`.
- Scoped configuration repository and registries; tenant and historical admin surfaces.
- DTO redaction and external tool containment.
- Two-tenant PostgreSQL/HTTP matrix, upgrade test and full regression.

It does **not** deliver the AI principal, durable execution identity, per-call tool
authorization, workflows, automations, RAG, embeddings, browser automation, multicotizador,
AI quotas or the messaging integration. 2.8C was partially delivered by the checkpoint below.

## Phase 2.8C implementation checkpoint

Reuse `AiRun`/`AiToolCall` and admit only persisted historical inbound turns. The runtime requires a scope and revalidates policy on each operation. Future principal producers, private permission/capability activation, workflow integration and external coordination remain blocked. See [ADR-006](ADR-006-ai-execution-principal-and-delegation.md) and the [acceptance record](AI_EXECUTION_SECURITY_ACCEPTANCE.md).

## Phase 2.8C.1 checkpoint — private delegation and recovery

Adds the `human_initiated` principal behind a default-off global gate, the catalogue-only
`tenant.ai.execution` permission and the `ai_execution` capability. Delegation is live: actor
membership, roles, permissions, tenant status and capability are re-read in the executing
transaction. Transaction-bound tenant adapters cover CRM, tickets, departments and handover, and
commit the local effect with its receipt atomically. `AiRunRecovery` contains abandoned runs,
preserves completed effects and budgets, fences stale attempts and quarantines ambiguous evidence.

Autonomous producers, private messaging, quotas, credentials, workflows and commercial enablement
remain blocked. 2.8D may proceed only on the conditions recorded in the
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Phase 2.8D.0 checkpoint — producer and workflow architecture (design only)

No code, schema, migration or flag changed. The checkpoint produced:

- [authenticated producer design](AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md): producer
  inventory, HTTP contract, manual semantics, idempotency and prerequisites;
- [workflow engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md) and
  [ADR-007](ADR-007-bounded-postgresql-workflow-engine.md): a bounded PostgreSQL engine, step
  catalog, scheduling, budgets, waiting and observability;
- [ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md),
  [execution and recovery contract](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
  [authorization and trigger policy](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md) and
  [security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md).

Verified constraints: only `historical_compat` has a production producer; `human_initiated` has
none; `AILogger.startRun` is still a second `AiRun` writer; no 90 → 91 upgrade suite exists; and
`ai_runs.source_message_id` uniqueness limits the MVP to one AI step per execution. No tenant,
capability, permission, workflow or trigger is enabled.

## Phase 2.8D.2 update

The deterministic workflow runtime now exists (`WorkflowExecution`,
`WorkflowStepExecution`, `WorkflowStepAttempt`) with durable admission, claims,
leases, fencing, checkpoints and recovery. It does **not** consume `AiRun`
work: the AI producer keeps `executionDispatcher` disabled and returns
`EXECUTION_CONSUMER_UNAVAILABLE`. Its durable consumer needs ADR-006 tool
authorization integration and moves to 2.8D.3. No message, conversation or
citizen is invented, and `UNIQUE(source_message_id)` is unchanged. The two
execution systems stay isolated: a workflow execution is never used to hide an
AI run.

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

Read-only audit and architecture checkpoint. No code, schema, migration,
permission, capability or gate was changed; Phase 2.8E.1 was not started.

- Effective inbound/AI/handover/document state: `AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`.
- Design set: `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`,
  `AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`,
  `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
  `AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
  `AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`,
  `AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`,
  `AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md`,
  `AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md`, and the proposed ADR-008.
- Effective constraints confirmed: the tenant inbound AI turn is blocked by the
  orchestrator guard; no inbound workflow event producer exists; documents are
  not processed in the AI turn (audio/image only); native document text is a
  stub; workflow lifetime is 900 s default / 3600 s max.
- Commercial authorization remains blocked. Open items are unchanged.
