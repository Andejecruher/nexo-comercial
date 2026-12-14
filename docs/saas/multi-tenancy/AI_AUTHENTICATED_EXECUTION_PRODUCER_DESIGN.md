# Authenticated Execution Producer Design (Phase 2.8D.0)

**Status:** design only. No route, controller, service, schema or migration is created by this
document. No AI execution is enabled. `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`,
`TENANT_OUTBOUND_MESSAGING_ENABLED=false`, no tenant holds `ai_execution` and no role holds
`tenant.ai.execution`.

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `eecaaf3`
**Scope:** the authenticated producer frontier for `human_initiated` executions, the audit of every
current and future `AiRun` producer, and the semantics of a manual execution.

**Related:** [ADR-006](ADR-006-ai-execution-principal-and-delegation.md),
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md),
[workflow engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md),
[execution and recovery contract](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
[authorization and trigger policy](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md).

---

## 1. Decision summary

1. A tenant HTTP route is a **transport**, not an authority. It must resolve the execution
   selection server-side and call the existing admission boundary
   `AiExecutionAuthorization.start`; it may never construct an `AiExecutionScope`, insert an
   `AiRun`, or place a tenant/actor/permission in the execution authority.
2. A producer needs an explicit **server-resolved selection**: source message, conversation,
   citizen, communication line, agent, topic and prompt. Today those are all required by
   `AiRun` and by migration 91. A producer that cannot resolve them cannot create an execution
   without weakening the 2.8C.1 contract.
3. The proposed route is `POST /api/v1/tenant/ai/executions` **plus** status, result and cancel
   sub-routes. The path is a proposal, not a decision; the contract is what matters.
4. `human_initiated` means **"an authenticated tenant actor asks the platform to process an
   existing, tenant-owned inbound message with the tenant's own agent."** It does not mean
   "run any agent", "run a workflow", "run an administrative test" or "run without a
   conversation".
5. A generic "execute tool" endpoint is forbidden. There is no producer that lets a caller choose
   a tool, operation, scope, tenant or permission.
6. Creating and accepting an execution is not a completed result. Accepted means `202`; a terminal
   result is read from the run, never fabricated by the producer.

---

## 2. Effective producer inventory (verified)

| # | Producer | Path | Principal | State | Evidence |
| --- | --- | --- | --- | --- | --- |
| P-1 | Historical inbound orchestration | `InboxProcessorService` → `AIService.handleMessage` → `AIOrchestrator.run` → `AiExecutionAuthorization.start` | `historical_compat` | **Only admitted runtime producer.** Requires a persisted inbound historical message. | `backend/src/services/events/inbox-processor.service.ts`, `backend/src/ai/orchestrator/orchestrator.ts` |
| P-2 | Orchestrator admission call | `AIOrchestrator.run` calls `start` with `principal: { kind: 'historical_compat' }` hard-coded | `historical_compat` | Hard-coded; no HTTP, workflow or automation path. | `orchestrator.ts:135-145` |
| P-3 | Legacy logger fallback | `AIOrchestrator.run` falls back to `AILogger.startRun` when `admission` is `undefined` | none (unclassified row) | Reachable structurally; `AiRun` rows are created with all principal columns `NULL`. The migration-91 `CHECK` explicitly preserves this legacy shape. No authority is granted, but this is a second write path. | `backend/src/ai/logging/ai.logger.ts:21-41`, `orchestrator.ts:143` |
| P-4 | Tenant HTTP producer | none | — | **Does not exist.** `tenant-ai.routes.ts` is configuration-only (`/agents`, `/tools`, `/topics`, `/prompts`, `/lines`). No execution route. | `backend/src/routes/tenant-ai.routes.ts` |
| P-5 | Workflow / automation producer | none | — | **Does not exist.** No workflow model, table or route. | `backend/prisma/schema.prisma` (73 models), no workflow entity |
| P-6 | `human_initiated` tests | `ai-private-execution.postgres.test.ts` etc. | `human_initiated` | Synthetic fixtures only; not a production producer. | `backend/src/__tests__/postgres/ai-private-execution.postgres.test.ts` |
| P-7 | Direct repository/seeding writes | tests, seeds | none | Test/seed rows only. Must never be referenced as a producer. | `ai-configuration-ownership.postgres.test.ts` |

### 2.1 Confirmed structural observations (not vulnerabilities)

- **OBS-PROD-1 — `AILogger.startRun` is a second `AiRun` writer.** It inserts a row with
  `principal_kind = NULL`, no source message, no digest and no attempt token. Migration 91 permits
  this shape only to preserve unclassified legacy rows, not to authorize new work. The fallback is
  only taken when authorization is not wired, but the type is optional
  (`constructor(..., private readonly authorization?: AiExecutionAuthorization)`), so a future
  caller can compile a path that bypasses admission. **This is a structural risk, not an exploitable
  defect today**, because no consumer exposes it and no execution is enabled.
- **OBS-PROD-2 — `human_initiated` has no production producer.** `start` is only invoked from the
  orchestrator with `historical_compat`. The guarantee exists but is unreachable in production.
- **OBS-PROD-3 — `AIService.handleMessage` forces the historical owner.** It queries
  `conversation.tenantId = null` and resolves the agent with
  `owner: { kind: 'platform-historical' }`. A tenant conversation cannot enter the historical path
  through this method. This is correct containment, and it means the tenant producer must be a new,
  explicitly wired path.
- **OBS-PROD-4 — migration 91 upgrade (90 → 91) has no dedicated test.** The 2.8C.1 acceptance
  records a fresh `migrate deploy` through all 92 migrations. There is no `ai-execution-upgrade`
  suite equivalent to `durable-job-upgrade.postgres.test.ts` or
  `campaign-tenant-upgrade.postgres.test.ts`. Fresh is not upgrade. **This is a prerequisite for
  2.8D.1, not an accepted substitute.**

---

## 3. Invariants every producer must satisfy

| ID | Invariant |
| --- | --- |
| P-INV-1 | The producer resolves `sourceMessageId`, `conversationId`, `citizenId`, `communicationLineId`, `agentId`, `topicId`, `promptId` from persisted rows. None comes from the payload as authority. |
| P-INV-2 | The producer never inserts `AiRun` and never constructs `AiExecutionScope`. It calls `AiExecutionAuthorization.start` and receives an admission or `undefined`. |
| P-INV-3 | The tenant is derived from the conversation/config relation, never from `tenantId` in the body, query or header. `X-Tenant-ID` selects context and never authorizes. |
| P-INV-4 | The actor is `req.user.id` from the verified JWT plus an active session. `actorId` in the payload is ignored or rejected. |
| P-INV-5 | Permissions and capabilities are re-read at admission and at every step. The producer does not cache or persist a permission snapshot. |
| P-INV-6 | The global gate, the `ai_execution` capability and `tenant.ai.execution` are evaluated live. Any false denies before any effect. |
| P-INV-7 | Replay returns the existing identity. It never creates a second run for the same source/target identity. |
| P-INV-8 | The request is strictly validated with a closed schema; unknown fields are rejected, not stripped silently. |
| P-INV-9 | The producer never accepts a tool name, operation name, scope, policy, deadline, attempt token or budget override from the caller. |
| P-INV-10 | The producer writes no secret, prompt, model response or fencing token to the HTTP response or logs. |

---

## 4. Proposed HTTP frontier

### 4.1 Routes (proposal)

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/tenant/ai/executions` | Request one `human_initiated` execution |
| `GET` | `/api/v1/tenant/ai/executions/:id` | Status and lifecycle |
| `GET` | `/api/v1/tenant/ai/executions/:id/result` | Permitted result projection |
| `POST` | `/api/v1/tenant/ai/executions/:id/cancel` | Request cancellation |

The paths are illustrative. Whether the resource is mounted under `/tenant/ai/executions` or under
an existing `/tenant/ai` namespace is a product/API decision. The authorization chain is not
negotiable.

### 4.2 Authorization chain (ordered, fail-closed)

1. `authMiddleware` — valid access token, active session (`requireActiveSession`).
2. `resolveTenantContext` — `X-Tenant-ID` selects a tenant the user belongs to; no membership,
   no context.
3. `requireTenantPermission('tenant.ai.execution')` — catalogue-only permission, currently granted
   to nobody.
4. `TenantCapabilityService` — `ai_execution` enabled; today it is gated by
   `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`.
5. Server-side selection resolution:
   conversation → citizen → line → tenant agreement; agent/topic/prompt ownership; active
   membership and user.
6. `AiExecutionAuthorization.start` — re-runs tenant status, membership, permission, capability,
   gate, configuration digest, bot state and resource binding in one transaction.
7. Admission result: `admitted` (mint scope, return 202), `replay` (return existing identity), or
   denial (opaque 4xx).

### 4.3 Request body (conceptual, closed)

```jsonc
{
  "conversationId": "uuid",      // target conversation, tenant resolved server-side
  "messageId": "uuid",           // existing inbound message to process
  "agentId": "uuid",             // tenant-owned agent; optional only if line resolves one
  "idempotencyKey": "string",    // client-scoped, tenant-scoped uniqueness
  "correlationId": "string"      // optional; server generates if absent
}
```

Rules:

- `conversationId` and `messageId` are **references**, not authority. The producer verifies the
  message belongs to the conversation, is inbound, is tenant-owned and matches the conversation's
  tenant; migration 91 re-verifies it physically.
- `agentId` is validated against the tenant and the line configuration. It cannot select a
  platform-historical agent.
- `tenantId`, `actorId`, `permissions`, `capabilities`, `policy`, `budget`, `deadline` and
  `toolName` are **not accepted**. Presence of any of them is a `400` (strict schema), not silently
  ignored.
- No attachments, prompts or document bytes are accepted in this checkpoint. A document case is
  Phase 2.8E and must use the private media pipeline.

### 4.4 Response matrix

| Situation | HTTP | Body (safe projection) | Effect |
| --- | --- | --- | --- |
| Accepted, new execution | `202` | `{ executionId, status: "running", correlationId, replay: false }` | `AiRun` created; no result yet |
| Accepted, replay | `202` | `{ executionId, status, replay: true }` | No new run, no resubmission |
| Idempotency conflict | `409` | `{ code: "idempotency_conflict" }` | No effect |
| Foreign/unknown resource | `404` | `{ code: "not_found" }` | No existence leak |
| Missing permission | `403` | `{ code: "forbidden" }` | No effect |
| Capability disabled / gate off | `403` | `{ code: "feature_unavailable" }` | No effect |
| Invalid payload | `400` | `{ code: "invalid_request", fields: [...] }` | No effect |
| Rate/concurrency exhausted | `429` or `503` | `{ code: "busy", retryAfterSeconds }` | No effect; not an authorization denial |
| Cancel accepted | `202` | `{ status: "cancelling" }` | Stops new steps; does not reverse effects |
| Cancel denied (terminal/foreign) | `409` / `404` | `{ code: ... }` | No effect |

`404` and `403` must be indistinguishable for foreign resources to avoid enumeration. The
matrix in `WORKFLOW_SECURITY_AND_TEST_MATRIX.md` asserts both.

### 4.5 Result projection rules

- Never return `promptSnapshot`, `inputMessage`, full model output, tool arguments, tool outputs,
  `attemptToken`, `leaseUntil`, `configurationDigest`, provider credentials or internal error
  stacks.
- Return a bounded status envelope: `executionId`, `status`, `stopReason` (closed enum),
  `createdAt`, `finishedAt`, `correlationId`, and a redacted result summary only when the caller
  holds `tenant.ai.execution` and the run is terminal.
- A result of another tenant or another actor's private conversation is `404`.
- "Accepted" is not "completed": the producer returns `202` and the client polls or subscribes. No
  synchronous model call is made inside the HTTP request.

---

## 5. Semantics of a manual (`human_initiated`) execution

`human_initiated` currently means exactly one thing in code: an authenticated actor processes a
**persisted inbound message** on a **tenant-owned conversation**, with the tenant's own agent,
topic and prompt. The physical model enforces it.

### 5.1 What the current model can represent

| Case | Representable today | Why |
| --- | --- | --- |
| Process an existing inbound message | **Yes** | `source_message_id` unique; migration 91 binds message/conversation/line/agent/topic/prompt to one tenant |
| Manually run an agent over a conversation | **Only if** an inbound message exists and is coherent | The run must name a `source_message_id`; there is no "conversation-only" run |
| Administrative test execution | **No** | No test principal; using `human_initiated` would misrepresent a test as production processing |
| Execute a workflow | **No** | No workflow model; `AiRun` is a ReAct conversation runtime, not a workflow step |
| Process a document | **No** | Document pipeline is Phase 2.8E; attachment is not a message authority |
| Run a job without conversation | **No** | `conversation_id`, `citizen_id`, `communication_line_id` are `NOT NULL` on `ai_runs` |

### 5.2 Physical restrictions (verified, migration 91)

- `ai_runs.conversation_id`, `citizen_id`, `communication_line_id`,
  `agent_id`, `topic_id`, `prompt_id`, `provider`, `model` are non-null.
- For `historical_compat` and `human_initiated`, `source_message_id` is `NOT NULL` and `UNIQUE`,
  `configuration_digest` is a 64-hex `NOT NULL`, `policy_identity` is `NOT NULL`, `deadline`,
  `lease_until` and `attempt_token` are `NOT NULL`, and `lease_until <= deadline`.
- `check_ai_execution_binding` re-reads `messages`, `conversations`, `communication_lines`,
  `ai_agents`, `ai_agent_topics`, `ai_topics` and `ai_prompts` `FOR SHARE` and requires a single
  tenant for the private branch.
- Identity columns are immutable on `UPDATE`.

**Consequence:** a workflow execution cannot be stored as an `AiRun`, and a non-conversational
manual execution cannot be stored as an `AiRun` without an explicit, reviewed extension. Creating a
synthetic inbound message or a synthetic citizen to satisfy the FK is forbidden. It would corrupt
conversation history, replay identity and the physical binding guarantee.

### 5.3 Recommended semantic split

| Concept | Identity | Storage | Principal |
| --- | --- | --- | --- |
| Conversational AI run | `AiRun` | `ai_runs` | `historical_compat` / `human_initiated` |
| Workflow execution | `WorkflowExecution` | new aggregate | `human_initiated` for manual; autonomous blocked |
| Workflow AI step | `AiRun` referenced by a step | `ai_runs` with a link to the step attempt | resolved from the workflow execution's principal |
| Non-AI workflow step | `WorkflowStepExecution` | new aggregate | inherits the execution principal |
| Administrative test | not a production execution | test harness only | forbidden |

An `AiRun` may be created for an `ai_execution` step **only** when the step has a real conversation
and message context (or the extension below is approved). A non-AI step never fabricates an
`AiRun` or an `AiToolCall`.

### 5.4 If a non-conversational execution is required

Do not weaken migration 91. Design a separate, additive identity, for example a
`WorkflowExecution`/`WorkflowStepExecution` pair with its own binding trigger, and let an
`ai_execution` step create an `AiRun` only when a conversation/message context exists. If a
non-conversational AI run is later required, it needs a **new** discriminated branch with an
explicit `trigger_kind`, its own coherence `CHECK` and its own trigger, reviewed as a separate ADR.
It must not be implemented by making `source_message_id` nullable for existing principals.

---

## 6. Idempotency and replay

| Trigger | Idempotency identity | Replay behavior |
| --- | --- | --- |
| Manual message processing | `(tenant, source_message_id)` (physical `UNIQUE`) | Return existing run; never resubmit the model |
| Manual client retry | `(tenant, actor, idempotency_key)` → persisted request hash | Same key + same hash → replay; same key + different hash → `409` |
| Workflow manual start | `(tenant, workflow_version, actor, idempotency_key, input_hash)` | Replay returns the existing execution |
| Scheduled | `(tenant, schedule_id, scheduled_slot)` | A missed slot is not "caught up" by creating a duplicate |
| Inbound provider | `(tenant, line, provider_event_id)` | Recognized but blocked; no execution |
| Domain event | `(tenant, event_id, subscription_id)` | Recognized but blocked; no execution |
| Workflow-chained | `(tenant, parent_execution, parent_step, child_index)` | Bounded; recursive triggers blocked |

Rules:

- The producer computes a request hash over the normalized, server-accepted request. It does not
  hash raw headers or tokens.
- Uniqueness is tenant-scoped; the same key in two tenants is two different requests.
- An idempotency key is stored with the execution, not only in a cache.
- A replay must not reset deadlines, budgets, attempt tokens or configuration digests.
- A replay of a quarantined or failed execution returns its identity and terminal state; it does
  not create a fresh run to "retry".

---

## 7. Correlation and observability

- `correlationId` is generated server-side if absent, persisted on the execution and propagated to
  receipts, logs and any durable outbox event. A caller-supplied value is length- and
  charset-bounded and never used as an authority.
- Log labels: `executionId`, `tenantId`, `actorUserId`, `principalKind`, `correlationId`,
  `outcome`, `reasonCode`. No prompt, response, tool arguments or tokens.
- The producer emits a structured `execution.admitted`, `execution.replayed`, `execution.denied`
  event with a closed reason code. Denials are logged without resource existence details.

---

## 8. Admission service contract (design, not implemented)

```ts
// Conceptual. No file is created in 2.8D.0.
interface ExecutionRequest {
  readonly conversationId: string;
  readonly messageId: string;
  readonly agentId?: string;
  readonly idempotencyKey: string;
  readonly correlationId?: string;
}

interface AuthenticatedExecutionProducer {
  request(
    actorUserId: string,
    tenantId: string,        // from TenantContext, never from the body
    request: ExecutionRequest,
  ): Promise<
    | { kind: 'accepted'; executionId: string; replay: boolean }
    | { kind: 'denied'; reason: ExecutionDenialReason }
  >;
}
```

The producer must:

1. resolve `sourceMessageId`, `conversationId`, `citizenId`, `communicationLineId`, `agentId`,
   `topicId`, `promptId` from persisted rows within the selected tenant;
2. build the request hash and persist/reuse the idempotency record;
3. call `AiExecutionAuthorization.start` with the resolved selection and
   `principal: { kind: 'human_initiated', actorUserId }`;
4. map `admitted` → `202`, `replay` → `202` with `replay: true`, `undefined` → opaque denial.

It must **not** call `prisma.aiRun.create` (directly or through `AILogger`), construct an
`AiExecutionScope`, or trust a model/payload field for tenant, actor, permission or tool.

---

## 9. Prerequisites for Phase 2.8D.1

| ID | Prerequisite | Reason |
| --- | --- | --- |
| PRE-1 | Add and pass a 90 → 91 upgrade suite with legacy `ai_runs`/`ai_tool_calls` fixtures | Fresh ≠ upgrade; no such suite exists |
| PRE-2 | Remove or fence `AILogger.startRun` for admitted execution paths | Second `AiRun` writer; unclassified rows |
| PRE-3 | Decide the non-conversational execution contract | Current model cannot represent it without an extension |
| PRE-4 | Define the denial-reason taxonomy and HTTP mapping | Avoid leaking existence and internal reasons |
| PRE-5 | Define the result redaction projection | No prompts, outputs, tokens or secrets |
| PRE-6 | Keep gate, capability and permission off; no grant in the producer checkpoint | Commercial execution stays blocked |

---

## 10. Verdict

**Producer design:** APPROVED AS A DESIGN, WITH CONDITIONS. The architecture is coherent with
2.8C.1 and introduces no second authorization boundary. The HTTP producer is not implementable
against the current `AiRun` shape for non-conversational cases, and 2.8D.1 must first close PRE-1
and PRE-2.

**Commercial authorization:** BLOCKED. The producer is not implemented, the gate is off, the
permission is unassigned and no independent review covers this checkpoint.
