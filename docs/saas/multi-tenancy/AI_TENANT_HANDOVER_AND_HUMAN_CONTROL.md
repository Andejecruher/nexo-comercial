# Tenant Handover and Human Control (Phase 2.8E.2)

**Date:** 2026-12-14
**Branch:** `develop` (no commit, push, merge, reset, rebase or deployment)
**Status:** implemented boundary. All operational gates stay default-off; no
tenant, line, bot or workflow is enabled.

---

## 1. Source of truth

There is no new control table and no second ownership model. The effective
state is derived from the rows that already exist:

| Field | Owner | Meaning |
| --- | --- | --- |
| `Conversation.attendanceMode` (`bot` \| `human`) | Conversation | Who attends. `human` always silences automation. |
| `Conversation.botEnabled` | Conversation | Operational kill switch. |
| `Conversation.assignedUserId` | Conversation | Who is responsible. **Not** a domain authorization. |
| `Conversation.assignedDept` / `ConversationMeta.departmentSlug` | Conversation | Department routing. |
| `ConversationMeta.flowState` | Conversation FSM | `BOT_FLOW`, `REGISTERING`, `DEPARTMENT_ROUTING`, `HUMAN_FLOW`, `ESCALATED`, `CLOSED`. |
| `ConversationMeta.handoverAt` | Conversation FSM | Last handoff marker. Non-null blocks automated boundaries. |
| `Conversation.status` | Conversation | `open` / `closed` / … |
| `conversations.activeTicketId`, `Ticket.*` | Tenant | Case state, closed through `TicketService`. |

The pure derivation lives in `backend/src/config/conversational-control.ts`;
the live read lives in `backend/src/repositories/conversational-control.reader.ts`.

## 2. Control state machine

`evaluateConversationalControl(facts)` returns exactly one state:

| State | Facts | Automation |
| --- | --- | --- |
| `automated` | attendance `bot`, bot enabled, no `handoverAt`, flow `BOT_FLOW`/`REGISTERING`/`DEPARTMENT_ROUTING`, conversation not closed | **Allowed** |
| `human_control` | attendance `human` (agent or department) | Denied |
| `handover` | attendance `bot` but `handoverAt` is set | Denied |
| `bot_disabled` | kill switch off | Denied |
| `closed` | conversation status `closed` or flow `CLOSED` | Denied |
| `inconsistent` | unknown/missing attendance, flow or kill switch, or bot active in `HUMAN_FLOW`/`ESCALATED` | Denied |

Only `automated` authorizes an automated execution or effect
(`automatedControlAllowed`). Every denial is fail-closed: an unreadable or
contradictory state is never treated as permission.

**Assignment is not control.** An assigned agent does not by itself own the
conversation's automation switch; `attendanceMode` does. Conversely, a department
can own attendance without any assigned user.

### 2.1 Return of control

`returnControlTargetFlow` reuses the existing FSM:

- `HUMAN_FLOW` / `ESCALATED` → `BOT_FLOW` (an existing edge);
- `BOT_FLOW`, `REGISTERING`, `DEPARTMENT_ROUTING` → unchanged;
- `CLOSED` or unknown → refused.

`DEPARTMENT_ROUTING` is kept because the FSM has no edge back to `BOT_FLOW`;
the department assignment is cleared. No state is invented that the schema does
not have.

## 3. Tenant-aware HTTP contract

Existing routes are reused (`backend/src/routes/tenant-messaging.routes.ts`):

| Operation | Route | Permission | Capability |
| --- | --- | --- | --- |
| Consult control | `GET /tenant/messaging/conversations/:id` | `tenant.messaging.read` | `messaging_read` |
| Take human attention / assign | `POST …/:id/assign` | `tenant.conversations.manage` | `messaging_read` |
| Transfer to department | `POST …/:id/transfer` | `tenant.conversations.manage` | `messaging_read` |
| **Return control** | `POST …/:id/release` | `tenant.conversations.manage` | `messaging_read` |

`release` accepts only an optional bounded `reason` (≤ 200 chars). The tenant,
actor and permissions always come from the authenticated context, never from
the payload.

The legacy `/api/v1/handover/{take,release,escalate}` surface remains a
historical contract. It is not a template and is not used by tenant code.

## 4. Transition semantics

`ConversationRepository.returnControlToAutomation` runs one transaction:

1. lock the conversation row (`FOR UPDATE`, tenant filter) and its meta row;
2. read the control facts and refuse `closed` or `inconsistent`;
3. if already `automated`, return `changed: false` (idempotent, no event);
4. clear assignment, department, transfer markers; set attendance `bot` and
   bot enabled;
5. move the flow only through an existing FSM edge and clear the handover
   marker and meta locks;
6. park pending inbound events as `rejected` / `human_control_returned`;
7. write an `AuditLog` (`conversation.control_returned`) with previous and next
   state, a bounded reason and the number of parked events;
8. write one durable `conversation.handover` realtime outbox event in the same
   transaction when a notifier is configured.

It deliberately does **not**:

- resume a workflow, wait or step;
- revive a terminal, `uncertain` or expired execution;
- reuse a lease or attempt token;
- reset a deadline or a retry budget;
- create an `AiRun`;
- grant a permission or enable a gate.

Returning control enables the bot; it does not authorize a new execution.

## 5. Interruption boundaries

| Boundary | Check | Evidence |
| --- | --- | --- |
| AI admission / model step | `isBotAllowed` + `handoverAt IS NULL` + live control guard | `ai-execution-authorization.postgres.test.ts` |
| AiRun claim / resume | `AiExecutionAuthorization.resume` → live configuration | same |
| Tool invocation | `invoke` → live configuration; receipt fenced | same |
| Workflow AI step | Child admission under the same checks | `workflow-ai-domain-effects.postgres.test.ts` |
| `domain_tool` | Live control read inside the effect transaction before the receipt | `conversational-ticket-binding.postgres.test.ts` |
| Inbound wait consumption | Containment before the event is consumed | `workflow-waits.postgres.test.ts` |
| Manual wait resume | Same containment; 423 `WORKFLOW_HUMAN_CONTROL_ACTIVE` | same |
| Return of control | Explicit transition above | `tenant-messaging-http.postgres.test.ts` |

Deterministic workflow steps (`validate_input`, `transform_data`, `condition`,
`finish`) are not blocked: they have no external effect and can settle an
aggregate. A conversation under human control never blocks another
conversation or another tenant.

A provider request already sent is never claimed cancelled. The boundary stops
the next step, tool or effect and preserves evidence.

## 6. Waits during human control

| Situation | Behavior |
| --- | --- |
| Active wait | Stays `waiting`; no deadline extension. |
| Pending inbound event | Stays pending while contained; at return of control it is rejected as evidence. |
| Duplicate event | One wait consumes at most one event; a duplicate finds no active wait. |
| Manual resume | Refused with 423 while a human owns control. |
| Inbound resume | Contained; wait and event untouched. |
| Expiration | Continues on its own clock; the event is not consumed. |
| Revocation / cancellation | Existing authority and terminalization paths are unchanged. |
| Return of control | Nothing is resumed. A **new** event after the return may satisfy a still-waiting wait. |

The message rows are always preserved. Parking an event never deletes it.

## 7. Privacy and DTO

The release response is allowlisted:

```json
{ "data": { "conversationId": "…", "changed": true,
  "control": { "previous": "human_control", "current": "automated" } } }
```

No token, lease, prompt, private text, internal error or foreign resource is
returned. Missing and foreign conversations are an opaque 404.

## 8. Limits

- No approval aggregate exists; see `AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`.
- No SLA, escalation timer or department capacity is modeled.
- The legacy handover routes keep their historical behavior.
- `RB-INV` (invalidation latency under contention) remains open.
- No provider, WhatsApp, document or real customer data is involved.
