# AI Agent and Tool Inventory (Phase 2.8A)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Phase:** 2.8A (design-only audit). No functional code was modified, no migration was created, no tenant was enabled, no real AI provider was called, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Status vocabulary used in this document: **EV** existing and verified · **EUV** existing without sufficient verification · **PA** partial · **NE** not existing · **BL** blocked.

This inventory records only components that exist in the repository. A name in a document, a seed, or a directory is not treated as an implemented capability.

---

## 1. Effective AI components

| Component | File | Function | Responsibility | Producer | Consumer | Persistence | Owner | Scope | Effects | Risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Meta inbound webhook | `backend/src/routes/webhook.routes.ts`, `backend/src/controllers/webhook.controller.ts` | `receiveWebhookMessage` | Receive WhatsApp events, validate HMAC and idempotency, persist durable inbound work | Meta Cloud API | API process | `inbox_events`, `webhook_event_logs` | Persisted line (tenant or historical) | Public endpoint, provider-authenticated | Writes inbound events; may enqueue processing | Webhook payload is untrusted; owner must come from the line |
| Inbound ingestion | `backend/src/services/ingress/inbound-ingestion.service.ts` | `ingest` | Persist citizen, conversation, message and optional ticket from a verified receiving line | Webhook controller | Inbox processor | `citizens`, `conversations`, `messages`, `tickets`, `inbox_events` | Verified `CommunicationLine` | Tenant or historical, derived from line | Creates private operational rows; no AI | The webhook payload never contributes tenant identity |
| Inbound execution boundary | `backend/src/services/ingress/inbound-execution-boundary.ts` | `resolveInboundExecution` | Rebuild owner from persisted event + line; check tenant status and `messaging_inbound`; build `DurableJobContext` | Inbox processor (all transports) | Inbox processor | Reads `inbox_events`, `communication_lines`, `tenants` | Persisted event + line | Tenant, historical | Allow or park; no commercial effect | A payload cannot change the owner |
| Inbox processor | `backend/src/services/events/inbox-processor.service.ts` | `processItem`, `processBatchWindow` | Claim durable inbound events, apply boundary, build AI runtime, run orchestration | Webhook / Cloud Tasks / polling / batch recovery | Message orchestrator | `inbox_events`, `batch_windows`, `batch_window_claims` | Event owner | Tenant or historical | Can invoke AI, park, dead-letter | Batch windows are keyed by phone only (documented residual) |
| Inbox batching | `batch_windows`, `batch_window_claims` | `recoverBatchWindows` | Debounce inbound fragments into one AI turn | Inbox processor | Inbox processor | `batch_windows`, `batch_window_claims` | Phone + generation, no tenant column | Infrastructure | Merges fragments | A phone can be shared by companies; no tenant key in the window |
| AI runtime factory | `backend/src/services/orchestrator/ai-runtime.factory.ts` | `buildOrchestrator`, `buildRuntime` | Construct FSM, AI service, tool runner and repositories per process | Inbox processor | Message orchestrator | None (in-memory runtime) | Process | Historical scopes only (`historicalPlatform*`) | Instantiates AI dependencies | No tenant-aware runtime exists |
| Message orchestrator | `backend/src/services/orchestrator/message-orchestrator.service.ts` | `handleInboundMessage`, `handleInboundBatch` | Own one inbound turn: citizen/conversation, message persistence, FSM dispatch, farewell rules | Inbox processor | `FsmRouterV2` | `messages`, `conversation_meta` | Historical scope today | Historical only | Can invoke FSM/AI; writes inbound message | `assertTenantAwareLine` blocks tenant-owned lines with a non-retryable 409 |
| Conversation FSM V2 | `backend/src/ai/fsm/fsm-router-v2.ts` | `handle`, `executeToolTransition` | Lease the conversation, evaluate attention guards, invoke AI, apply tool-driven transitions and handover | Message orchestrator / tool runner | AI service, state machine, realtime | `conversation_meta` (lease, flow state, version) | Conversation | Historical scope today | State transitions, bot silencing, handover events | The lease is per conversation; no AI budget or principal |
| Conversation state machine | `backend/src/services/orchestrator/conversation-state-machine.ts` | `transition`, `transferToDepartment` | Validate FSM graph, optimistic version, attendance mode and bot kill switch | FSM router / handover | Repositories, realtime | `conversations`, `conversation_meta`, `tickets` | Conversation | Historical or tenant through the injected repository | Mutates conversation, ticket and attention mode | Authorization is the caller's scope, not the FSM's |
| AI service | `backend/src/ai/services/ai.service.ts` | `handleMessage`, `persistOutboundReply` | Resolve line agent, load history, run multimodal pre-processing, run orchestrator, persist reply and enqueue outbound | FSM router | Agent registry, orchestrator, outbox | `ai_runs` (through logger), `messages`, `outbox_events` | Historical scope today | Historical only | Sends an AI reply through the outbox; no tenant send authorization | No principal, no tenant, no quota, no tool context |
| Agent registry | `backend/src/ai/registry/agent.registry.ts` | `resolveLineAgent` | Resolve active line by external id, phone or global default, then active agent | AI service | AI service | Reads `communication_lines`, `ai_agents` | None (global query) | Global | Selects agent and line | Keyed by citizen phone for the line lookup; default line is not tenant filtered |
| Topic registry | `backend/src/ai/registry/topic.registry.ts` | `resolve` | Select active topic/prompt by preferred slug, keyword, default or fallback | AI orchestrator | AI orchestrator | Reads `ai_agent_topics`, `ai_topics`, `ai_prompts` | None | Global | Selects the system prompt | No tenant filter; global prompts are shared |
| Tool registry | `backend/src/ai/registry/tool.registry.ts` | `getToolsForTopic` | Load active tools linked to the selected topic and merge DB config | AI orchestrator | AI orchestrator, tool runner | Reads `ai_topic_tools`, `ai_tools` | None | Global | Defines the tools exposed to the model | Tool config includes URLs, headers and env key names |
| ReAct orchestrator | `backend/src/ai/orchestrator/orchestrator.ts` | `run` | Render prompt, create `ai_run`, loop provider calls, execute tool calls, enforce iteration/tool/duplicate limits, output guardrail | AI service | Provider, tool runner, AI logger | `ai_runs` | None | Global | Model calls, tool calls, final text | Limits are per run only; no deadline or token budget; no principal |
| Provider factory | `backend/src/ai/providers/provider.factory.ts` | `create` | Map `openai` to NVIDIA adapter, `anthropic` to Anthropic adapter | Orchestrator | Providers | None | None | Global | Selects provider | Provider credential is process-global |
| NVIDIA chat adapter | `backend/src/ai/services/nvidia.service.ts`, `backend/src/ai/providers/openai.provider.ts` | `generate` | OpenAI-compatible chat against NVIDIA NIM; model-specific system prompt injection | Orchestrator | NVIDIA NIM | None | Global env `NVIDIA_API_KEY` | Global | External AI call | No per-tenant identity, budget or data policy |
| Anthropic adapter | `backend/src/ai/providers/anthropic.provider.ts` | `generate` | Anthropic Messages API adapter | Orchestrator | Anthropic API | None | Global env `ANTHROPIC_API_KEY` | Global | External AI call | SDK is imported dynamically and is not a declared dependency |
| Internal tool runner | `backend/src/ai/runners/internal-tool.runner.ts` | `execute` | Map internal key to one of 12 tool classes | Tool runner | Tool classes | None (tools persist) | None | Global process | Dispatches tools | No per-call authorization context |
| Internal tools | `backend/src/ai/tools/*.ts` | `execute` | CRM, ticket, FSM, messaging and information operations | Internal runner | Repositories/services | `citizens`, `conversations`, `tickets`, `messages`, `outbox_events` | Historical scopes in each tool | Historical only | Local mutations and outbox sends | Model-supplied IDs are trusted (see AID-01) |
| External tool runner | `backend/src/ai/runners/external-tool.runner.ts` | `execute` | Validate JSON object, resolve URL/headers/env credential, call HTTP | Tool runner | External HTTP service | None | Admin-configured `ai_tools` row | Global | External read/mutation | SSRF guard is partial; arbitrary env key; no size bound |
| Tool policy | `backend/src/ai/security/tool-policy.ts` | `validateExternalTool` | Require safe URL, cap timeout, optional host allowlist | External runner | External runner | None | None | Global | Allow/deny | Allowlist is optional; no redirect validation |
| Tool runner | `backend/src/ai/runners/tool.runner.ts` | `execute`, `triggerFsmTransition` | Enforce topic tool allowlist, log `ai_tool_call`, timeout, apply FSM transition | Orchestrator | Internal/external runner, FSM | `ai_tool_calls` | None | Global | Tool effect + state transition | Context carries only conversation and correlation; it is not passed to tools |
| AI logger | `backend/src/ai/logging/ai.logger.ts` | `startRun`, `startToolCall`, `completeRun`, `failToolCall`, `blockToolCall` | Persist run and tool-call lifecycle | Orchestrator / tool runner | Operators, DB | `ai_runs`, `ai_tool_calls` | None | Global | Evidence rows with prompts and payloads | No tenant, attempt token, retention or redaction |
| Multimodal pre-processing | `backend/src/ai/services/multimodal.service.ts` | `prepare`, `extractContext` | Download inbound audio/image and transcribe/analyze before the model turn | AI service | NVIDIA Riva / Vision | None (returns text) | Line media store | Historical line today | Adds extracted text to the prompt | Only audio and image; document text is not integrated |
| Riva STT adapter | `backend/src/ai/services/nvidia-riva.service.ts` | `transcribeAudio` | Speech-to-text through NVIDIA Riva | Multimodal service | NVIDIA Riva | None | Global env | Global | External AI call | Global credentials and timeout |
| AI stream publisher | `backend/src/services/realtime/ai-stream-pubsub.service.ts` | `publishChunk`, `publishDone` | Publish stream deltas to the `ai-stream` topic | AI service callback | Realtime API subscriber / gateway | Pub/Sub only | None | Global, ordering by conversation | Ephemeral delivery of model text | Payload has no tenant id; room authorization is the gateway's |
| AI stream Pub/Sub route | `backend/src/routes/pubsub.routes.ts` | `POST /pubsub/ai-stream` | Decode push envelope and forward model deltas | Pub/Sub push | WebSocket gateway | None | Platform OIDC | Internal | Ephemeral socket events | Transport authentication is external |
| Admin AI HTTP surface | `backend/src/routes/admin-ai.routes.ts`, `backend/src/controllers/admin-ai.controller.ts`, `backend/src/repositories/admin-ai.repository.ts` | 28 route handlers | CRUD of agents, topics, prompts, tools and lines | Platform administrator | AI tables, lines | All AI configuration tables + `communication_lines` | No tenant | Global | Config changes and line credential changes | Global AI permission reaches every tenant line |
| Inbox AI agent read API | `backend/src/routes/ai-agents.routes.ts`, `backend/src/services/ai-agents.service.ts` | `listActiveAgents` | List active agents with their lines for the inbox filter | Inbox user | Frontend | Reads `ai_agents`, `communication_lines` | None | Global | Metadata read | Returns every tenant's line display names |
| Handover HTTP | `backend/src/routes/handover.routes.ts`, `backend/src/controllers/handover.controller.ts` | `take`, `release`, `escalate` | Force bot to human, human to bot, or escalate | Panel agent | Conversation state machine | `conversation_meta`, `conversations`, `tickets` | Historical conversation repository | Historical only (route wiring) | State transitions | Accepts arbitrary conversation UUID; no tenant context |
| Multimodal test surface | `backend/src/routes/multimodal-test.routes.ts`, `backend/src/services/multimodal-test/*` | 5 endpoints | Internal file tests for audio, document, image and video pipelines | Platform privileged user | Pipelines/providers | No durable tenant data | None | Global | Calls AI/OCR/media providers | Enabled by default, no tenant ownership, no persistence |
| Document OCR provider | `backend/src/services/multimodal-test/providers/document-ai-ocr.provider.ts` → `backend/src/services/ine/google-document-ai-ocr.provider.ts` | `extractText` | Send document bytes to Google Document AI | Document pipeline | Google Document AI | None | Global GCP credentials | Global | External OCR call | Global credentials; arbitrary document bytes |
| Native document text | `backend/src/services/multimodal-test/providers/native-document-text.stub.ts` | `extractNativeText` | Placeholder for local PDF/DOC extraction | Document pipeline | None | None | None | Global | None | Returns `null`: native extraction does not exist |
| Outbox processor | `backend/src/services/events/outbox-processor.service.ts` | `enqueue`, `processEventById`, `processTenantEvent` | Persist outbound intent, dispatch, fence attempts, tenant gate, rate limit and semaphore for tenant events | AI service / tools / messaging | WhatsApp provider | `outbox_events`, `messages` | Event owner | Historical or tenant | Sends WhatsApp messages | AI enqueues without a tenant owner; historical path resolves lines with `allowDefault: true` |
| Tenant outbound messaging | `backend/src/services/tenants/tenant-outbound-messaging.service.ts` | `send` | Authorized tenant send: context, permission, capability, line ownership, admission, idempotency, atomic message + outbox | Tenant HTTP routes | Outbox | `messages`, `outbox_events` | `TenantContext` | Tenant | Sends WhatsApp messages | Not used by the AI path |
| Line config resolver / cache | `backend/src/services/whatsapp/whatsapp-line-config.resolver.ts`, `backend/src/services/communication-line-cache.service.ts` | `resolve`, `getCommunicationLineCached` | Resolve line credentials, decrypt, cache with bypass support | Provider / media | WhatsApp provider | In-memory cache | Line | Tenant or historical | Enables provider calls | `allowDefault` can select a global default line |
| FSM lease lock | `backend/src/services/fsm-lock.service.ts` | `acquire`, `release` | Serialize one AI turn per conversation through `conversation_meta` | FSM router | FSM router | `conversation_meta` | Conversation | Historical only today | Prevents concurrent turns | Lease expiry is not proof an external call finished |
| AI seed | `backend/prisma/seed/dev/ai-module.seed.ts` | `seedAiModule` | Create smoke agent, topics, prompts, 12 internal tools, bindings and one line | Developer | Dev database | AI tables + line | None | Global dev data | Creates a working AI demo | Seed line is historical (no tenant) |

**Component count:** 30 real components. No workflow engine, automation engine, knowledge base, embedding store, vector index, RAG retriever, browser automation driver, multicotizador adapter, or AI memory service exists in the repository.

---

## 2. Internal tool catalogue

The 12 internal tools are registered in `InternalToolRunner` (`backend/src/ai/runners/internal-tool.runner.ts`). The model can only call a tool that the selected topic exposes through `ai_topic_tools`; `ToolRunner` re-checks that allowlist by name.

Common facts for every internal tool:

- **Handler:** `InternalToolRunner.execute` → tool class `execute`.
- **Tenant scope:** none is constructed from the executing conversation. Tools build their own historical scopes (`historicalPlatformCrmScope`, `historicalPlatformTicketScope`) or query Prisma directly.
- **Permissions / capabilities:** none are checked. There is no AI tenant capability and no tenant-assignable AI permission.
- **Principal:** none. The tool does not know which tenant, agent, user or execution it serves.
- **Audit:** only `ai_tool_calls` (input/output/status/duration) when invoked through `ToolRunner`. No `AuditLog` entry for tool effects.

| Name | Description | File | Parameter schema | Service invoked | Resources read | Resources written | Scope | External effect | Idempotency | Recovery | Class |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `createCitizen` | Create or recover a citizen by phone | `create-citizen.tool.ts` | Zod: `phone`, `profileName?`, `consentGiven?`, `openConversation?` | `CitizenRepository`, `ConversationRepository` | `citizens` | `citizens`, consent, canonical conversation | `historicalPlatformCrmScope('ai.create-citizen.legacy')` | None | Phone-based lookup; historical unique `(tenant, phone)` | Re-run is mostly idempotent by phone | LOCAL_MUTATION |
| `validateNeighborhood` | Validate a neighborhood against the official catalogue | `validate-neighborhood.tool.ts` | Own schema (query) | `NeighborhoodRepository` | `neighborhoods` | None | Global catalogue | None | Read-only | n/a | READ_ONLY |
| `updateCitizenProfile` | Save partial registration data | `update-citizen-profile.tool.ts` | Own schema | `CitizenRepository`, `NeighborhoodRepository` | `citizens`, `neighborhoods` | `citizens` | `historicalPlatformCrmScope('ai.update-citizen.legacy')` | None | Identity by citizen/phone | Re-run overwrites | LOCAL_MUTATION |
| `confirmCitizenRegistration` | Confirm a complete registration and close its ticket | `confirm-citizen-registration.tool.ts` | Zod: `citizenId?`, `phone?`, `conversationId?` | `CitizenRepository`, `TicketService` | `citizens`, `tickets` | `citizens.lead_status`, `tickets` | Historical CRM + historical ticket | None | Lead status set to converted; ticket close | Re-run returns not found/closed | LOCAL_MUTATION |
| `tagCitizen` | Assign tags to a citizen | `tag-citizen.tool.ts` | Zod: `citizenId`, tags | `CitizensService`, tagging, `AuditService` | `citizens`, `tags` | `citizen_tags`, `audit_logs` | `historicalPlatformCrmScope('ai.tag-citizen.legacy')` | None | Upsert per citizen/tag | Re-run safe | LOCAL_MUTATION |
| `sendMessage` | Persist and enqueue an outbound WhatsApp text | `send-message.tool.ts` | Zod: `phone`, `body`, `messageType`, `conversationId?`, `idempotencyKey?`, template placeholders | `CitizenRepository`, `ConversationRepository`, `OutboxMessageRepository`, `OutboxProcessorService` | `citizens`, `conversations` | `messages`, `outbox_events` | Historical CRM; historical conversation repo | WhatsApp send through outbox | Deterministic key from conversation/phone/body when absent | Outbox retry; no tenant gate | MESSAGE_SEND |
| `closeConversation` | Close the conversation and its active ticket | `close-conversation.tool.ts` | Zod: `conversationId`, `reason?`, `summary?` | `TicketService`, FSM transition | `tickets` | `tickets`, `conversation_meta` | Historical ticket + historical conversation | None | Ticket close is FSM-validated | FSM transition failure is logged, tool still reports closed | LOCAL_MUTATION |
| `closeTicket` | Close the active ticket or a ticket by id | `close-ticket.tool.ts` | Zod: `ticketId?`, `conversationId?`, `reason?`, `summary?` | `TicketService` | `tickets` | `tickets` | Historical ticket | None | FSM close rules | Closed ticket returns conflict | LOCAL_MUTATION |
| `assignDepartment` | Assign the active ticket to a department and hand over | `assign-department-v2.tool.ts` | Zod: `conversationId`, `departmentSlug` | `TicketService`, `HistoricalDepartmentSource`, FSM | `tickets`, `departments`, `conversation_meta` | `tickets`, `conversation_meta`, `conversations` | Historical ticket + historical CRM | None | Department hours and active check | FSM transition after tool | LOCAL_MUTATION |
| `escalateToHuman` | Escalate to a human and set the ticket in progress | `escalate-to-human.tool.ts` | Zod: `conversationId`, `reason?` | `PrismaService`, `TicketService`, FSM | `conversation_meta`, `tickets` | `tickets`, `conversation_meta` | Direct Prisma read + historical ticket | None | Transition graph validated | FSM transition after tool | LOCAL_MUTATION |
| `getMunicipalInfo` | Read municipal information | `get-municipal-info.tool.ts` | Own schema (category/query) | `EventRepository`, `HistoricalDepartmentSource` | `events`, `departments` | None | Historical platform CRM | None | Read-only | n/a | READ_ONLY |
| `getWeeklyEvents` | Read this week's published events | `get-weekly-events.tool.ts` | Own schema (category/day/location/registration/limit) | `EventRepository` | `events` | None | Historical platform CRM | None | Read-only | n/a | READ_ONLY |

### 2.1 External tools

External tools are rows in `ai_tools` with `kind='external'`. They are not enumerable from code and the seed creates none. The effective contract is:

- URL, method, headers, allowlist and credential env key come from the database, not from the model.
- The model supplies an arbitrary JSON object (`externalToolInputSchema = z.record(z.string(), z.unknown())`).
- `ExternalToolRunner` reads `process.env[externalAuthEnvKey]` and sends it as `Authorization: Bearer`.
- Classification is by method: `GET` → **EXTERNAL_READ**; `POST`/`PUT`/`PATCH`/`DELETE` → **EXTERNAL_MUTATION**.
- There is no per-tool idempotency key, attempt fence, persisted intent or recovery. A retry can repeat the external effect.
- There is no tenant ownership, quota or human confirmation.
- No external tool is invoked during this audit.

---

## 3. Prisma inventory (AI models and their dependencies)

### 3.1 AI core models

| Model | Table | PK | Relations / FK | Uniqueness | Indexes | Owner today | Config | Credentials | Audit | Sensitive data | Dependencies | Classification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `AiAgent` | `ai_agents` | `id` | topics, lines (`agentId`, `aiAgentId`), runs | `slug` | `isActive` | None (platform global) | provider, model, temperature, maxTokens, metadata | None | timestamps | metadata may embed prompt/topic IDs | `CommunicationLine`, `AiAgentTopic`, `AiRun` | PLATFORM_GLOBAL today → intended TENANT_SCOPED or platform template + tenant instance |
| `AiTopic` | `ai_topics` | `id` | system prompt, prompts, tools, agent links, runs | `slug` | `isActive`, `systemPromptId` | None | matcher keywords, prompt link | None | timestamps | prompt content indirectly | `AiPrompt`, `AiTopicTool`, `AiAgentTopic`, `AiRun` | PLATFORM_GLOBAL today → TENANT_RELATIONAL |
| `AiPrompt` | `ai_prompts` | `id` | topic (cascade), system-for-topics, agent links, runs | `(topicId, version)` | `(topicId, isActive)` | None | content, type, version, metadata | None | timestamps | system prompt text, may contain instructions and PII | `AiTopic`, `AiAgentTopic`, `AiRun` | PLATFORM_GLOBAL today → TENANT_SCOPED private content |
| `AiTool` | `ai_tools` | `id` | topic links, tool calls | `name` | `(kind, isActive)` | None | config JSON, internal key, URL, method, headers, auth env key, timeout, allowlist, schemas | env key reference; headers may hold secrets | timestamps | external URL, headers, env key name | `AiTopicTool`, `AiToolCall` | PLATFORM_GLOBAL today → TENANT_SCOPED (or platform definition + tenant instance) |
| `AiTopicTool` | `ai_topic_tools` | `id` | topic, tool (cascade) | `(topicId, toolId)` | `(topicId, isActive)`, `toolId` | Derived from topic/tool | sort order, required, active | None | createdAt | none directly | `AiTopic`, `AiTool` | TENANT_RELATIONAL intended |
| `AiAgentTopic` | `ai_agent_topics` | `id` | agent, topic, prompt (cascade) | `(agentId, topicId)` | `(agentId, isActive)`, `(topicId, isActive)`, `promptId` | Derived from agent/topic/prompt | priority, default, active | None | timestamps | binds a prompt version | `AiAgent`, `AiTopic`, `AiPrompt` | TENANT_RELATIONAL intended |
| `AiRun` | `ai_runs` | `id` | conversation, citizen, line, agent, topic, prompt (all cascade) | None | `(conversationId, createdAt)`, `(communicationLineId, createdAt)`, `(agentId, topicId, createdAt)` | Derived, potentially inconsistent | provider, model, status, steps, maxSteps, tool count, correlation | None | createdAt/finishedAt | input message, prompt snapshot, model response, error | `Conversation`, `Citizen`, `CommunicationLine`, `AiAgent`, `AiTopic`, `AiPrompt`, `AiToolCall` | PLATFORM_HISTORICAL today → TENANT_RELATIONAL (recommend immutable tenant owner) |
| `AiToolCall` | `ai_tool_calls` | `id` | run, tool (cascade) | None | `(runId, createdAt)`, `toolId`, `status` | Derived from run/tool | tool name, status, duration | None | createdAt/finishedAt | input/output payloads, error | `AiRun`, `AiTool` | TENANT_RELATIONAL intended |

### 3.2 AI-adjacent models

| Model | Table | Ownership | AI relevance | Classification |
| --- | --- | --- | --- | --- |
| `CommunicationLine` | `communication_lines` | `tenantId` nullable FK `RESTRICT`; historical partition | Binds a tenant to an AI agent; stores provider credentials and AI enablement | TENANT_SCOPED (historical NULL partition) |
| `ConversationMeta` | `conversation_meta` | `tenantId` nullable, conversation FK, line FK | Holds FSM state, version, lease, attention mode, handover trace | TENANT_RELATIONAL |
| `Conversation` | `conversations` | `tenantId` nullable; line FK | AI run parent; attendance mode and bot kill switch | TENANT_SCOPED |
| `Citizen` | `citizens` | `tenantId` nullable; `(tenant, phone)` unique | Contact identity used by AI memory and CRM tools | TENANT_SCOPED |
| `Message` | `messages` | `tenantId` nullable | Conversation history fed to the model; AI outbound reply | TENANT_SCOPED |
| `Ticket` | `tickets` | `tenantId` nullable | Target of assign/close/escalate tools | TENANT_SCOPED |
| `InboxEvent` | `inbox_events` | `tenantId` nullable + line | Durable AI trigger | INFRASTRUCTURE (tenant owner) |
| `OutboxEvent` | `outbox_events` | `tenantId` nullable + message/conversation/line/actor | AI reply and message-send delivery | INFRASTRUCTURE (tenant owner) |
| `TenantCapability` | `tenant_capabilities` | `tenantId` NOT NULL | No AI capability exists | INFRASTRUCTURE / tenant module availability |
| `TenantMembership` / `TenantRolePermission` | `tenant_memberships`, `tenant_role_permissions` | `tenantId` NOT NULL | No AI permission is assignable | TENANT authorisation |

### 3.3 AI enums

| Enum | Values | PostgreSQL type |
| --- | --- | --- |
| `AIProvider` | `openai`, `anthropic` | `ai_provider` |
| `AIToolKind` | `internal`, `external` | `ai_tool_kind` |
| `AIPromptType` | `system`, `tool`, `topic`, `fallback` | `ai_prompt_type` |
| `AIToolExecutionType` | `function`, `http` | `ai_tool_execution_type` |
| `AIToolHttpMethod` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `ai_tool_http_method` |
| `AIRunStatus` | `running`, `completed`, `failed`, `skipped` | `ai_run_status` |
| `AIToolCallStatus` | `running`, `completed`, `failed`, `blocked` | `ai_tool_call_status` |

The AI domain uses no enum for cancellation, uncertain external effects, approval or quota state.

### 3.4 Ownership classification summary

| Classification | Models |
| --- | --- |
| TENANT_SCOPED (implemented) | `CommunicationLine` (nullable historical), `Citizen`, `Conversation`, `Message`, `Ticket`, `Attachment`, `Campaign`, `Notification` |
| TENANT_RELATIONAL (implemented) | `ConversationMeta`, `TicketMessage`, `CampaignRecipient`, `OutboxEvent`/`RealtimeOutboxEvent` (infrastructure with tenant owner) |
| PLATFORM_GLOBAL legitimately today | `AiAgent`, `AiTopic`, `AiPrompt`, `AiTool`, `Neighborhood`, `Permission`, `Role` (platform) |
| PLATFORM_HISTORICAL / derived | `AiRun`, `AiToolCall` (no tenant column) |
| INFRASTRUCTURE | `InboxEvent`, `BatchWindow`, `BatchWindowClaim`, `RateLimitBucket`, `ConcurrencyResource`, `ConcurrencyLease`, `TenantWorkScheduler`, `AuthorizationInvalidationEvent`, `TenantCapability` |

No `tenantId` was added during this phase. The table above classifies the effective schema, not an intended one.

---

## 4. HTTP entry points

Session for every route below: the shared `requireActiveSession` middleware is mounted on `/api/v1` (`requireToken: false`). Where a JWT is present it must be bound to an active persisted refresh session. Public webhook and Pub/Sub push use their own transport authentication.

### 4.1 AI administration — `/api/v1/admin/ai`

Middleware for every route: `authMiddleware` + `requirePermissions(prisma, ['ai.view','ai.create'], 'all')`. Actor: platform user holding both global permissions (seed: SUPER_ADMIN only). No TenantContext, no capability, no tenant scope.

| Method | Path | Resource | Effects |
| --- | --- | --- | --- |
| GET | `/agents` | `ai_agents` | List agents with active topics/prompts |
| POST | `/agents` | `ai_agents` | Create agent |
| GET | `/agents/:id` | `ai_agents` | Read agent |
| GET | `/agents/:id/detail` | `ai_agents`, `communication_lines`, `ai_topics`, `ai_prompts`, `ai_tools` | Read full configuration and every line attached to the agent |
| PUT | `/agents/:id/topics` | `ai_agent_topics` | Replace topic/prompt assignments transactionally |
| PATCH | `/agents/:id` | `ai_agents` | Update agent |
| DELETE | `/agents/:id` | `ai_agents` | Soft delete (`isActive=false`) |
| GET | `/tools` | `ai_tools` | List tools with config and headers |
| POST | `/tools` | `ai_tools` | Create internal/external tool |
| GET | `/tools/:id` | `ai_tools` | Read tool |
| PATCH | `/tools/:id` | `ai_tools` | Update tool |
| DELETE | `/tools/:id` | `ai_tools` | Soft delete |
| GET | `/topics` | `ai_topics` | List topics |
| POST | `/topics` | `ai_topics`, `ai_topic_tools` | Create topic and optional tool links |
| GET | `/topics/:id` | `ai_topics`, `ai_tools`, `ai_prompts` | Read topic configuration |
| PATCH | `/topics/:id` | `ai_topics` | Update topic |
| DELETE | `/topics/:id` | `ai_topics` | Soft delete |
| POST | `/topics/:id/tools` | `ai_topic_tools` | Replace topic tool links |
| GET | `/prompts` | `ai_prompts` | List prompts with content |
| POST | `/prompts` | `ai_prompts` | Create prompt version |
| GET | `/prompts/:id` | `ai_prompts` | Read prompt content |
| PATCH | `/prompts/:id` | `ai_prompts` | Update prompt content in place |
| DELETE | `/prompts/:id` | `ai_prompts` | Soft delete |
| POST | `/prompts/:id/activate` | `ai_prompts` | Activate prompt and deactivate siblings |
| GET | `/lines` | `communication_lines` | List every line (tenant and historical) including credentials |
| POST | `/lines` | `communication_lines` | Create a tenantless line with encrypted provider credentials |
| GET | `/lines/:id` | `communication_lines` | Read any line including encrypted credentials |
| PATCH | `/lines/:id` | `communication_lines` | Update any line, credentials, AI enablement and agent binding |

### 4.2 Inbox agent read API

| Method | Path | Middleware | Actor | Permission | Capability | Scope | Effects |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/ai-agents` | `authMiddleware` + `requireAnyPermission(['conversaciones.view','tickets.view'])` | Panel user | Global inbox permission | None | Global `ai_agents` + `communication_lines` | Reads all active agents and their line display names |

### 4.3 Handover

| Method | Path | Middleware | Permission | Scope | Effects |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/v1/handover/take` | `jwtMiddleware` + `requirePanelRole` | `conversaciones.update` | Historical conversation repository | `BOT_FLOW → HUMAN_FLOW` for an arbitrary historical conversation UUID |
| POST | `/api/v1/handover/release` | same | `conversaciones.update` | Historical conversation repository | `HUMAN_FLOW → BOT_FLOW` |
| POST | `/api/v1/handover/escalate` | same | `conversaciones.update` | Historical conversation repository | Any state → `ESCALATED`, with optimistic version |

### 4.4 Internal multimodal test surface

| Method | Path | Middleware | Actor | Scope | Effects |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/v1/internal/test/audio/transcribe` | auth + panel role + `requireRole(SUPER_ADMIN, COORDINADOR)` + `MULTIMODAL_TEST_ENABLED` | Platform privileged user | None | Calls STT provider |
| POST | `/api/v1/internal/test/document/extract` | same | Platform privileged user | None | Calls native/OCR document providers |
| POST | `/api/v1/internal/test/image/analyze` | same | Platform privileged user | None | Calls vision provider |
| POST | `/api/v1/internal/test/video/process` | same | Platform privileged user | None | Calls media tools and providers |
| POST | `/api/v1/internal/multimodal/test` | same | Platform privileged user | None | Auto-detects and runs a pipeline |

`MULTIMODAL_TEST_ENABLED` defaults to `true` in `env.config.ts`. No tenant data is read by these routes, but any uploaded content is sent to external AI/OCR providers under global credentials.

### 4.5 Provider and transport entry points

| Method | Path | Authentication | Actor | Effects |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/webhook` | Verify token | Meta | Challenge |
| POST | `/api/v1/webhook` | HMAC per line + idempotency | Meta | Persist inbound events, enqueue |
| POST | `/api/v1/pubsub/ai-stream` | Platform OIDC at deployment | Pub/Sub | Forward AI stream chunks/done to gateway |
| POST | `/api/v1/pubsub/realtime` | Platform OIDC | Pub/Sub | Forward realtime events |
| POST | `/api/v1/pubsub/authorization` | Platform OIDC | Pub/Sub | Apply authorization invalidation |

### 4.6 AI-adjacent legacy conversation routes

These routes are not the AI engine, but they change bot/human attention and can feed it:

- `POST /api/v1/conversations/:id/handover`, `/:id/transfer`, `/:id/close`, `/:id/reopen`, `/:id/assign` — global panel permission, historical conversation repository.
- `POST /api/v1/conversations/bulk-action` with `activate_bot` / `deactivate_bot` or `send_message` / `close_tickets` — historical bulk worker only.
- `POST /api/v1/tenant/bulk` — tenant-aware, but only `send_message` and `close_tickets` are executable; bot actions are rejected at creation and execution until 2.8.

---

## 5. Model providers

| Provider | Adapter | SDK | Model source | Credential | Timeout | Retry | Streaming | Tool calling | Token usage | Logging | Data sent | Scope |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NVIDIA NIM (labelled `openai`) | `NvidiaService` → `OpenAIProvider` | `openai` (declared) | `ai_agents.model` | `NVIDIA_API_KEY` (global env) | FSM AI timeout 30 s; SDK timeout not set for chat | No explicit retry | Supported (`stream` metadata) | Supported | Normalized in `AIResponse.usage`, not persisted | Provider errors log URL and 8-char key prefix | System prompt, history, user text, tool schemas and tool results | Global |
| Anthropic | `AnthropicProvider` | `@anthropic-ai/sdk` (dynamic import, not declared) | `ai_agents.model` | `ANTHROPIC_API_KEY` (global env) | Not explicit | No explicit retry | Per adapter | Per adapter | Normalized, not persisted | Adapter logs | Same conversation content | Global |
| Google Document AI | `GoogleDocumentAiOcrProvider` | Google client in INE module | Processor config env | GCP credentials (global) | Pipeline timeout | Pipeline retries | n/a | n/a | n/a | Pipeline logs | Raw document bytes | Global |
| NVIDIA Riva (STT) | `NvidiaRivaService` | gRPC | `NVIDIA_MODELS` config | `NVIDIA_API_KEY` / Riva config | `NVIDIA_RIVA_TIMEOUT_MS` | `NVIDIA_RIVA_MAX_RETRIES` | n/a | n/a | n/a | Service logs | Audio bytes | Global |
| NVIDIA Vision | `NvidiaService.analyzeImage` | `openai` | `NVIDIA_MODELS.vision` | `NVIDIA_API_KEY` | `NVIDIA_MULTIMODAL_TIMEOUT_MS` | SDK retries disabled (`maxRetries: 0`) | No | n/a | Not persisted | Service logs | Base64 image (JPEG/PNG up to 5 MB) | Global |

No provider credential is configured per tenant or per agent. There is no fake AI provider in production code; tests mock the provider interfaces.

---

## 6. Test inventory

Focused execution in this phase (non-destructive, fake/mocked providers, no network):

```
pnpm --dir backend test -- --testPathPattern "unit/(ai|fsm)|ai-tools"
Test Suites: 27 passed, 27 total
Tests:       320 passed, 320 total
Time:        29.77 s
exit=0
```

| Suite | File | What it proves | What it does not prove |
| --- | --- | --- | --- |
| Agent metadata | `unit/ai/agent-metadata.test.ts` | Metadata validation for model parameters | Tenant isolation |
| AI service resilience | `unit/ai/ai-service.resilience.test.ts` | Provider unavailability and reply behaviour | Cross-tenant tool authorization |
| Provider adapters | `unit/ai/openai.provider.test.ts`, `anthropic.provider.test.ts` | Payload/stream/tool-call normalization | Real provider or credential isolation |
| Multimodal | `unit/ai/multimodal.service.test.ts`, `multimodal-pipeline.test.ts`, `multimodal-ingress.test.ts` | Media preprocessing and tenant-line ingress behavior | Document-to-agent integration |
| Riva / NVIDIA | `unit/ai/nvidia-riva.service.test.ts`, `nvidia.service.test.ts` | Adapter contracts | Global credential ownership |
| Prompt payload | `unit/ai/payload-builder.test.ts` | Encoding of user text and media context | Prompt-injection resistance |
| FSM guards | `unit/fsm/fsm-guards*.test.ts`, `fsm-router-v2.test.ts`, `fsm-transitions.test.ts` | State matrix, attention gate, lease, transitions | Tenant-owned execution |
| Tool runner | `unit/fsm/tool-runner-fsm.test.ts` | Allowlist, timeout, post-tool transition | Context binding of tool inputs |
| Orchestrator guardrails | `unit/fsm/orchestrator-guardrails.test.ts` | Iteration/tool/duplicate limits and output guardrail | Quotas, cost and deadline |
| Tool units | `ai-tools/createCitizen.test.ts`, `sendMessage.test.ts`, `tagCitizen.test.ts` | Tool behaviour with mocks | Cross-conversation or cross-tenant abuse |
| Admin assignment → runtime | `postgres/admin-ai-assignments.postgres.test.ts` | Agent/topic/prompt assignment and permission denial | Tenant-owned configuration (no tenant exists) |
| Line isolation | `postgres/conversation-line-isolation.postgres.test.ts` | Two lines keep separate conversations, messages, tickets and realtime line IDs | AI execution on tenant lines (blocked) |
| Inbox execution parity | `postgres/inbox-execution-parity.postgres.test.ts` | Cloud Tasks, polling, batching and recovery share the inbound boundary; tenant events are parked | AI behaviour (orchestrator is mocked) |
| FSM integration | `integration/fsm-v2-routing.test.ts` | Runtime wiring uses the FSM router | Provider calls |

No test exercises a real model, a real external tool, a tenant-owned AI turn, cross-tenant AI configuration, tool-call tampering, document prompt injection, AI quota or AI cancellation.

---

## 7. Verification commands used

```bash
grep -c '^model ' backend/prisma/schema.prisma        # 73
grep -c '^enum ' backend/prisma/schema.prisma         # 44
ls backend/prisma/migrations | wc -l                  # 90 entries incl. migration_lock.toml (89 migrations)
git status --porcelain=v1 -uall                       # 97 modified, 116 expanded untracked, 0 deleted
git diff --check                                     # clean
```

The counts match the reported Phase 2.7H baseline. No schema or migration was changed by this phase.

---

## 8. Phase 2.8B ownership update

| Item | Before 2.8B | After 2.8B |
| --- | --- | --- |
| AI configuration owner | None (global) | `owner_scope` + `tenant_id` on agents, topics, prompts, tools |
| Legacy rows | Global | `platform_historical`, `tenant_id NULL` |
| Bindings | Purely relational | Owner-derived and trigger-validated |
| `CommunicationLine` agent binding | Any agent | Same owner only (trigger) |
| `AgentRegistry` | Global line lookup | Mandatory owner; owner-filtered lines and defaults |
| Admin DTOs | Returned credentials/headers | Redacted; metadata only |
| External credential | Arbitrary `process.env[key]` | Closed server-side catalogue (empty by default) |
| `/admin/ai` lines | Every line | Historical lines only |
| Tenant AI admin | None | `/tenant/ai` configuration routes, no execution |

`AiRun` and `AiToolCall` still have no execution principal or attempt identity: that is
Phase 2.8C, not an ownership column.

Phase 2.8C.1 adds `AiRun.actorUserId` as the initiating human actor of a `human_initiated` run and
keeps execution identity in the same table. It adds no ownership column to configuration rows and
persists no delegated permission or capability snapshot.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 adds no agent tool. Reconciliation and approval are operator surfaces, not AI-callable tools: an AI principal can never approve or reconcile.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
