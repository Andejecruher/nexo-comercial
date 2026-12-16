# Authenticated Inbound Event Producer (Phase 2.8E.1)

Status: implemented and gated off by default. No autonomous AI execution is
enabled. `TENANT_AWARE_INBOUND_BLOCKED` in the inbound AI orchestrator is
preserved.

## 1. What it is

One server-side boundary that turns an **already persisted and authenticated**
inbound message into at most one durable `conversation.message_received`
candidate in the existing `workflow_event_inbox` (migration 96). It is not a
trigger system, not a second inbox and not an AI entry point.

```
signed provider webhook
  → InboxEvent (wamid, tenant, line)      existing
  → Message (tenant, conversation)        existing
  → workflow_event_inbox (candidate)      this checkpoint, gated
```

The event can only satisfy an **already admitted** `WorkflowWait` after the
original principal's authority and human-control state are revalidated at
consumption. It never starts a workflow, creates an execution, creates an
`AiRun`, selects an agent or enables a bot.

## 2. Owner and identity

The producer is a closed server-side component (`InboundWorkflowEventProducer`).
Its identity is not a caller field:

| Fact | Source |
| --- | --- |
| tenant | `InboxEvent.tenant_id` = `CommunicationLine.communication_line_tenant_id` |
| line | `InboxEvent.communication_line_id` (the line that received the webhook) |
| conversation | `Message.conversation_id` joined to `Conversation` |
| message | persisted `Message` row |
| external identity | `InboxEvent.wamid` = `Message.external_message_id` |
| producer | catalogue (`inbound_provider`), never the payload |
| event type | closed constant `conversation.message_received` |
| occurrence | persisted `InboxEvent.created_at`, clamped to the PostgreSQL clock |

A webhook payload `tenantId`, `lineId`, `conversationId`, `messageId`,
`citizenId` or model output is only a selector at most, and every selector is
re-proved against persisted rows. The customer phone is never an ownership key.

## 3. Binding chain

Inside the same transaction as the message write, one query rebuilds:

`InboxEvent → CommunicationLine → Message → Conversation → Citizen`

and requires: same tenant at every hop, active line, conversation bound to that
line, inbound direction, external id equal to the wamid, inbox message id equal
to the persisted message, tenant-owned citizen. Any mismatch returns a bounded
`invalid` reason and writes no event. The message may still persist, as today.

## 4. Payload projection

Strict and bounded:

```json
{ "messageId": "<persisted Message UUID>", "text": "<body, optional>" }
```

- `text` is present only for a non-empty body of at most 4000 characters. A
  longer body is omitted, never truncated silently.
- No tenant, line, conversation, principal, scope, permission, capability,
  prompt, header, token, credential or document bytes.
- The wait's `expected_schema` decides admissibility. If it needs a field the
  message does not provide, the wait stays waiting; nothing is invented.
- Free customer text is never interpreted as a structured object.

## 5. Occurrence time

The correlation time is the persisted receipt time of the authenticated
message, clamped to the database clock. The provider `timestamp` remains inside
`InboxEvent.payload` as evidence but is deliberately not authority: it is
second-truncated and provider-controlled, so a message received just after a
wait was claimed could otherwise look historical. No wait deadline is extended
or restarted.

## 6. Atomicity

The event is written in the **same PostgreSQL transaction** as the message and
the inbox update. There is no in-memory post-commit delivery step and no claim of
atomicity with any external transport.

| Case | Observed behavior |
| --- | --- |
| Crash before commit (real child process, SIGKILL) | message, inbox update and event all roll back |
| Crash after commit | all three are durable; replay reads the committed event |
| Webhook replay | inbox dedupe returns the existing row; event unique key returns the existing event |
| InboxEvent reprocessing | producer is idempotent on `(tenant, producer, external_event_id)` |
| Two concurrent producers | unique index + `ON CONFLICT DO NOTHING`; loser reads the winner |
| Persisted message, pending event | event is durable independently of the wait; the matching sweep closes both commit orders |

## 7. Idempotency

Stable identity: `(tenant_id, producer, external_event_id)` where
`external_event_id` is the wamid. Same id + same payload hash → replay of the
same event id. Same id + different payload → `incompatible`, never overwritten.
The payload hash is SHA-256 over canonical JSON. Recovery never introduces a
different identity.

## 8. Operational controls

| Control | Default | Meaning |
| --- | --- | --- |
| `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` | false | produce an event candidate at all |
| `messaging_inbound` capability | per tenant | receive/persist messages |
| `workflows_execution` capability + `TENANT_WORKFLOW_EXECUTION_ENABLED` | false | admitted work may run/resume |
| `TENANT_PRIVATE_AI_EXECUTION_ENABLED` + `ai_execution` | false | AI steps, independently |
| `tenant.workflows.execution.resume` | catalogue only, no grants | manual resume HTTP |

Receiving a message is not authorization to produce an event; producing one is
not authorization to resume; resuming is not authorization for autonomous AI.
No new capability or permission was added in this checkpoint.

## 9. What is deliberately impossible

`conversation.message_received` cannot create a workflow execution or an
`AiRun`, select an agent, run a tool, change the principal, re-enable a bot,
revive an `uncertain` or terminal execution, or resume an expired wait. A
`human_initiated` execution never becomes `automation` by receiving an event.

## Effective semantics of the production gate (2.8E.2 clarification)

`WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` is evaluated only when a new
candidate is produced. Disabling it:

- stops new `conversation.message_received` rows;
- does **not** delete, cancel or reject rows already persisted;
- does not by itself prevent an already persisted event from satisfying an
  eligible wait under the existing authority and human-control checks;
- never starts a workflow or creates an `AiRun`.

Returning control to the bot parks pending inbound events as `rejected`
(`human_control_returned`), so they cannot be replayed later. The gate remains
false by default.
