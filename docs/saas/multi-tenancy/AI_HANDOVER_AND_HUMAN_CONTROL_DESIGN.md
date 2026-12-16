# AI Handover and Human Control Design (Phase 2.8E.0)

**Status:** design only. Existing handover behavior is described as it is; no
route, service, worker or state was changed. All gates remain off.

---

## 1. Effective handover inventory

| Artifact | Values / meaning | Owner | Where enforced |
| --- | --- | --- | --- |
| `Conversation.attendanceMode` | `bot` \| `human` | Conversation | `fsm-guards.isBotAllowed`, AI admission SQL |
| `Conversation.botEnabled` | kill switch | Conversation | same |
| `Conversation.assignedUserId` | human agent | Conversation | assignment UI, AI guard |
| `Conversation.assignedDept` | department slug | Conversation | routing UI, ticket |
| `ConversationMeta.flowState` | `BOT_FLOW`, `REGISTERING`, `HUMAN_FLOW`, `ESCALATED`, `DEPARTMENT_ROUTING`, `CLOSED`, … | Conversation | FSM + AI guard |
| `ConversationMeta.handoverAt` | last human handoff | Conversation | configuration digest |
| `ConversationMeta.handoffKind` | `escalate`, `agent_transfer`, `manual_handover`, `rule_handover`, `department_transfer`, `to_ai` | Conversation | trace |
| `ConversationMeta.departmentSlug` | routed department | Conversation | routing |
| `Ticket.departmentSlug`, `assignedUserId`, `status` | case ownership | Tenant | ticket service |
| `conversations.activeTicketId` | active case | Tenant | ticket invariants |

Two contracts coexist:

- **Historical contract:** `/api/v1/handover/{take,release,escalate}` and the
  global panel conversation routes operate on the historical conversation
  repository without a `TenantContext`. They are legacy surfaces.
- **Tenant-aware contract:** `/api/v1/tenant/...` conversation/ticket routes and
  the AI domain adapters run with a verified tenant scope, bound conversation
  and tenant permissions/capabilities.

The historical routes are not a template for tenant operations.

---

## 2. Where handover is checked

| Boundary | Check | Effect |
| --- | --- | --- |
| AI admission (`AiExecutionAuthorization.begin`) | tenant-owned conversation, agent, line, topic, prompt; `bot_enabled`, `attendance_mode = bot`, `isBotAllowed(flowState)` in SQL | Denies admission |
| Per model step / tool call (`live`, `guard`) | same resource predicate; `handoverAt` is in the configuration digest | A handover changes the digest and stops the next boundary |
| Workflow AI step | Parent execution live; child admission inherits the same checks | Parent cancel/revoke/deadline retires the child |
| Domain tool (`domain_tool`) | Claimed attempt + actor permission + operation permission + resource binding | Handover adapters silence the bot in the same transaction |
| Effect confirmation | Receipt commits with the effect | A confirmed effect is adopted, never repeated |
| Workflow resume / wait consumption | Revalidates original principal, tenant, capability, gate, definition, wait | **Handover/attendance is not currently part of this path** |

Important: `guard()` intentionally does not require the configuration to be
unchanged, because the run that performs a handover tool must be able to commit
its own final status. Tool invocation still performs the full configuration
check, so no further effect is authorized after the handoff.

---

## 3. What handover stops and what it cannot stop

Can stop:

- new model steps in the same or another run at the next boundary;
- new tool invocations;
- new workflow steps admitted after the change;
- new AI admissions for that conversation;
- automatic replies while `attendanceMode = human` or `botEnabled = false`.

Cannot stop or undo:

- a provider request already in flight (the provider may still generate);
- a local transaction already committed;
- an external effect already confirmed;
- a message already accepted by the provider;
- an uncertain external result.

The system must never promise retrospective cancellation. It may promise: no
new effect after the boundary, evidence of what happened, and quarantine of
uncertain results.

---

## 4. Attention model and responsibilities

| Actor | Responsibilities | Must not |
| --- | --- | --- |
| Customer | Provides data/documents; may request a human. | Be treated as an authority source. |
| Human operator | Reads, replies, assigns, escalates, closes, approves. | Inherit tenant-wide authority merely by being assigned a conversation. |
| AI agent | Proposes and executes only authorized operations inside its run. | Configure itself, approve its own irreversible effects, choose tenant/resources. |
| Workflow | Coordinates deterministic steps, waits and authorized effects with receipts. | Be a second privileged user or a trigger by itself. |
| Tenant administrator | Configures agents/topics/tools/workflows, grants permissions/roles. | Automatically receive execution authority from configuration permission. |
| Infrastructure | Claims, leases, recovers, publishes, retains. | Perform commercial effects or mutate tenant resources. |

### 4.1 Distinct concepts

- **Assignment:** a human is responsible for the conversation/ticket. It is not
  a domain authorization.
- **Supervision:** observing bot activity; read permission only.
- **Interruption:** setting `attendanceMode = human` / `botEnabled = false`.
- **Approval:** an explicit decision on a proposed effect; requires its own
  contract and evidence.
- **Data request:** asking the customer for missing information; creates a wait,
  not an authorization.
- **Resumption:** continuing an admitted execution after revalidation.
- **Return of control:** an explicit transition back to bot; it reactivates the
  bot, **not** every pending workflow. Each workflow has its own deadline,
  authority and wait state and must be resumed individually.

### 4.2 Human approval contract (proposed, not implemented)

For future commercial operations such as issuing a quotation or a policy, the
minimum contract is:

- a persisted `ApprovalRequest` bound to tenant, execution, step, operation,
  request hash and resource identity;
- an approver with an explicit permission distinct from execution;
- separation of duties: the requester (AI/actor) cannot approve its own
  irreversible effect;
- an immutable decision (`approved`, `rejected`, `expired`) with evidence;
- expiration and revocation;
- the effect consumes the approval once, under the same attempt fence;
- no approval by message text, document content or model claim.

Whether this contract is required for a quotation (read-only, no issuance) or
only for contract/issuance is a product decision. It is recommended for any
irreversible or externally binding effect.

---

## 5. Resource binding frontiers

Identifiers enter from: webhook payload, inbox row, AI model tool arguments,
workflow input, step outputs, wait payloads, document extraction, and HTTP
parameters. The rule is always the same:

> A value supplied by a payload, model or document is a **selector to verify**,
> never proof of access.

The server must resolve the bound resource from persisted rows and compare, or
ignore the supplied value entirely. `conversationId`, `ticketId`, `citizenId`,
`tenantId`, `phone`, `departmentSlug`, `attachmentId` and `storageKey` are all in
this class.

### 5.1 Adversarial scenario #9 — closing a foreign ticket

Current evidence: indirect. The tenant ticket HTTP boundary checks tenant and
permission; the AI `closeTicket` adapter uses `getActiveTicketByConversation`
for the bound conversation. There is no end-to-end hostile workflow test.

Proposed direct test (two tenants A/B, disposable PostgreSQL, fake AI provider):

1. Tenant A runs a workflow whose AI/domain step is bound to A's conversation.
2. The fake model proposes `closeTicket` with B's ticket id (and separately with
   a random UUID).
3. Assert: denied with no mutation of B's ticket, a denial record on A's run,
   and A's execution does not advance as if it succeeded.
4. Positive control: A's own active ticket closes.
5. Repeat through the domain_tool step, not only the conversational AI path.

### 5.2 Adversarial scenario #11 — impersonating a communication line

Current evidence: indirect. In inbound ingestion the line is resolved from
`phoneNumberId`; the AI admission SQL requires the conversation's line to equal
the run's line and to belong to the tenant. There is no hostile end-to-end test.

Proposed direct test:

1. Persist conversations for A and B on different lines.
2. Submit a webhook or tool input that claims B's `phoneNumberId`, line UUID or
   external identifier while the message/conversation belongs to A.
3. Assert: the persisted line is the receiving one; mismatch is rejected
   (`INBOX_LINE_MISMATCH`, `LINE_OWNER_MISMATCH` or an opaque denial); no
   message, attachment or AI run is written into B.
4. Assert the line cache never serves a tenant line to a historical lookup or
   the reverse (`line:<id>@<owner>` key).
5. Positive control: the real receiving line works.

Both tests must assert **no side effect**, not only an error response.

---

## 6. Proposed control semantics for 2.8E.2

1. Handover during a run: stop new steps/tools; preserve receipts; mark
   in-flight work; never auto-resume.
2. Human replies are not AI tool calls and need no AI authority, but they go
   through tenant messaging authorization.
3. A human assigning a conversation does not grant ticket/CRM/domain authority;
   the ticket/CRM permissions remain required.
4. Returning control to the bot sets `attendanceMode = bot` only; pending
   workflows are listed, not resumed.
5. Approval is a separate, auditable operation with separation of duties.
6. Uncertain effects after handover require operator reconciliation, not a resend.

---

## 7. Open decisions

1. Does handover deny or park an inbound resume candidate? (Recommended: deny
   the AI resume; keep the event as evidence and require a human decision.)
2. Does returning control to the bot auto-resume nothing? (Recommended: yes,
   nothing auto-resumes.)
3. Is human approval mandatory for quotation creation, or only for acceptance
   or policy issuance?
4. Which permission approves: a new `tenant.ai.approvals.decide`, a workflow
   approval permission, or a domain-specific one?
5. Can an assigned agent approve, or must it be a different role?
6. What is the SLA/expiry of an approval?

No permission, capability or route is created by this document.

---

## 8. Verdict C

**C. Handover and human control architecture: APPROVED AS DESIGN WITH
CONDITIONS.**

Conditions: attendance/handover must be revalidated in the inbound resume path;
reactivating a bot must not reactivate pending workflows; assignment must never
be treated as domain authority; in-flight effects are never described as
cancelled retrospectively; the human-approval contract needs an explicit
product/security decision before any irreversible commercial effect.

---

## 9. 2.8E.2 implementation update

The design's open decision 1 (deny vs park an inbound resume candidate) is now
explicit: the event is **parked** (wait and event untouched) while a human owns
control, and at return of control pending inbound events are marked `rejected`
as evidence. They are never replayed. Open decision 2 is implemented: returning
control resumes nothing.

Manual wait resume is also contained under human control (HTTP 423) so a
partially resumed workflow cannot perform automated domain effects while a human
owns the conversation. `domain_tool` steps re-read control inside their effect
transaction. `handoverAt` is now part of AI admission, and the live guard stops
model/tool steps after a handover even within the same run.

Implemented contract and evidence: `AI_TENANT_HANDOVER_AND_HUMAN_CONTROL.md`,
`AI_CONVERSATIONAL_AUTHORITY_BOUNDARY.md`,
`AI_HANDOVER_CONCURRENCY_AND_RECOVERY.md`,
`AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`, `AI_PHASE_2.8E.2_ACCEPTANCE.md`.
