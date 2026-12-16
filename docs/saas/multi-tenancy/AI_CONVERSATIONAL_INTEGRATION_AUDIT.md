# AI Conversational Integration Audit (Phase 2.8E.0)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `d8bc1b2`
**Date:** 2026-12-14
**Nature:** read-only audit. No code, schema, migration, permission, capability or
gate was changed. No real provider, WhatsApp line, customer document or
multicotizador was called. No regression suite was re-run; the evidence below is
code, schema and the accepted 2.8D.5.1 record.

Status vocabulary: **EX** exists and is verified in code · **PA** partially exists ·
**NE** does not exist · **BL** blocked by a gate or an explicit decision · **STUB**
placeholder only.

---

## 1. Effective baseline (verified, not copied)

| Item | Value | Evidence |
| --- | --- | --- |
| Branch / HEAD | `develop` / `d8bc1b2` | `git status`, `git rev-parse HEAD` |
| Working tree | modified + untracked (uncommitted 2.8D.5.1 work) | `git status --short` |
| Prisma models / enums | 82 / 54 | `grep -c '^model '` / `grep -c '^enum '` on `backend/prisma/schema.prisma` |
| Migration directories | 98, last `00000000000097_work_class_fairness_partition` | `ls backend/prisma/migrations` |
| Workflow step types | `validate_input`, `transform_data`, `condition`, `ai_execution`, `domain_tool`, `wait_for_event`, `finish` (`external_tool` blocked) | `workflow-graph.validator.ts` |
| Workflow lifetime | default 900 s, maximum 3600 s | `WORKFLOW_RUNTIME_LIMITS` in `workflow-data.ts` |

The reported PostgreSQL invalidation failure under contention and its isolated
rerun are recorded in `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md` §11. This audit
neither re-ran nor resolved it. `RB-INV` remains open.

---

## 2. Effective ownership graph

Only relations that exist in the schema are drawn. Dashed relations are
nullable or derived.

```mermaid
erDiagram
  Tenant ||--o{ CommunicationLine : owns
  Tenant ||--o{ Conversation : owns
  Tenant ||--o{ Citizen : owns
  Tenant ||--o{ Ticket : owns
  Tenant ||--o{ Attachment : owns
  Tenant ||--o{ AiAgent : configures
  Tenant ||--o{ WorkflowDefinition : owns
  CommunicationLine ||--o{ ConversationMeta : "receives on"
  CommunicationLine ||--o{ AiRun : "serves"
  Citizen ||--o{ Conversation : opens
  Conversation ||--o{ Message : contains
  Conversation ||--o{ Ticket : "active ticket"
  Conversation ||--o{ AiRun : "is context of"
  Message ||--o{ Attachment : "media rows"
  Message ||--o| AiRun : "source_message_id (unique)"
  Ticket ||--o{ Message : "via TicketMessage"
  AiAgent ||--o{ AiRun : executes
  AiRun ||--o{ AiToolCall : invokes
  WorkflowDefinition ||--o{ WorkflowVersion : versions
  WorkflowVersion ||--o{ WorkflowExecution : instantiates
  WorkflowExecution ||--o{ WorkflowStepExecution : snapshots
  WorkflowStepExecution ||--o| AiRun : "ai_run_id (unique)"
  WorkflowStepExecution ||--o{ WorkflowWait : waits
  WorkflowExecution ||--o{ WorkflowWait : owns
```

Key facts:

- `AiRun` has **no tenant column**. Its owner is derived through
  `conversationId`, `citizenId` and `communicationLineId`.
- `WorkflowExecution` is directly tenant-owned and also carries the initiating
  user.
- `Attachment` has an explicit nullable `tenantId`; `NULL` is the historical
  partition, never a fallback.
- `Conversation`, `Message`, `Ticket`, `Citizen` and `CommunicationLine` are
  tenant-owned with composite `(tenant_id, id)` keys.

---

## 3. Inbound pipeline reconstructed from code

### 3.1 Transport and persistence

| # | Stage | Effective behavior | Status |
| --- | --- | --- | --- |
| 1 | Meta verification | `GET /webhook` checks `hub.verify_token` against `WHATSAPP_VERIFY_TOKEN`. | EX |
| 2 | Signature | `metaSignature` middleware resolves the receiving line by `phoneNumberId`, reads its encrypted app secret and validates the HMAC. Cached line reads bypass the cache for HMAC. | EX |
| 3 | Idempotency | `idempotency` middleware deduplicates by `wamid` before the controller. | EX |
| 4 | Parse | `WebhookParserService` validates the WhatsApp payload shape. Unparseable payloads return 200 and are ignored. | EX |
| 5 | Durable inbox | `InboundIngestionService.ingest` upserts `inbox_events` by unique `wamid` inside a transaction, before the 200 response. | EX |
| 6 | Line ownership | The receiving line is resolved from the persisted `phoneNumberId`. A tenant line yields `tenantId`; a legacy line yields `NULL` (historical partition). The payload never contributes tenant identity. | EX |
| 7 | Conflict checks | An existing inbox row with another tenant or line is rejected (`INBOX_TENANT_MISMATCH`, `INBOX_LINE_MISMATCH`). | EX |
| 8 | Tenant admission | Inactive tenant or disabled `messaging_inbound` keeps the durable event with its owner but does not create a consumer. | EX |
| 9 | Contact / conversation | Citizen `findOrCreate` and canonical conversation `findOrCreateCanonical` run in the line-derived scope; the conversation is bound to the receiving line and tenant. | EX |
| 10 | Ticket | An active ticket is created/attached only when the `tickets` capability is enabled (or the line is historical). | EX |
| 11 | Message | `Message` is created with the line-derived tenant, unique inbound idempotency key `inbound:<wamid>` and `meta` containing media descriptors. | EX |
| 12 | Attachment row | For inbound media, an `Attachment` is created with `providerMediaId`, the provider media id as provisional `storageKey`, tenant, line, declared MIME, `fileSizeBytes = 0` and `processing_state = pending`. | EX |
| 13 | Realtime | Message/conversation realtime events commit in the same transaction through the realtime outbox. | EX |

### 3.2 Consumption and AI turn

| # | Stage | Effective behavior | Status |
| --- | --- | --- | --- |
| 14 | Enqueue | Batching window (keyed by phone only) or Cloud Tasks / polling dispatch. | EX, PA |
| 15 | Execution boundary | `resolveInboundExecution` re-reads the inbox event, line, tenant status and `messaging_inbound` capability for every transport. | EX |
| 16 | Orchestrator | `InboxProcessorService` builds the **historical** AI runtime and calls `MessageOrchestratorService.handleInboundMessage`. | EX |
| 17 | Tenant-aware guard | `assertTenantAwareLine` throws `409 TENANT_AWARE_INBOUND_BLOCKED` when the receiving line belongs to a tenant. | BL |
| 18 | Agent resolution | `AgentRegistry` resolves line/agent/global default; no tenant-aware inbound runtime exists. | PA |
| 19 | Conversation FSM | `FsmRouterV2` lease, attention guards and AI invocation exist for the historical path. | EX, historical |
| 20 | Multimodal | Audio and image only are downloaded and transcribed/analyzed before the model turn. Documents are not processed. | PA |
| 21 | AI execution | `AiRun` admission supports `historical_compat` and `human_initiated`; tenant inbound AI has no producer. | BL |
| 22 | Handover | FSM guards consult `attendanceMode`, `botEnabled`, `flowState` and assignment. | EX |
| 23 | Media archive | `MessageMediaService` downloads provider media, validates MIME/size/hash, stores privately under the tenant namespace and updates the attachment to `stored`. | EX |
| 24 | Workflow event | No inbound producer records a workflow event. `conversation.message_received` is `blocked` in the catalogue. | BL |

### 3.3 Historical vs tenant-aware

- **Historical flow:** a line with `tenant_id NULL` reaches the legacy orchestrator
  and FSM with `platform_historical` scopes. It still works under the historical
  partition.
- **Tenant-aware persistence:** webhook → inbox → citizen/conversation/ticket/message
  and attachment metadata are tenant-owned and operational when the tenant,
  line, `messaging_inbound` and (for tickets) `tickets` capability allow it.
- **Tenant-aware AI turn:** not operational. The orchestrator explicitly blocks
  tenant lines. This is a deliberate containment, not a missing error.
- **Document understanding:** not part of any inbound turn.

```mermaid
flowchart TD
  M[Meta webhook] --> S[HMAC per line]
  S --> I[Idempotency by wamid]
  I --> P[Parse payload]
  P --> EV[InboxEvent upsert by wamid]
  EV --> L{Receiving line owner}
  L -->|tenant| TP[Tenant-scoped citizen / conversation / ticket / message / attachment]
  L -->|historical| HP[Historical partition rows]
  TP --> G1{messaging_inbound + tenant active}
  G1 -->|no| PARK[Event parked with owner]
  G1 -->|yes| Q[Batch or task dispatch]
  Q --> B[Inbound execution boundary]
  B --> O[Message orchestrator]
  O --> G2{Line has tenant?}
  G2 -->|yes| BLK[409 TENANT_AWARE_INBOUND_BLOCKED]
  G2 -->|no| FSM[Historical FSM + AI runtime]
  FSM --> R[AI reply via outbox]
  TP --> MM[MessageMediaService]
  MM --> GCS[Private tenant-namespaced storage]
```

---

## 4. Existing AI execution integration

| Component | State | Evidence |
| --- | --- | --- |
| Persisted execution identity (`AiRun`, `AiToolCall`) | EX | schema; `AI_EXECUTION_IDENTITY_AND_PRINCIPALS.md` |
| Principals `historical_compat`, `human_initiated` | EX | `ai-execution-authorization.ts` |
| Principals `inbound_provider`, `automation`, `platform_maintenance` | BL | ADR-006; `WORKFLOW_TRIGGER_BOUNDARY_AND_AUTONOMY.md` |
| Per-call tool authorization | EX | `AiExecutionAuthorization.invoke` |
| Resource binding from persisted inbound message | EX | `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md` §2 |
| Transaction-bound tenant domain adapters | EX behind gates | `tenant-domain.adapter.ts` |
| Durable AI dispatch + worker | EX wiring, not deployed | `DurableAiExecutionDispatcher`, `AiExecutionWorker` |
| Operational gates | off by default | `TENANT_PRIVATE_AI_EXECUTION_ENABLED`, `AI_EXECUTION_WORKER_ENABLED` |

`human_initiated` authority is the actor's **live** membership, permission
(`tenant.ai.execution`), tenant status and `ai_execution` capability, re-read at
every step. It is not a stored permission snapshot. The configuring actor is not
the executing principal.

---

## 5. Events and WorkflowWait

`workflow_event_catalog` is the closed physical list:

| Event type | Resource | Producer | Status | Manual resume |
| --- | --- | --- | --- | --- |
| `customer.information_provided` | `conversation` | `manual_resume` | enabled | yes |
| `conversation.message_received` | `conversation` | `inbound_provider` | blocked | no |

- One wait per logical step may be `waiting`; one event is consumed by at most
  one wait (`UNIQUE(consumed_by_wait_id)`).
- Correlation requires tenant, event type, resource kind/id, `occurred_at` within
  `[not_before_at, expires_at]`, a live wait, a valid payload schema and
  revalidated authority.
- An event is transport evidence, never authority. It cannot start an execution
  and cannot change the principal kind.
- `WorkflowWait.expires_at` is `min(wait timeout, execution deadline)`. With the
  current maximum execution lifetime of one hour, a wait can never outlive it.

---

## 6. Resource binding: where identifiers enter

| Entry point | Identifiers accepted | Effective binding |
| --- | --- | --- |
| Webhook payload | `phoneNumberId`, contact phone, `wamid`, profile name, media id/MIME/filename | Line resolved server-side; phone is contact data, not authority; tenant never taken from payload |
| `InboxEvent` | Persisted `tenantId`, `communicationLineId`, `wamid`, phone | Re-read at every execution boundary |
| `AiRun` admission | `conversationId`, `citizenId`, `communicationLineId`, `agentId`, `topicId`, `promptId`, `sourceMessageId` | SQL joins prove all resources belong to the same tenant, line and source message |
| AI tool input | Tool-specific fields such as `conversationId`, `citizenId`, `phone`, `ticketId`, `departmentSlug` | Compared with the persisted binding; a mismatch is denied; adapters derive the target from the binding |
| Workflow input | `sourceMessageId` for AI/domain-tool steps | Message → conversation → citizen/line resolved from rows |
| Workflow step output | Arbitrary JSON produced by a previous step | Data only; never proof of access |
| Wait event payload | Schema-bounded JSON | Validated against `expected_schema`; resource id must equal the wait's bound conversation |
| Model output | Tool name, arguments, text | Untrusted; the advertised list and server policy decide |

No phone, contact name or model-supplied UUID is sufficient authorization.

---

## 7. Handover inventory

| Mechanism | Where | Effective scope |
| --- | --- | --- |
| `Conversation.attendanceMode` (`bot`/`human`) | schema, `fsm-guards`, AI admission SQL | Authoritative bot silencing |
| `Conversation.botEnabled` | schema, `fsm-guards`, AI admission SQL | Kill switch |
| `ConversationFlowState` (`BOT_FLOW`, `REGISTERING`, `HUMAN_FLOW`, `ESCALATED`, `DEPARTMENT_ROUTING`, `CLOSED`, …) | `conversation_meta`, FSM | Attention routing |
| `assignedUserId`, `assignedDept` | `conversations`, `tickets` | Assignment, not domain authority |
| Active ticket | `tickets`, `conversations.activeTicketId` | Case ownership |
| `handoverAt`, `handoffKind` | `conversation_meta` | Trace and configuration-digest input |
| Legacy handover HTTP (`/handover/take|release|escalate`) | `handover.controller.ts` | Historical conversation repository; no tenant context |
| Tenant AI adapters (`assignDepartment`, `escalateToHuman`, `closeConversation`) | `tenant-domain.adapter.ts` | Bound conversation, FSM transition, bot silencing, behind gates |
| Tenant conversation routes | `conversations.service.ts` | Tenant-scoped assignment/transfer/close/reopen |

Handover is checked at AI admission and at every model step/tool invocation:
`configuration()` requires `bot_enabled`, `attendance_mode = 'bot'` and
`isBotAllowed(flowState)`; `handoverAt` is part of the configuration digest, so a
handover invalidates the next boundary. A handover **does not** cancel an
in-flight provider request and **cannot** undo an already confirmed effect. The
`lease()` path deliberately allows the run that performed a handover tool to
commit its own final status.

---

## 8. Document and attachment inventory

| Capability | State | Evidence |
| --- | --- | --- |
| Inbound WhatsApp document persisted as message + attachment metadata | EX | `message.repository.ts` `createInTransaction` |
| MIME, size, hash, storage key fields | EX | `Attachment` model; `MediaValidationStream` |
| Private tenant-namespaced storage for message media | EX | `GcsMediaStorage.key`, `MessageMediaService` |
| Download authorization | EX for tenant messaging media (permission + capability + ownership); AI document download is not implemented | `message-media.service.ts`, `TENANT_CAPABILITIES.md` |
| Media worker | EX | `MessageMediaService.reconcile` |
| PDF / Office / image / audio MIME allowlist at storage | EX | `media-policy.ts` |
| OCR | PA, internal test surface only | `DocumentAiOcrProvider` |
| Native PDF/DOC text extraction | STUB | `NativeDocumentTextStub` returns `null` |
| Text chunking in the test pipeline | EX, test surface | `document-test.pipeline.ts` |
| Multimodal AI provider for documents | NE | `multimodal.service.ts` handles audio/image only |
| Classification of documents | NE | no classifier |
| Structured extraction with evidence | NE | no schema/validator |
| Document → workflow integration | NE | no step type or producer |
| Document access through AI execution | NE | `AiExecutionAuthorization` binds messages, not attachments |
| Retention periods for documents | BL | `D-RET` |

Attachment `storageKey` is a Meta media id until the media worker archives the
bytes; therefore any document consumer must require `processing_state = stored`
and a tenant-owned key, not the provisional value.

---

## 9. Capabilities, permissions and gates

| Control | Current state |
| --- | --- |
| `ai_execution` capability | Catalogue row exists; default off; global gate `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false` |
| `workflows_execution` capability | Catalogue row exists; default off; global gate `TENANT_WORKFLOW_EXECUTION_ENABLED=false` |
| `messaging_inbound`, `messaging_media`, `messaging_outbound` | Catalogue rows; outbound has a global gate; all default off per tenant |
| `tenant.ai.execution` | Catalogue-only permission; no automatic grant |
| `tenant.workflows.execution.{start,read,cancel,resume}` | Catalogue-only permissions; no automatic grant |
| `tenant.messaging.send` | Catalogue-only; outbound also needs capability and gate |
| Inbound provider principal | Not enabled |
| Autonomous trigger | Not enabled |
| Owner auto-grant | None |

A capability is module availability, never a permission. A configuration
permission is never execution authority.

---

## 10. Implemented / blocked / nonexistent

**Implemented (EX):** authenticated inbound persistence with tenant ownership;
durable inbox; private media archival; conversation/ticket/message ownership;
AI execution identity and per-call authorization for the two admitted
principals; durable workflow runtime with waits, receipts, recovery and fenced
attempts; handover state and bot silencing; tenant capability and permission
catalogues.

**Partially implemented (PA):** tenant-aware inbound AI turn (blocked by an
explicit guard); batching keyed by phone only; document OCR only on an internal
test surface; handover mid-run semantics (stops new effects, not in-flight ones);
attachment ownership for AI document access.

**Blocked (BL):** inbound provider AI principal; autonomous workflow triggers;
inbound workflow event producer; real document processing for tenants; real
outbound messaging; multicotizador; commercial enablement.

**Nonexistent (NE):** document classification; structured extraction contract;
field evidence; document-to-workflow step; human-approval contract for
commercial effects; quotation persistence model; tenant AI provider credentials.

---

## 11. Findings and risks

No new confirmed critical defect was found in this read-only audit. The
following are material gaps, not proven vulnerabilities:

1. **Tenant inbound AI is blocked at the orchestrator**, so any design that
   assumes an existing private inbound AI turn is wrong.
2. **Batch windows are keyed by phone only** (`batch_windows.phone`), with no
   tenant column. A phone shared by two tenants can mix fragments. This is a
   documented residual, not a new finding.
3. **Legacy handover routes lack tenant context**; tenant handover goes through
   tenant-scoped routes/adapters.
4. **A document attachment is not an AI resource**: the AI binding is message →
   conversation → citizen/line, not attachment. Reading a document requires a
   new, explicit binding.
5. **No inbound event producer exists**; the blocked catalogue entry is not a
   partial producer.
6. **Workflow waits are capped by the execution deadline** (default 15 min, max
   1 h), which is incompatible with a customer answering hours or days later.
7. **`UNIQUE(source_message_id)` on `AiRun`** limits one AI child per source
   message, hence one `ai_execution` step per workflow in the MVP.
8. **No evidence exists for document prompt-injection resistance** beyond
   generic untrusted-content labelling; adversarial row #18 remains PARTIAL.

---

## 12. Verdict A

**A. Conversational pipeline audit: APPROVED WITH EXPLICIT CONDITIONS.**

The effective pipeline, ownership boundaries and blocked surfaces are
documented and match the code inspected. Conditions: the tenant-aware AI turn
remains blocked; batching remains phone-keyed until a tenant-keyed design is
approved; no document pipeline may assume it already exists; and the open
`RB-INV` latency item is not resolved by this audit.
