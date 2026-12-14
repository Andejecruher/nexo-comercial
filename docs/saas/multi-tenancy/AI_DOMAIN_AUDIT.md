# AI Domain Audit (Phase 2.8A)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Scope:** AI agents, tools, workflows, automation, memory, knowledge, external integrations, handover and effect execution.
**Nature:** design-only audit. No functional code was modified, no migration was created, no tenant was enabled, no real AI provider was called, no real WhatsApp message was sent, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Status vocabulary: **EV** existing and verified · **EUV** existing without sufficient verification · **PA** partial · **NE** not existing · **BL** blocked.
Defect severity: **Critical / High / Medium / Low**. A defect is confirmed only when the effective code shows the condition; hypotheses are listed separately as potential risks.

Companion documents produced in this phase:

- [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) — components, tools, Prisma models, routes, providers, tests.
- [AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md) — principal, durable context, authorization boundary, checkpoints 2.8B–2.8H.
- [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md) — per-operation authorization matrix, AI threat model, defect register, two-tenant test matrix.
- [AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md](AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md) — document-to-quotation reference flow and document security requirements.

---

## 0. Executive verdict

The AI domain is a **real, working platform-level subsystem** built around a ReAct orchestrator, a database-driven agent/topic/tool configuration and a set of 12 internal tools. It is **not tenant-aware**:

1. AI configuration (agents, topics, prompts, tools, bindings) has **no tenant owner**. It is global, shared and administered through a global platform surface.
2. AI execution (runs, tool calls) has **no principal, execution identity, tenant owner, attempt fence, quota or cancellation contract**. Tools receive model-supplied resource identifiers and execute under process-wide historical scopes.
3. Tenant-owned inbound is **explicitly blocked** before the AI engine (`TENANT_AWARE_INBOUND_BLOCKED`). That block is the current containment, not an isolation design.
4. The AI outbound path bypasses the tenant outbound authorization chain and writes tenant-null outbox intents.
5. No workflow engine, automation engine, knowledge base, embedding store, vector search, RAG, browser automation, multicotizador adapter or AI memory service exists.

**Verdict for the AI domain: APPROVED WITH EXPLICIT CONDITIONS for design continuation; NOT authorized for execution on private tenant resources.** The conditions are that 2.8B starts with configuration ownership and that no tool runs on a private resource before 2.8C defines and tests per-call authorization.

---

## 1. Repository state (verified)

| Item | Reported | Effective in this audit |
| --- | --- | --- |
| Branch | `develop` | `develop` |
| HEAD | `7226a1d` | `7226a1d` (`refactor(frontend): relocate register form under registro`) |
| Pending entries (`git status --short`) | 196 | 196 (97 modified, 99 untracked entries, 0 staged, 0 deleted) |
| Expanded untracked (`-uall`) | 99 entries | 116 individual files |
| `git diff --check` | clean | clean (exit 0) |
| Prisma models | 73 | 73 |
| Prisma enums | 44 | 44 |
| Migration directories | 89 | 89 (`migration_lock.toml` makes 90 directory entries) |
| Last migration | `00000000000088_bulk_attempt_fencing` | same |
| `docker_nuke.sh` | preserve | untracked and untouched |

No commit, push, merge, reset, rebase, deployment, migration or schema change was performed.

---

## 2. Effective AI inventory

The full component table is in [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) §1. Summary of what exists:

| Layer | Effective components | State |
| --- | --- | --- |
| Ingress | Meta webhook, inbound ingestion, inbound execution boundary, inbox processor, batch windows | EV for inbound; AI hand-off blocked for tenant lines |
| Orchestration | `MessageOrchestratorService`, `FsmRouterV2`, `ConversationStateMachine`, conversation lease | EV; historical scopes only |
| AI engine | `AIService`, `AIOrchestrator`, `AgentRegistry`, `TopicRegistry`, `ToolRegistry` | EV; global configuration |
| Providers | NVIDIA NIM chat, Anthropic adapter, Riva STT, NVIDIA Vision, Google Document AI OCR (internal test) | EUV for data ownership and quotas |
| Tools | 12 internal tools + database-defined external HTTP tools | EV; no per-call authorization |
| Evidence | `ai_runs`, `ai_tool_calls` | EV; no tenant, attempt, retention or redaction |
| Delivery | AI reply persisted to `messages` and enqueued in `outbox_events` | EV; bypasses tenant outbound chain |
| HTTP | 28 admin AI routes, 1 inbox agent read route, 3 handover routes, 5 internal multimodal routes, provider webhook and Pub/Sub | EV |
| Configuration | 8 AI core tables + `communication_lines` + `conversation_meta` | Global ownership |
| Missing | Workflow engine, automation engine, memory service, knowledge base, embeddings, vector search, RAG, browser automation, multicotizador | NE |

---

## 3. Prisma ownership inventory

Full field-level table: [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) §3.

| Model | Classification today | Intended classification (per existing matrix) | Gap |
| --- | --- | --- | --- |
| `AiAgent` | PLATFORM_GLOBAL | TENANT_SCOPED (or platform catalogue + tenant instance) | No owner |
| `AiTopic` | PLATFORM_GLOBAL | TENANT_SCOPED / relational | No owner |
| `AiPrompt` | PLATFORM_GLOBAL | TENANT_SCOPED private content | No owner; mutable in place |
| `AiTool` | PLATFORM_GLOBAL | TENANT_SCOPED | No owner; global credentials |
| `AiTopicTool` | Derived global | TENANT_RELATIONAL | Both parents global |
| `AiAgentTopic` | Derived global | TENANT_RELATIONAL | All parents global |
| `AiRun` | PLATFORM_HISTORICAL (derived) | TENANT_RELATIONAL | No tenant, principal, execution ID, attempt |
| `AiToolCall` | Derived | TENANT_RELATIONAL | No tenant, attempt, idempotency |
| `CommunicationLine` | TENANT_SCOPED (nullable historical) | same | Admin AI can modify any line |
| `ConversationMeta` | TENANT_RELATIONAL | same | FSM lock used by historical AI only |

`TABLE_CLASSIFICATION.md` already lists the AI tables with intended tenant scope (`T / yes`). The effective schema does not implement that intent. This is documented drift, not a new discovery about the matrix.

No `tenantId` was added during this phase.

---

## 4. Effective AI execution topology

### 4.1 Inbound turn (historical partition only)

```mermaid
flowchart TD
  Meta[Meta WhatsApp webhook] -->|HMAC + idempotency| WH[WebhookController]
  WH -->|persist| INBOX[(inbox_events)]
  INBOX --> ING[Inbound ingestion]
  ING -->|verified line owner| CIT[(citizens / conversations / messages / tickets)]
  INBOX --> IP[Inbox processor]
  IP --> BOUNDARY{Inbound execution boundary}
  BOUNDARY -->|tenant active + messaging_inbound| ALLOW[allowed: DurableJobContext provider]
  BOUNDARY -->|no owner / disabled| PARK[Park event]
  ALLOW --> MO[MessageOrchestratorService]
  MO --> GUARD{Tenant-aware line?}
  GUARD -->|yes| BLOCK[409 TENANT_AWARE_INBOUND_BLOCKED → dead-letter]
  GUARD -->|no, historical| FSM[FsmRouterV2]
  FSM -->|lease conversation_meta| AI[AIService]
  AI --> AR[AgentRegistry]
  AR -->|line → agent| AGENT[(ai_agents)]
  AI --> HIST[MessageRepository.findRecentForAiContext]
  HIST -->|tenant_id IS NULL| MSG[(messages)]
  AI --> MM{Multimodal audio/image?}
  MM -->|yes| RIVA[NVIDIA Riva / Vision]
  AI --> ORCH[AIOrchestrator ReAct loop]
  ORCH -->|system prompt| TOPIC[TopicRegistry → ai_prompts]
  ORCH -->|tools| TOOLS[ToolRegistry → ai_topic_tools]
  ORCH -->|model call| PROVIDER[NVIDIA NIM or Anthropic]
  ORCH -->|tool call| TR[ToolRunner]
  TR -->|allowlist| IT[InternalToolRunner]
  TR -->|allowlist| ET[ExternalToolRunner → HTTP]
  IT --> REPOS[(citizens / tickets / conversations)]
  IT --> OB1[(outbox_events tenant NULL)]
  AI --> REPLY[Persist AI message + enqueue outbox]
  REPLY --> OB2[(outbox_events tenant NULL)]
  OB2 --> OP[Outbox processor historical path]
  OP -->|allowDefault true| WA[WhatsApp provider]
```

Key facts:

- The tenant guard is in `MessageOrchestratorService.assertTenantAwareLine`, before FSM and AI. It is the only explicit "AI never runs on tenant lines" control.
- The AI runtime is constructed with `historicalPlatformMessagingScope` and `historicalPlatformTicketScope` (`ai-runtime.factory.ts`). Every repository in the AI chain is historical.
- The AI reply is persisted with the historical message repository and enqueued with `tenantId = null`. The tenant outbound gate, capability, admission, rate limiter and semaphore are not used.
- The orchestrator resolves the line agent by the **citizen phone**, then external identifier, then global default (`AgentRegistry.resolveLineAgent`). The `phoneNumber` column belongs to the line, not the citizen; this is a semantic defect (AID-12).

### 4.2 Configuration topology

```mermaid
erDiagram
  AiAgent ||--o{ AiAgentTopic : has
  AiTopic ||--o{ AiAgentTopic : bound
  AiPrompt ||--o{ AiAgentTopic : selected
  AiTopic ||--o{ AiPrompt : owns
  AiTopic ||--o{ AiTopicTool : exposes
  AiTool ||--o{ AiTopicTool : granted
  CommunicationLine }o--|| AiAgent : uses
  AiAgent ||--o{ AiRun : executes
  AiTopic ||--o{ AiRun : selected
  AiPrompt ||--o{ AiRun : rendered
  AiRun ||--o{ AiToolCall : invokes
  AiTool ||--o{ AiToolCall : logged
  Conversation ||--o{ AiRun : context
  Citizen ||--o{ AiRun : context
```

There is no tenant node in the AI configuration graph. Tenant ownership exists only on `CommunicationLine`, `Conversation`, `Citizen`, `Message`, `Ticket` and `Attachment`.

### 4.3 Tool execution and FSM

```mermaid
sequenceDiagram
  participant M as Model
  participant O as AIOrchestrator
  participant TR as ToolRunner
  participant T as Internal/External tool
  participant L as AILogger
  participant F as FsmRouterV2
  M->>O: tool call (name + arbitrary input)
  O->>TR: execute(runId, call, allowedTools, context)
  TR->>TR: allowedTools.find(name)
  TR->>L: startToolCall(runId, toolId, name, input)
  TR->>T: execute(call.input)
  T->>T: own historical scope / direct Prisma
  T-->>TR: result
  TR->>L: completeToolCall(output)
  opt transition tool
    TR->>F: executeToolTransition(context.conversationId)
    F-->>TR: flowState
  end
  TR-->>O: result
  O->>M: role=tool result
```

The `ToolRunnerContext` carries `conversationId` and `correlationId`, but it is not passed to the tool: `InternalToolRunner.execute(toolKey, call.input)`. The tool therefore cannot distinguish the executing conversation from a conversation UUID invented by the model.

### 4.4 Evidence and memory

```mermaid
flowchart LR
  ORCH[AIOrchestrator] -->|startRun| RUN[(ai_runs)]
  RUN -->|prompt_snapshot, input_message, model_response| RUN
  ORCH -->|startToolCall / complete| TC[(ai_tool_calls)]
  TC -->|input/output payload| TC
  MSG[(messages)] -->|last 20, tenant NULL| PROMPT[Prompt history]
  RUN -->|no tenant column, no retention| UNBOUNDED[Unbounded sensitive history]
```

- Conversation history is the only memory: the last 20 messages of the conversation, loaded through a scoped repository. There is no summary, long-term memory, user preference memory or agent memory table.
- `ai_runs` stores the rendered system prompt, the inbound message and the model response. `ai_tool_calls` stores tool input and output payloads. Neither has a retention policy, redaction or tenant owner.
- Memory keys: conversation ID for history; run ID for tool calls. No key is phone-based in the current code, but the agent/line lookup is phone-based.

---

## 5. Agents and configurations

| Question | Effective answer | Evidence |
| --- | --- | --- |
| Are agents global? | Yes. `ai_agents` has no tenant column. | `schema.prisma` |
| Do agents belong to a tenant? | Not directly. Ownership can only be inferred through `communication_lines.tenant_id`. | `CommunicationLine.agentId` |
| Do agents belong to a line? | A line points to an agent; an agent can serve many lines across tenants. | `CommunicationLine` relations |
| Do agents belong to a conversation? | No. A conversation belongs to a line; the line selects the agent. | `AgentRegistry` |
| How is the agent selected? | Active line by external identifier, else by phone, else global default; then active agent. | `resolveLineAgent` |
| Is selection rule-based? | Topic selection is rule-based (preferred slug, keyword, default, fallback). Agent selection is line-based. | `TopicRegistry` |
| Are prompts shared? | Yes. `AiPrompt` is global and can be linked by many agents. | `ai_agent_topics` |
| Are tools shared? | Yes. `AiTool` is global and can be granted to many topics/agents. | `ai_topic_tools` |
| Is memory shared? | Conversation history is per conversation; evidence rows are global tables. No agent memory. | `findRecentForAiContext`, `ai_runs` |

**Cross-tenant configuration risk:** an agent private to tenant A cannot exist as such; if tenant A's line and tenant B's line point to the same agent, a change by the platform administrator to its prompt, model, tools or tool URL affects both. There is no per-tenant override, no tenant consent and no audit attribution to a tenant.

---

## 6. Tool catalogue and classification

Full table: [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) §2.

| Class | Tools |
| --- | --- |
| READ_ONLY | `validateNeighborhood`, `getMunicipalInfo`, `getWeeklyEvents` |
| LOCAL_MUTATION | `createCitizen`, `updateCitizenProfile`, `confirmCitizenRegistration`, `tagCitizen`, `closeConversation`, `closeTicket`, `assignDepartment`, `escalateToHuman` |
| EXTERNAL_READ | External `GET` tools (database-defined; none seeded) |
| EXTERNAL_MUTATION | External `POST/PUT/PATCH/DELETE` tools (database-defined; none seeded) |
| MESSAGE_SEND | `sendMessage`; AI reply enqueue in `AIService` |
| PRIVILEGED_ADMINISTRATION | None exposed as an AI tool. Platform admin surfaces are HTTP-only. |

No tool uses `TenantRepositoryScope`, `MessagingRepositoryScope` (except indirectly through the FSM), `TicketRepositoryScope` with a tenant, or `CrmRepositoryScope` with a tenant. Every internal tool uses a historical scope or direct Prisma.

---

## 7. CRM tools

| Tool | Repository / scope | Can it cross conversations? | Can it cross tenants? |
| --- | --- | --- | --- |
| `createCitizen` | `CitizenRepository` + `historicalPlatformCrmScope` | n/a (phone keyed) | Sees only `tenant_id IS NULL`; creates historical duplicate if the same phone exists in a tenant |
| `updateCitizenProfile` | Historical CRM scope | Yes, by model-supplied citizen ID/phone | No (historical filter) |
| `confirmCitizenRegistration` | Historical CRM + historical ticket | Yes, by model-supplied citizen/conversation | No (historical filter) |
| `tagCitizen` | Historical CRM scope | Yes, by citizen ID | No |
| `validateNeighborhood` | Global catalogue | n/a | Catalogue is global by design |

`CrmRepositoryScope` is correctly mandatory and merges the tenant filter last (`withCrmScope`). The defect is not the scope implementation: it is that the AI constructs a **historical** scope and never binds the tool to the executing conversation. `historicalPlatformCrmScope` consumers in the AI path are: `send-message.tool.ts`, `create-citizen.tool.ts`, `update-citizen-profile.tool.ts`, `confirm-citizen-registration.tool.ts`, `tag-citizen.tool.ts`, plus `message-orchestrator.service.ts` and `ai-runtime.factory.ts` for conversations/tickets.

An agent cannot widen its scope by providing a UUID or phone **across tenants** today because the historical predicate rejects tenant rows. It **can** widen within the historical partition, and the same code would cross tenants if a tenant scope were introduced without binding.

---

## 8. Ticket and handover tools

| Tool | Ticket scope | FSM authority | Effects |
| --- | --- | --- | --- |
| `assignDepartment` | `historicalPlatformTicketScope('ai-runtime','write')` through the runtime `TicketService` | `FsmRouterV2.executeToolTransition` is the only state writer | Assigns the active ticket, sets `DEPARTMENT_ROUTING`, sets `attendanceMode=human`, `botEnabled=false`, emits handover |
| `escalateToHuman` | Historical ticket; direct `conversation_meta` read | FSM validates the transition graph | Sets ticket `IN_PROGRESS`, then FSM sets `ESCALATED` |
| `closeTicket` | Historical ticket | No FSM transition | Closes a ticket by id or conversation |
| `closeConversation` | Historical ticket | FSM transition after tool | Closes the active ticket, then `CLOSED` |
| `confirmCitizenRegistration` | Historical ticket | FSM transition after tool when confirmed | Converts the citizen, closes the registration ticket, moves `REGISTERING → BOT_FLOW` |

Handover mechanisms today:

- **Tool-driven:** `assignDepartment` and `escalateToHuman` set attention/state.
- **HTTP-driven:** `/handover/take|release|escalate` and `/conversations/:id/handover|transfer|close|reopen` under global permissions and historical scopes.
- **Bulk-driven:** historical `activate_bot` / `deactivate_bot`; tenant bot actions are blocked.
- **Real-time:** handover events are durable through the realtime outbox.

The AI's ticket authority is not checked against the ticket's conversation. `activeTicketId` is maintained by `TicketService`, but the tool can pass any conversation or ticket ID.

---

## 9. Messaging tools

| Path | Gate | Tenant authorization | Rate limit | Outbox owner |
| --- | --- | --- | --- | --- |
| AI reply (`AIService.persistOutboundReply` + `outboxProcessor.enqueue`) | None beyond the tenant-line block | No | No distributed AI budget; outbox historical path has no tenant bucket | `tenantId = null` |
| `sendMessage` tool | Same | No | Per-destination limiter inside the WhatsApp provider only | `tenantId = null` |
| Tenant HTTP send (`TenantOutboundMessagingService`) | Global flag + capability + permission + line ownership + admission | Yes | Tenant/line bucket and semaphore in worker | `tenantId` persisted |
| Campaign send | Campaign guard + capabilities + gate | Yes | Shared line bucket | `tenantId` persisted |

**A model-generated reply is not a send authorization.** The AI path has no line ownership assertion, no `tenant.messaging.send`, no `messaging_outbound` capability, no tenant outbound gate, no admission and no tenant rate/semaphore acquisition. It reaches the provider only because the outbox historical path eventually calls it. Tenant lines are protected by the earlier inbound block, not by the send path.

---

## 10. Execution principal today

There is no explicit AI principal. The effective identities are mixed:

| Role | Representation today | Problem |
| --- | --- | --- |
| Human configuring the agent | Platform JWT user with `ai.view`/`ai.create` | Global, not tenant-scoped |
| Human starting a run | None: inbound message starts it | No actor is recorded |
| Inbound citizen | `phone` + `citizenId` + `conversationId` in `AIExecutionContext` | Contact identity, not an authority |
| AI agent | `AiAgent` row, no principal object | An agent is configuration, not an actor |
| Workflow/automation | None | No workflow engine exists |
| Provider event | Webhook HMAC per line + inbox event | Authenticates the transport, not the AI effect |
| Scheduler/infrastructure | Inbox/outbox/infrastructure contexts | `infrastructure` has a closed operation catalog and no commercial powers |
| Historical compatibility | `historicalPlatform*Scope` | Explicit legacy contract, not a principal |

`DurableJobContext` kinds are `user`, `provider`, `infrastructure`, `historical`. The documented `ai` kind is **reserved conceptually but not implemented** (`DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md` §2), which the code confirms. No run records which context started it.

---

## 11. Durable AI context (proposed, design only)

Full contract: [AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md) §3.

Minimum fields, discriminated by trigger:

| Field | Inbound provider | Human-initiated | Automation | Platform maintenance |
| --- | --- | --- | --- | --- |
| Verified tenant | required (nullable only for historical) | required | required | forbidden |
| Agent ID / config version | required | required | required | optional |
| Execution ID | required | required | required | required |
| Trigger | `provider_event` | `user` | `automation` | `maintenance` |
| Principal | agent acting on provider event | user + membership | automation principal | infrastructure operation |
| Conversation / line | required | required | required | optional |
| Workflow ID | n/a | optional | required | n/a |
| Correlation ID | required | required | required | required |
| Operation / resource | optional | required | required | required |
| Attempt / budget | required | required | required | required |

Forbidden in the context: JWTs, refresh tokens, provider API keys, OAuth credentials, effective permission lists, model-proposed tenant IDs, unchecked resource IDs. The context is a label and an ownership statement, never a grant: every tool call re-reads permission, capability, tenant status, membership and resource ownership.

---

## 12. Tool authorization boundary today

The requested 11-step flow, evaluated against the code:

| Step | Exists? | Evidence |
| --- | --- | --- |
| 1. Model proposes a tool call | EV | Provider tool-call normalization |
| 2. Backend identifies the tool | EV | `ToolRunner` allowlist by name |
| 3. Backend validates parameters | PA | Per-tool Zod only; `AiTool.inputSchema` is sent to the provider but not enforced; external input is any JSON object |
| 4. Backend rebuilds persisted context | NE | `ToolRunnerContext` has conversation + correlation; not passed to tools |
| 5. Backend verifies principal and authority | NE | No AI principal |
| 6. Backend verifies ownership | PA | Historical scopes reject tenant rows; no relation between tool input IDs and the executing conversation |
| 7. Backend verifies permissions/capabilities | NE | No tenant permission or AI capability check |
| 8. Backend applies domain rules | PA | FSM graph, ticket state, department hours |
| 9. Backend applies quotas/coordination | NE | No AI rate limit, semaphore, admission or budget |
| 10. Contextualized service executes | PA | Historical services, not tenant-contextualized |
| 11. Result and evidence recorded | PA | `ai_tool_calls` row; no attempt token, tenant, outcome class or redaction |

**The model's tool list is not an authorization.** Today a tool is authorized because it is linked to the selected topic, and the topic is selected from a global agent. No independent per-call check exists.

---

## 13. Permissions and capabilities

- Platform permissions `ai.view` and `ai.create` are global RBAC slugs (`docs/architecture/rbac-permission-catalog.md`). They gate administration, not execution.
- `/ai-agents` reuses `conversaciones.view` or `tickets.view`.
- Handover reuses `conversaciones.update`.
- The tenant permission catalogue (`TENANT_ASSIGNABLE_PERMISSION_SLUGS`) contains **no AI permission**. Tenant roles cannot administer, execute or read AI runs.
- The tenant capability catalogue contains **no AI capability**. Availability cannot be expressed per tenant.
- There is no separation between administer agents, read agents, execute agents, administer tools, administer workflows, execute workflows, read results and administer credentials.

Candidate conceptual permissions (not approved, not created): `tenant.ai.agents.read`, `tenant.ai.agents.manage`, `tenant.ai.execute`, `tenant.ai.tools.manage`, `tenant.ai.workflows.manage`, `tenant.ai.workflows.execute`, `tenant.ai.results.read`, `tenant.ai.credentials.manage`. The final set must follow ADR-001/ADR-002 and be negatively tested.

---

## 14. Prompts and instruction trust

Effective prompt assembly (`AIOrchestrator.run` + `renderPrompt` + `buildMultimodalPayload`):

1. `GUARDRAILS_SYSTEM_PROMPT` (hardcoded).
2. Flow-state instruction (for `REGISTERING`).
3. Topic prompt rendered from `ai_prompts.content` with `{{citizenId}}`, `{{conversationId}}`, `{{phone}}`, `{{flowState}}`.
4. Last 20 conversation messages as `user`/`assistant`.
5. Current user message, or the multimodal payload.

Trust classification:

| Content | Source | Trust | Current treatment |
| --- | --- | --- | --- |
| System prompt / topic prompt | Platform DB, edited by global admin | Trusted configuration | System role |
| Flow instruction | Code | Trusted | Prepended system section |
| Conversation history | Citizen + human agents | Untrusted | `user`/`assistant` roles |
| Current user text | Citizen | Untrusted | `user` role, JSON-encoded in multimodal payload |
| Audio transcript / image analysis | Citizen media → AI provider | Untrusted | **Labelled `[CONTEXTO DEL SISTEMA]`** by `buildMultimodalPayload` |
| Document text (future) | Citizen document → OCR | Untrusted | Not integrated in the agent turn; internal test builder uses the same payload builder |
| Tool results | Internal/external tools | Mixed: trusted local output, untrusted external data | `tool` role, no trust distinction |

Prompt-injection assessment:

- **Direct injection:** possible through citizen messages. Only the hardcoded guardrail prompt resists it; there is no technical boundary.
- **Indirect injection:** possible through image/audio extraction and external tool outputs. The `[CONTEXTO DEL SISTEMA]` label for media-derived text **increases** apparent authority (AID-10).
- **Document injection:** not reachable in the agent turn today because document text is not passed to the model. It becomes reachable if 2.8E wires the document pipeline.
- **Tool-result injection:** external HTTP responses are inserted verbatim as tool messages.
- **Rule override / system prompt disclosure:** the guardrail asks the model not to reveal prompts, but `prompt_snapshot` is persisted and the model can still be induced to repeat content. No output secret filter exists.
- **Cross-tenant leakage:** not through memory today (historical only), but through global configuration and the admin line surface.

**No prompt is a security boundary.** The effective boundary must be tool authorization, tenant scopes and capability checks outside the model.

---

## 15. Memory and history

| Store | Key | Tenant filter | Contents | Retention |
| --- | --- | --- | --- | --- |
| Conversation history | `conversationId` | `tenant_id IS NOT DISTINCT FROM scope tenant` | Last 20 non-blank messages | Message retention |
| `ai_runs` | `id`, conversation index | None | Input message, prompt snapshot, model response, error | None |
| `ai_tool_calls` | `id`, run index | None | Tool input/output payloads | None |
| `conversation_meta` | `conversationId` | `tenantId` column, but historical repo filters NULL | FSM state, locks, handover | Conversation lifetime |
| Agent memory / summaries / preferences | n/a | n/a | Not implemented | n/a |

No memory key is based only on phone in the current code. However, `Citizen` uniqueness is `(tenantId, phone)`, while `AgentRegistry` resolves a line by phone. If a future memory service uses phone as a key, two companies with the same contact phone would collide. The design must key memory by `(tenantId, conversationId)` or `(tenantId, citizenId)`, never phone alone.

---

## 16. Knowledge bases, embeddings and RAG

**Not existing.** A repository search for `pgvector`, `embedding`, `knowledge base`, `vector` and `RAG` in `backend/src` returns no AI knowledge component (only unrelated storage/logo matches). There is no embedding model, vector column, vector index, collection, namespace, retriever, document chunk store, cache or deletion path.

Consequences:

- No tenant filter can be missing because no retrieval exists.
- No cross-tenant knowledge contamination exists today.
- The reference quotation flow cannot rely on RAG; it must use explicit document extraction and validated structured data.
- No vector database or broker may be installed in this phase.

If RAG is introduced later, the tenant filter must be part of the retrieval query (namespace or mandatory predicate), not a post-filter after global search.

---

## 17. AI providers and credentials

Full provider table: [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md) §5.

- Provider selection is per agent (`ai_agents.provider`), but credentials are process-global (`NVIDIA_API_KEY`, `ANTHROPIC_API_KEY`) and model choice is per agent.
- Any agent of any tenant using the same process consumes the same provider credential and budget.
- There is no per-tenant account, usage attribution, billing meter or credential rotation contract for AI providers.
- The Anthropic SDK is imported dynamically and is not declared in `backend/package.json`; availability depends on the installed environment.
- `OpenAIProvider` enforces the NVIDIA base URL and logs a masked 8-character key prefix on HTTP 403.

WhatsApp line credentials are separate: `whatsappAccessToken` and `whatsappAppSecret` are encrypted at rest and decrypted only in the line cache. `verifyToken` and `webhookSecret` can be written to `communication_lines.metadata` in plaintext by the admin AI controller.

---

## 18. Workflows and automations

| Capability | State | Evidence |
| --- | --- | --- |
| Workflow definition/version/step tables | NE | No workflow model in the 73-model schema |
| Workflow engine | NE | No engine module |
| Declarative workflow | NE | none |
| Programmatic workflow functions | PA | The FSM + ReAct loop is a hardcoded conversation procedure, not a general workflow engine |
| Tools that encapsulate flows | PA | `assignDepartment`, `escalateToHuman`, `closeConversation` combine effects |
| External workflow adapters | NE | none |
| Trigger registry | NE | Triggers are hardwired: webhook/inbox, batch window, campaign scheduler, bulk tick |
| Automation definitions/actions | NE | none |
| Schedule trigger for AI | NE | No scheduler invokes AI |
| Webhook trigger for AI | EV (inbound message) | The only AI trigger is an inbound WhatsApp message in the historical partition |

The FSM must not be presented as a workflow engine. It is a conversation state machine with a hardcoded state graph (`conversation-states.ts`) and tool transitions.

### 18.1 Workflow ownership (future)

Because no workflow exists, there is no owner today. The design must assign ownership to definition, version, configuration, execution, step, input, output, credential, result, artifact and trigger. A run must never use another tenant's version or definition. Definition changes during an active run require immutable versions or a snapshot.

---

## 19. Bot activation and deactivation

| Mechanism | Exists | Tenant-aware | Evidence |
| --- | --- | --- | --- |
| Per-conversation `botEnabled` / `attendanceMode` | Yes | Column exists; legacy routes historical | `conversations`, `conversation_meta` |
| AI tool `assignDepartment` sets bot off | Yes | Historical | `transferToDepartment` |
| AI tool `escalateToHuman` | Yes | Historical | FSM `ESCALATED` |
| HTTP `/handover/take|release|escalate` | Yes | Historical repo | `handover.controller.ts` |
| HTTP `/conversations/:id/handover|transfer` | Yes | Historical repo | `conversations.routes.ts` |
| Bulk `activate_bot` / `deactivate_bot` | Yes | Historical worker only | `bulk-action-worker.service.ts` |
| Tenant bulk bot actions | Blocked | Rejected at creation and execution | `TENANT_BULK_OPERATIONS` only send/close; `RB-BOT` |
| AI-driven bot activation on tenant | Blocked | Tenant AI blocked | `TENANT_AWARE_INBOUND_BLOCKED` |

The missing piece is an AI context that can be authorized to change bot state for a specific tenant conversation. No such context exists. Phase 2.8A does not enable it.

---

## 20. Document processing and document security

Effective capabilities:

| Capability | State | Where |
| --- | --- | --- |
| Receive WhatsApp documents | EV ingestion; attachment archived | Webhook + media pipeline |
| Download attachments | EV for historical; tenant-aware media worker for tenants | Private media store / GCS |
| Extract text from PDF/DOC | PA, internal test only | `DocumentTestPipeline` |
| Native text extraction | NE (stub returns null) | `native-document-text.stub.ts` |
| OCR | EV via Google Document AI when configured | `GoogleDocumentAiOcrProvider` |
| Document classification / structured extraction | NE | none |
| Validation | PA: MIME + size in the test pipeline | `DocumentTestPipeline` |
| Storage of results | NE in the agent flow | none |
| AI tool integration | NE for documents (AI turn handles audio/image only) | `MultimodalService` |
| Public storage | No for tenant media; historical public objects remain (D-PUBLIC) | `STORAGE_ISOLATION.md` |

The future reference case (customer sends a policy/receipt, agent extracts required data and runs an authorized multicotización workflow) is **not implemented**. Details and security requirements: [AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md](AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md).

Document text is untrusted content. It can never grant authority, select a tenant, choose a tool, or authorize an external effect.

---

## 21. Multicotizador, browser automation and HTTP tools

| Integration | State | Evidence |
| --- | --- | --- |
| Multicotizador API | NE | No cotización/quote/cotizador module |
| Multicotizador browser workflow | NE | No browser automation |
| Browser automation driver | NE | No Puppeteer/Playwright/Chromium dependency or module |
| Browser session/credential ownership | NE | n/a |
| Generic HTTP external tool | EV | `ExternalToolRunner` |
| Webhook execution tool | PA | External tool can call any allowlisted/any public URL with configured method |
| URL download tool | PA | Same runner; no dedicated download tool |
| SSRF protection | PA | Literal private IP/host check; optional allowlist; no redirect/DNS validation |

A quotation is not a policy issuance or contracting. Any irreversible external effect requires its own authorization boundary and evidence.

---

## 22. Input and output validation

| Boundary | Validation | Gap |
| --- | --- | --- |
| Admin AI bodies | Zod schemas for agents/tools/topics/prompts/lines | No tenant ownership validation |
| Tool parameters | Per-tool Zod for internal tools; `z.record` for external | `AiTool.inputSchema` not enforced; some IDs are `z.string()` not UUID |
| Model output | `evaluateOutputGuardrail` blocks code-like patterns | Not a security or PII filter; no secret redaction |
| Tool result | JSON stringified, fed back to model | No size limit, no schema validation, no trust label |
| External response | `response.text()` then JSON parse | Unbounded size; no content-type validation |
| Stored evidence | Prisma JSON | No redaction or retention |

Model output is never treated as trusted for authorization, but it is treated as trusted enough to select tool arguments.

---

## 23. Quotas, token consumption and cost

| Mechanism | State |
| --- | --- |
| Token usage captured from provider | PA: normalized into `AIResponse.usage`, then discarded |
| Token usage persisted | NE |
| Per-run token budget | NE |
| Per-tenant/agent budget | NE |
| Invocation count quota | NE (only per-run max iterations/tool calls) |
| Duration budget | PA: FSM `aiTimeoutMs` 30 s default; no persisted deadline |
| Tool-call budget | EV per run (10 default, 20 iterations) |
| Workflow-step budget | NE |
| Concurrency quota | NE |
| Retry budget | NE (no provider retry policy) |
| Model selection policy | Per agent row, no cost policy |
| Billing / metering | NE |

`DistributedRateLimiter`, `DistributedSemaphore`, `TenantWorkScheduler` and `OutboxAdmissionService` are **not** used anywhere in `backend/src/ai` or `backend/src/services/orchestrator` (verified by search). They protect tenant outbound messaging, campaigns and bulk, not model calls, tool calls or browser sessions. Outbox guarantees do not automatically cover AI invocations.

---

## 24. Unbounded execution

| Risk | Current control | Residual |
| --- | --- | --- |
| ReAct loop | `maxIterations=20`, `maxToolCalls=10`, duplicate signature threshold 3 (2 for transition tools) | Per run only; no tenant/global cap |
| Recursive agent calls | No agent can call another agent | n/a |
| Repeated tool calls | Duplicate signature counter | Different arguments can repeat the effect |
| Workflows triggering themselves | No workflow engine | Future risk |
| Automations generating triggers | No automation engine | Future risk |
| Accumulated retries | Inbox retry + outbox retry | AI run itself is not retried durably; a replayed inbox event can repeat the AI turn |
| Oversized response | Provider `maxTokens` per agent; output guardrail | No hard response size or stored-text limit |
| Missing deadline | FSM timeout 30 s around the AI call | The timeout rejects the promise but does not abort an in-flight tool; the provider gets an abort signal, tools do not |
| Cost exhaustion | None | Many conversations can each run 20 iterations |

No definitive numeric policy should be fixed before real workflow shapes exist. The design must add `maxSteps`, `maxToolCalls`, `maxDuration`, token budget, per-execution budget, cancellation and cycle prevention at the execution boundary.

---

## 25. Rate limiting, concurrency and fairness

| Existing mechanism | Protects today | Safe to extend to AI? | Condition |
| --- | --- | --- | --- |
| `DistributedRateLimiter` | Tenant/line outbound WhatsApp budget | Conceptually yes | New AI policy and dimensions (tenant, provider, agent, operation); the bucket is a budget, not an authorization |
| `DistributedSemaphore` | Outbound concurrency (global/tenant/line) | Conceptually yes | Separate resource namespace for model calls and tool calls; lease TTL above provider timeout |
| `TenantWorkScheduler` / `FairWorkSelector` | Outbox and bulk claim fairness | Conceptually yes for durable AI jobs | Only if AI work is a durable queue, not an in-request loop |
| `OutboxAdmissionService` | Per-tenant pending outbound depth | Yes for AI-originated sends | The AI send must go through the tenant outbox path first |
| `ConversationLeaseLock` | One AI turn per conversation | Yes, already used | Does not bound aggregate AI work |

No parallel AI scheduler should be created in this phase. Dimensions to evaluate later: tenant, provider, agent, workflow, operation. There is no evidence yet to size them.

---

## 26. Revocation and cancellation

| Condition | Current behavior | Gap |
| --- | --- | --- |
| Tenant suspended | Inbound boundary parks tenant events; AI admin line can still be edited; running historical AI unaffected | No AI-specific revocation |
| Agent disabled | Agent registry checks `isActive` at start | A run already started continues |
| Workflow disabled | No workflow | n/a |
| Credential rotated | Line authorization invalidation exists for WhatsApp lines | AI provider credentials have no invalidation |
| Permission revoked | `requireActiveSession` for HTTP; no AI execution permission | No re-check during run |
| Capability disabled | No AI capability | n/a |
| Conversation transferred to human | FSM sets attention mode; `isBotAllowed` is checked at turn start | The orchestrator does not re-check between iterations; tools do not re-check |
| Execution cancelled | No cancellation API or state | Only the FSM timeout rejects the promise |

Required distinction: model request in flight · tool call proposed · tool call authorized · local operation persisted · external operation started · result uncertain. Cancelling a workflow must never claim to undo an external effect.

---

## 27. Idempotency and recovery

| Identity | Exists | Persisted | Used to prevent duplicate effect |
| --- | --- | --- | --- |
| Execution ID | NE | No | No |
| Step ID | NE | No | No |
| Tool invocation ID | PA (`ai_tool_calls.id`) | Yes, created before the tool runs | No: it is evidence, not an attempt fence |
| Correlation ID | PA (inbox/outbox correlation; `AiRun.correlationId` nullable) | Yes | No |
| Attempt token | NE for AI | No | No |
| Checkpoint | NE | No | No |
| External result ID | NE | No | No |

Reference scenario: document extracted → external tool called → provider returns a quotation → process fails before persisting → workflow recovers.

Today there is no way to know whether the external call happened: the `ai_tool_call` row is `running`, no external reference is stored, and a re-run repeats the call. The only well-fenced external path is the WhatsApp outbox (send-attempt token, wamid checkpoint, uncertain quarantine). Any future quotation tool must reuse that pattern and must not auto-replay an uncertain external effect.

## 28. Handover and human supervision

- A bot can hand over by `assignDepartment` (sets human attention) or `escalateToHuman` (`ESCALATED`).
- Human takeover is also possible through HTTP handover routes with a global permission and historical scope.
- The bot's target department is any active global department; it is not restricted to a tenant's departments because the AI is historical.
- Pending tools and in-flight responses are **not** cancelled on handover. The ReAct loop continues until its timeout or completion; a tool already authorized can still run after `attendanceMode=human`.
- Reactivation is possible through `/handover/release` or a state transition to `BOT_FLOW`; there is no policy preventing a human from releasing a conversation mid-response.

Impact classes that should require human confirmation in the target design: consulting information (automatic), preparing a proposal (automatic with evidence), generating a quotation (authorized tool + audit), communicating a result (outbox + consent), contracting/issuing (human approval, explicit authorization), modifying sensitive data (human approval). No new commercial policy is proposed here.

---

## 29. Observability

| Signal | Logged today | Where |
| --- | --- | --- |
| Agent ID | Yes | `ai_runs`, FSM logs |
| Tenant ID | No | AI logs and evidence have no tenant |
| Execution ID | No | n/a |
| Workflow ID | No | n/a |
| Tool invocation ID | Yes | `ai_tool_calls.id` |
| Correlation ID | Yes (nullable run correlation; logs carry FSM correlation) | `ai_runs`, structured logs |
| Model / provider | Yes | `ai_runs` |
| Duration | Tool call duration only | `ai_tool_calls.duration_ms` |
| Token usage | No (discarded) | n/a |
| Result / error | Yes (full text) | `ai_runs`, `ai_tool_calls` |
| Retry | No AI retry concept | n/a |
| Block / guard | Yes (logs, guard reason) | Orchestrator logs |
| Recovery | No | n/a |

AI does not use `operational-observability.ts`. The contract's bounded labels exist but no AI path emits them. `ai_runs` and `ai_tool_calls` store more sensitive content than the observability contract allows for logs (full prompts, messages, tool payloads), without retention.

---

## 30. Historical containment

| Path | Contained for tenant rows? | Mechanism | Evidence |
| --- | --- | --- | --- |
| AI inbound execution | Yes (blocked) | `assertTenantAwareLine` 409 before FSM/AI | Code; not negatively tested end-to-end in the AI suite |
| AI repositories (conversation/message/ticket) | Yes | `historicalPlatform*Scope` filters `tenant_id IS NULL` | Scope implementations + repository tests |
| AI CRM tools | Yes for tenant rows | `historicalPlatformCrmScope` | Scope implementation + unit tests |
| AI outbox enqueue | Yes for tenant conversation/message/line columns | Migration 68 owner-consistency trigger rejects historical event referencing tenant rows | Trigger definition |
| Handover HTTP | Yes | Historical conversation repository | Route wiring + scope tests |
| Legacy conversation routes | Yes | Historical repositories | Existing suites |
| Bulk historical worker | Yes | `job.tenantId: null` claim + context assertion | `bulk-actions.postgres`, `tenant-bulk` |
| Admin AI surface | **No** | Global routes, no tenant filter on lines | Code |
| `/ai-agents` read API | **No** (metadata) | Global query | Code |
| AI tools within historical partition | **No** (cross-conversation) | Model-supplied IDs | Code |
| Internal multimodal surface | **No tenant ownership** | Global privileged test routes | Code |
| Legacy platform services (CRM/tickets/messaging) | Historical-only | Global scopes | Earlier phases |

The containment is real for tenant-owned rows in the execution path, but it is a **block plus historical partition**, not a tenant AI isolation design. It must not be mistaken for one.

---

## 31. Confirmed defects

Each defect is confirmed from the effective code. Full matrix context: [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md).

| ID | Severity | File | Function | Precondition | Evidence | Impact | Containment | Proposed correction |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AID-01 | High | `ai/runners/tool.runner.ts`, `ai/runners/internal-tool.runner.ts`, `ai/tools/*.ts` | `ToolRunner.execute`, `InternalToolRunner.execute`, tool `execute` | A tool is exposed on the active topic and the model emits a resource ID or phone different from the executing conversation (prompt injection, document text, tool output or hallucination) | `ToolRunnerContext` is created but `executeWithTimeout` calls `internalRunner.execute(key, call.input)`; tool schemas accept arbitrary `conversationId`/`ticketId`/`phone`; no comparison with the execution conversation | Cross-conversation reads/mutations in the historical partition (tickets, citizen data, tags, messages). Would become cross-tenant if AI ran on tenant lines. | Historical scopes reject tenant rows; tenant AI blocked | Bind every tool to an immutable execution context; remove model-controlled resource selectors or resolve them server-side; per-call tenant scope; mismatch rejection |
| AID-02 | High | `backend/prisma/schema.prisma` (8 AI models), `ai/registry/*`, `routes/admin-ai.routes.ts` | Registries and admin surface | Two tenants use AI, or a tenant expects private configuration | No `tenantId` on `AiAgent`, `AiTopic`, `AiPrompt`, `AiTool`, `AiTopicTool`, `AiAgentTopic`, `AiRun`, `AiToolCall`; global unique `slug`/`name`; registries query globally | Cross-tenant sharing of prompts, tools, model settings and tool URLs; one tenant's change affects another; no ownership to authorize against | Tenant AI blocked; platform-only admin | Establish tenant ownership (direct or tenant-owned agent instance), composite FKs, tenant-leading indexes, scoped registries |
| AID-03 | High | `controllers/admin-ai.controller.ts`, `repositories/admin-ai.repository.ts` | `listLines`, `getLine`, `createLine`, `updateLine` | Caller holds global `ai.view` + `ai.create` | Routes require only `ai.*`; repository has no tenant predicate; `updateLineById` can change `whatsappAccessToken`, `whatsappAppSecret`, `aiEnabled`, `agentId` of any line; responses return full line rows | AI-config permission becomes authority over every tenant's WhatsApp line and credentials; credential ciphertext exposure | Only SUPER_ADMIN seeded; no tenant enabled | Separate tenant line administration under tenant authority; minimized DTOs; never return credentials; audit; tenant-scoped checks for tenant lines |
| AID-04 | High | `ai/runners/external-tool.runner.ts`, `ai/security/tool-policy.ts`, `ai/security/http-safety.ts` | `execute`, `validateExternalTool`, `assertSafeExternalUrl` | Caller can create/update an external tool (`ai.create`) | `process.env[tool.externalAuthEnvKey]` is sent as Bearer; URL/headers come from DB; allowlist optional; `fetch` follows redirects; `response.text()` unbounded | Server secret exfiltration to an external endpoint; SSRF through redirect/DNS rebinding; memory exhaustion | Literal private-IP/host check; 15 s max timeout; admin-only | Closed per-tool credential catalog, never arbitrary env; mandatory allowlist; revalidate every hop/redirect; response size cap; audit |
| AID-05 | Medium (latent High) | `ai/services/ai.service.ts` | `handleMessage`, `persistOutboundReply` | AI runs on a tenant-owned line (blocked today) | Reply is persisted with historical `messageRepo` and enqueued with `tenantId = null`; no `TenantOutboundMessagingService`, gate, capability, admission, tenant bucket or semaphore | Bypasses tenant send authorization and outbox ownership; tenant message with historical outbox row | Tenant AI blocked | Route AI replies through the tenant outbound service with a verified AI principal and tenant context |
| AID-06 | Medium | `tenant-capability.catalog.ts`, `tenant-membership.repository.ts`, `ai/routes` | Capability/permission catalog | Tenant AI administration or execution is desired | No AI capability; no tenant-assignable AI permission; `ai.*` are platform permissions | Tenants cannot be given least-privilege AI access; platform permission remains the only switch | No tenant enabled | Define AI capabilities and tenant permissions per ADR-001/002, default deny, negatively tested |
| AID-07 | Medium | `ai/logging/ai.logger.ts`, `ai/orchestrator/orchestrator.ts`, `schema.prisma` | `startRun`, `run` | Any AI execution | `AiRun` has no tenant, principal, execution ID, inbox event, attempt token, budget or idempotency key; plain FKs allow conversation/citizen/line of different owners | No way to attribute, fence, cancel or recover a run; inconsistent ownership possible | Historical only | Add persisted AI execution identity and ownership with consistency constraints |
| AID-08 | Medium | `ai.logging/ai.logger.ts`, `ai/runners/tool.runner.ts` | `startRun`, `completeRun`, `startToolCall` | Any AI execution | Full prompt snapshot, input message, model response, tool input/output stored; no redaction, retention or access route | PII and prompt content unbounded; disclosure on DB access | Historical only | Minimize/redact, retention policy, access via scoped evidence API |
| AID-09 | Medium | `ai/*`, `services/orchestrator/*` | Whole AI path | Any AI execution | No token persistence, budget, AI rate limit, semaphore, admission or fairness (search returns none) | Cost exhaustion; unbounded aggregate concurrency; no tenant fairness; provider budget shared | Per-run iteration/tool caps | Add AI budget/limits reusing 2.7 coordination primitives after the execution context exists |
| AID-10 | Medium | `utils/payload-builder.ts`, `ai/orchestrator/orchestrator.ts` | `buildMultimodalPayload`, `run` | The citizen sends audio/image (or future document), or an external tool returns text | Media-derived untrusted text is wrapped in `[CONTEXTO DEL SISTEMA]`; tool outputs are inserted verbatim as trusted tool messages | Indirect prompt injection with elevated apparent authority; may drive AID-01 tool calls | Guardrail prompt only | Label all extracted content as untrusted data; delimit and escape; never let it select tools or scopes; security outside the model |
| AID-11 | Medium | `routes/ai-agents.routes.ts`, `services/ai-agents.service.ts` | `listActiveAgents` | Any panel user with `conversaciones.view` or `tickets.view` | Global query returns all active agents and every attached line display name | Cross-tenant metadata disclosure | None | Scope by tenant context or platform role; minimize fields |
| AID-12 | Medium | `ai/registry/agent.registry.ts` | `resolveLineAgent` | Inbound without `lineExternalIdentifier`, or a citizen phone equal to a line phone | `phoneNumber: context.phone` is used as a **line** phone; default line lookup has no tenant filter | Wrong agent/line selection; a tenant default line could be selected for historical work | Tenant line guard only checks the provided inbound identifier | Resolve strictly from the persisted receiving line; remove phone-based line lookup; tenant-filter defaults |
| AID-13 | Low | `routes/handover.routes.ts`, `controllers/handover.controller.ts` | `take`, `release`, `escalate` | Panel user with `conversaciones.update` knows a conversation UUID | Arbitrary UUID accepted; repository is historical | Historical conversation takeover/escalation across the historical partition; no tenant effect | Historical repository rejects tenant rows | Bind to authorized scope and actor; tenant-aware route later |
| AID-14 | Low | `services/orchestrator/message-orchestrator.service.ts`, `utils/retry-policy.ts` | `assertTenantAwareLine`, `isNonRetryableError` | Tenant-owned inbound reaches the orchestrator (tenant active + `messaging_inbound` enabled) | Throws `AppError` 409; 4xx is non-retryable; inbox marks `dead_lettered` | The AI turn is blocked correctly but the event loses retry budget instead of being parked for controlled recovery | No AI effect | Park with an explicit AI-blocked reason, or keep dead-letter with an operator reprocess policy |
| AID-15 | Low | `routes/multimodal-test.routes.ts`, `services/multimodal-test/*`, `config/env.config.ts` | Router and pipelines | Global SUPER_ADMIN/COORDINADOR; `MULTIMODAL_TEST_ENABLED` defaults true | Internal test routes call AI/OCR providers with arbitrary uploads; no tenant context or persistence | Privileged external processing outside tenant ownership; potential data handling if used with real documents | Role guard; feature flag; no tenant data read | Disable by default in production, add tenant ownership if it ever handles tenant documents, and document the data sent |
| AID-16 | Medium | `controllers/admin-ai.controller.ts`, `repositories/admin-ai.repository.ts`, schema `AiTool`/`CommunicationLine` | Line and tool schemas / DTOs | Caller holds `ai.*` or can read the DB | `verifyToken`/`webhookSecret` written to `metadata` plaintext; `externalHeaders` can hold secrets in plaintext; list/get line and tool responses include sensitive fields; access token ciphertext returned | Secret exposure, no rotation/redaction contract | Platform-only; access/app secret encrypted | Move all secrets to an encrypted secret store, redact DTOs, rotate and invalidate, never accept raw auth headers |

No **Critical** defect was confirmed. The absence is not a proof of security; it reflects that tenant AI is blocked.

---

## 32. Potential risks (not confirmed defects)

| ID | Risk | Why it is not confirmed | Required verification | Destination |
| --- | --- | --- | --- | --- |
| AIR-01 | A tenant-owned line marked `isDefault` is selected for a historical inbound when the line identifier is missing | `resolveLineAgent` has a global default lookup; the tenant guard only checks identifiers that are present | Test with a tenant default line and a historical inbound without `phoneNumberId` | 2.8C |
| AIR-02 | Historical outbox payload `lineContext` is trusted and could name a tenant line | The owner-consistency trigger checks columns; the JSON payload line is not a column. Upstream producers are trusted today | Adversarial producer test / resolver hardening | 2.8C |
| AIR-03 | Future memory keyed by phone collides across tenants sharing a contact phone | No memory service exists | Design review + two-tenant fixture | 2.8B/2.8C |
| AIR-04 | Prompt injection drives AID-01 tool calls with foreign IDs | AID-01 is confirmed; the exploit chain depends on model behavior and content | Red-team fixture with synthetic injected messages/documents | 2.8C |
| AIR-05 | AI stream events carry model text and conversation/citizen IDs without tenant | Room routing is revalidated by the gateway; Pub/Sub is internal | Two-tenant socket test with emulator | 2.8C/2.8H |
| AIR-06 | Provider data retention and residency are unverified | External contract, not in the repo | Provider policy review | 2.8F |
| AIR-07 | `AiRun` can link conversation/citizen/line of different owners | No such fixture exists; plain FKs allow it | Cross-owner insert test on disposable PostgreSQL | 2.8B |
| AIR-08 | Revocation during an in-flight tool does not stop the effect | No cancellation exists; preconditions vary | Barrier test with revocation between iterations | 2.8C/2.8G |
| AIR-09 | Aggregate cost exhaustion across many conversations | Per-run caps exist; no aggregate budget | Load experiment with many concurrent conversations | 2.8F |
| AIR-10 | External tool output is unbounded and injectable | AID-04/AID-10 cover parts; no size cap | Oversized response test | 2.8F |
| AIR-11 | Anthropic SDK availability differs by environment | Dynamic import; not declared | Dependency audit | 2.8F |
| AIR-12 | Batch windows merge fragments from companies sharing a phone | Existing documented residual; inbox batch key is phone-only | Two-tenant same-phone batch test | 2.8C |
| AIR-13 | Future browser session shared across tenants | No browser exists | Design + two-tenant fake browser test | 2.8F |
| AIR-14 | Future multicotizador credential shared across tenants | No adapter exists | Design + fake provider test | 2.8F |
| AIR-15 | Handover realtime event carries conversation but no tenant in the payload | Realtime outbox derives tenant from the conversation row | Two-tenant event test | 2.8D |
| AIR-16 | Global AI admin changes a tenant line's AI binding without tenant consent or audit | AID-03 is confirmed; the policy question is open | Product decision + audit test | 2.8B |

---

## 33. AI threat model

Full matrix with current treatment: [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md) §3 and [THREAT_MODEL.md](THREAT_MODEL.md). Summary:

| Threat family | Current state |
| --- | --- |
| Cross-tenant agent access | Contained by tenant AI block; configuration is global (open) |
| Cross-tenant memory | Not applicable today (historical only); no memory service |
| Cross-tenant knowledge retrieval | Not applicable: no RAG |
| Tool authorization bypass | **Open** (AID-01) |
| Confused deputy | **Open** (AID-01, AID-03) |
| Direct prompt injection | Partial: guardrail prompt only |
| Indirect prompt injection | **Open** (AID-10) |
| Credential leakage | **Open** (AID-04, AID-16) |
| Workflow manipulation | Not applicable: no workflow engine |
| Browser session leakage | Not applicable: no browser |
| SSRF | Partial mitigation (AID-04) |
| Unsafe output handling | Partial: code-pattern guardrail, no secret/PII filter |
| Unbounded execution | Partial: per-run caps, no aggregate budget |
| Cost exhaustion | **Open** (AID-09) |
| Unauthorized messaging | Contained by tenant block; AI outbound bypasses tenant chain (AID-05) |
| Duplicate external effects | **Open** for external tools; outbox is fenced |
| Stale authorization | **Open** during a run |
| Malicious documents | Not reachable in agent flow; internal test surface only |
| Recovery of uncertain effects | **Open** for AI tools |
| Sensitive logging | **Open** (AID-08) |

---

## 34. Reusable Phase 2.7 contracts

| Contract | Reuse for AI | Evidence |
| --- | --- | --- |
| `TenantContext` (user, membership, roles, permissions, capabilities, tenant status) | Human-initiated AI operations and admin boundary | `tenant-context.service.ts` |
| `DurableJobContext` branded union | Extend with a discriminated AI context; `ai` is currently not implemented | `durable-job-context.ts` |
| Scoped repositories (`Tenant/Messaging/Ticket/CRM/Bulk`) | Every AI tool and execution read/write | `*-scope.ts` |
| Outbox with owner + attempt fence + uncertain quarantine | AI-originated messaging and external effects | `outbox-processor.service.ts` |
| `DistributedRateLimiter` | AI model/tool budgets keyed by tenant/provider/agent | `distributed-rate-limiter.service.ts` |
| `DistributedSemaphore` | AI model/tool concurrency | `distributed-semaphore.service.ts` |
| `TenantWorkScheduler` / `FairWorkSelector` | Durable AI job fairness if AI becomes queue-based | `tenant-work-scheduler.service.ts` |
| `OutboxAdmissionService` | Backpressure for AI-originated outbound | `outbox-admission.service.ts` |
| Authorization invalidation | Agent/tool/credential/capability changes | `authorization-invalidation.service.ts` |
| Session policy | AI admin HTTP and human-initiated AI | `require-active-session.middleware.ts` |
| Operational observability contract | AI execution lifecycle metrics | `operational-observability.ts` |
| Retention/maintenance handlers | AI evidence retention | `operational-retention.service.ts` |

The AI agent is **not** a privileged user. `infrastructure` is not a commercial super-scope. `verified-tenant` does not replace a permission check. A rate-limit bucket is a budget, not an authorization.

---

## 35. Checkpoints 2.8B–2.8H

Detailed checkpoint contracts: [AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md) §11.

| Checkpoint | Objective | Exit criterion |
| --- | --- | --- |
| 2.8B | AI agent data ownership and configuration isolation | AI config is tenant-owned (or a read-only platform catalogue + tenant instances); admin boundary scoped; DTOs redacted; two-tenant PostgreSQL tests |
| 2.8C | AI execution context and tool authorization | Persisted AI execution identity; per-call authorization; tools bound to context; no private-resource tool without its own matrix; one read-only private tool verified |
| 2.8D | Tenant-aware workflows and automation | Workflow/automation ownership, immutable versions, trigger registry, bot activation authorization; no parallel engine |
| 2.8E | Messaging, handover and document integration | AI replies through the tenant outbound chain; handover domain operation; document ownership and extraction; no public storage |
| 2.8F | AI quotas, credentials and external effects | Token/cost accounting, AI rate/semaphore, tenant/provider credentials, external effect fence, SSRF hardening, uncertain recovery |
| 2.8G | Security, recovery and observability | Retention/redaction, cancellation, recovery policy, AI lifecycle metrics, audit |
| 2.8H | Security verification and final acceptance | Two-tenant PostgreSQL matrix, multiprocess, emulator, negative authorization, final verdicts |

No checkpoint is started by this document.

---

## 36. Test plan summary

Full matrix: [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md) §5. Fixtures required: Tenant A, Tenant B, dual user, Owner without AI permission, Agent A/B, Workflow A/B (future), Conversation A/B, synthetic Document A/B, independent fake credentials, fake AI provider, fake multicotizador, fake browser, disposable PostgreSQL, two workers, Pub/Sub emulator.

Mandatory scenarios include cross ownership, manipulated tool call, prompt injection, malicious document, cross memory, cross RAG (n/a until it exists), foreign credential, revoked actor, disabled agent, capability false, rate limiting, quotas, concurrency, idempotency, uncertain result, recovery, handover and blocked send.

The focused AI/FSM suite already executed in this phase passes 27 suites / 320 tests. It does not cover any of the scenarios above.

---

## 37. Blockers

| ID | Blocker | Impact |
| --- | --- | --- |
| RB-AI-TENANCY | No tenant ownership on AI configuration | 2.8B cannot authorize any AI operation per tenant |
| RB-AI-CONTEXT | No AI principal or durable execution identity | 2.8C cannot authorize per call |
| RB-BOT | Bot operations blocked for tenants | 2.8D needs an AI context |
| RB-AI-QUOTA | No AI budget or concurrency | 2.8F |
| RB-AI-SECRETS | Global AI credentials and plaintext secret paths | 2.8F |
| RB-IDENTITY | Production service identities external | 2.8H / pre-rollout |
| D-REVIEW | Independent review unavailable | Commercial rollout |
| D-CONSENT / D-OPTOUT | No approved consent/opt-out policy | Commercial rollout |
| D-RET | No approved retention periods | Commercial rollout |
| RB-LEGACY | AI paths outside the new coordination | Pre-rollout |
| AIR-01/AIR-02 | Default line and payload line-context edge cases | 2.8C |

---

## 38. Recommendation for Phase 2.8B

**Start with configuration ownership, not with execution.**

Concrete scope for 2.8B:

1. Decide the tenancy model for AI configuration: (a) every agent/topic/prompt/tool belongs directly to one tenant, or (b) a platform catalogue of read-only definitions plus tenant-owned instances. Option (b) preserves sharing intentionally but requires an explicit copy/override and tenant consent; option (a) is simpler to authorize. Record the decision as an ADR.
2. Apply the chosen owner to the full configuration graph with composite relations and tenant-leading indexes. Keep an explicit historical partition if legacy rows must remain.
3. Scope the admin AI surface: either a tenant-aware route family under `TenantContext`, or a platform route that requires an explicit tenant selector, tenant-administration authority, audit, and never returns credentials. Remove cross-tenant line mutation from an `ai.*`-only permission.
4. Minimize DTOs: no provider tokens, app secrets, auth headers, webhook secrets or metadata secrets.
5. Add negative tests: Tenant A cannot read/update Tenant B's agent, topic, prompt, tool, binding or line; a dual user is isolated per request; an Owner without AI permission is denied; a platform admin cannot silently bind a tenant line without an explicit authority.
6. Keep execution on private resources blocked. Do not add the AI capability, do not enable bot actions and do not wire the AI turn to tenant conversations in 2.8B.
7. Record the ownership decision in Engram and update the cross-domain register.

The first execution checkpoint after 2.8B (2.8C) must implement the AI principal and per-call authorization before any private tool is enabled. A tool that can mutate data must be enabled only after its full two-tenant matrix passes on disposable PostgreSQL.

---

## 39. Verification record

- Git state inspected; 196 pending entries; `git diff --check` clean.
- Prisma schema inspected: 73 models, 44 enums; 8 AI core models + `CommunicationLine` + `ConversationMeta`; no AI model has a tenant column.
- Migrations: 89 directories; no migration created or modified.
- AI code inspected: ingress, inbox boundary, orchestrator, FSM, registries, providers, runners, 12 tools, logger, multimodal, admin AI, handover, internal test surface, seed.
- Scopes inspected: CRM, messaging, ticket, bulk; historical consumers inventoried.
- Docs inspected: AGENTS.md, Phase 2.7H acceptance, handoff, blockers, cross-domain register, durable context, capabilities, observability, security matrix, threat model, table classification, rollout plan, README, ADR-001/ADR-002, task log and acceptance report headings.
- Focused tests executed: 27 suites / 320 tests passed with mocked/fake providers (no network).
- No real AI provider was called; no WhatsApp message was sent; no tenant was enabled; no shared database was migrated.
- CodeGraph was used for structural exploration and synchronized after the documentation changes.

---

## 40. Phase 2.8B implementation record

Phase 2.8B implemented AI configuration ownership and containment. It did not enable AI execution.

- `AiAgent`, `AiTopic`, `AiPrompt` and `AiTool` now carry `owner_scope` + `tenant_id`.
  Legacy rows are `platform_historical` (never a shared catalogue); tenant rows are
  `tenant` with a mandatory tenant.
- Relational children (`ai_agent_topics`, `ai_topic_tools`, `ai_runs`, `ai_tool_calls`) and
  `communication_lines` are validated by PostgreSQL triggers.
- The legacy `/admin/ai` surface is restricted to the historical partition and its DTOs no
  longer return credential material. Tenant configuration moved to `/tenant/ai`.
- External tools use a closed credential catalogue, a mandatory allowlist, HTTPS, no
  redirects and a bounded JSON response.
- `AgentRegistry` requires an explicit owner; a historical lookup cannot select a tenant
  default line (AIR-01).

Per-defect status: [AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md).
Tool authorization (AID-01) remains open for Phase 2.8C.

## Phase 2.8C evidence

AID-01 is closed for the admitted historical CRM mutation; unsupported selectors and effects are denied. It remains partial overall because there is no authorized private execution producer and several historical mutations are contained. AIR-02 and AIR-12 have persisted-row PostgreSQL regression coverage. See [Phase 2.8C acceptance](AI_EXECUTION_SECURITY_ACCEPTANCE.md) for every audit identifier.

## Phase 2.8C.1 evidence

AID-01 additionally has a tenant-bound adapter matrix under a default-off gate. AID-06/AID-07 move
from "deferred" to "implemented, not enabled": `tenant.ai.execution`, `ai_execution` and
`ai_runs.actor_user_id` exist, but no grant, tenant or capability is enabled. AIR-08 gains a mid-run
permission-revocation test. AID-01/AID-07 recovery and quarantine are covered by
`ai-private-execution`. Commercial execution remains blocked by insufficient evidence: no
authenticated producer, outbound path, quota or independent review. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).
