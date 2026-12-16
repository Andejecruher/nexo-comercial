# Conversational Resource Binding (Phase 2.8E.1)

Status: implemented for the persisted inbound message chain. Attachment
binding for AI steps remains a 2.8E.3 dependency.

## 1. Ownership chain

```
CommunicationLine (tenant owner)
  → InboxEvent (tenant, line, wamid)
  → Message (tenant, conversation, external id, direction)
  → Conversation (tenant, line, citizen)
  → Citizen (tenant)
```

Every hop is re-read inside the transaction. A storage prefix, a phone number,
a contact name, a tool definition or a UUID inside a payload is never
authorization.

## 2. Checks

| Check | Evidence |
| --- | --- |
| same tenant | `InboxEvent.tenant_id` = line tenant = message tenant = conversation tenant = citizen tenant |
| same conversation | the event resource is `Message.conversation_id`, never a payload value |
| expected line | `Conversation.communication_line_id` = `InboxEvent.communication_line_id` |
| inbound direction | `Message.direction = 'inbound'` |
| resource state | line active; conversation not closed at consumption |
| provider identity | `Message.external_message_id` = `InboxEvent.wamid` |
| physical integrity | `InboxEvent.message_id` = persisted message id |
| message persisted | the message row exists before the event is built |

## 3. What a payload may select

Nothing authoritative. A supplied tenant, line, conversation, citizen or message
id is at most a lookup selector and is verified. `tenantId` in webhook metadata
is ignored. The customer phone is used to find/create the citizen inside the
verified line scope, never to decide ownership.

## 4. Adversarial evidence (direct, end-to-end)

`backend/src/__tests__/postgres/inbound-workflow-resume.postgres.test.ts` uses
two tenants, two lines of the same tenant, independent conversations, signed
webhooks, persisted identities and a real `WorkflowWait`:

| Attempt | Result |
| --- | --- |
| wrong HMAC | 401, no inbox/message/event, wait untouched |
| valid signature of another line | 401, no write |
| manipulated `phone_number_id` metadata | message binds to the line that actually received it; the other wait stays waiting |
| metadata line A2 signed by A1 | 401 |
| message id owned by another tenant | 500 at the boundary, no event for this tenant, wait untouched |
| forged payload `tenantId` | ignored; event tenant is the line tenant |
| event reconstructed from an incompatible line | `invalid`, no new event |
| conversation of another tenant/line | no correlation, wait stays waiting |

The HMAC-per-line unit suite (`meta-signature-rotation.test.ts`) separately
covers secret rotation, disabled lines and batched payloads. The E2E suite proves
the absence of resume and unauthorized effects, not merely a rejected function.

## 5. Attachment binding

The inbound message event carries no attachment id in this checkpoint. An
attachment is bound to its message and tenant by the existing media pipeline;
document extraction and AI-step attachment evidence belong to 2.8E.3/2.8E.4.
No new ownership model is introduced here.

## 6. Handover state

At consumption, the live conversation is inspected: `attendance_mode`,
`bot_enabled`, `status`, `conversation_meta.flow_state` and `handover_at`. A human
owner, disabled bot, handover timestamp, closed conversation or human flow state
contains the event: the wait and the event stay untouched. The full handover
contract (assignment, approval, return of control) is 2.8E.2.

## 7. Ticket binding (2.8E.2)

The ticket chain is re-read inside the effect transaction:

```
WorkflowExecution → source message → Conversation → active Ticket
                          ↘ Citizen / CommunicationLine (tenant-owned)
```

A `ticketId` supplied by a model, step output or payload is a selector. The
`closeTicket` adapter accepts it only when the ticket belongs to the same
tenant **and** to the conversation bound to the execution. Otherwise the
operation is denied before a receipt is written. No other ticket of the same
tenant is selected.

Adversarial #9 is now DIRECT (`conversational-ticket-binding.postgres.test.ts`):
a B-tenant ticket, an A2 ticket outside the binding, a ticket substituted
through a step output, a handover after admission and an incompatible repeat
under an existing receipt all leave the target ticket unmutated, with no
confirmed receipt, no unauthorized domain event and no successful checkpoint.
The bound ticket closes exactly once.
