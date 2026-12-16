# AI Inbound Workflow Resume Design (Phase 2.8E.0)

**Status:** design, partially implemented in Phase 2.8E.1. The persisted inbound
message can now produce a durable `conversation.message_received` candidate
behind a default-off gate, and an existing wait can resume from it after
authority and human-control revalidation. `RB-WF-AUTONOMY` remains blocked; no
autonomous start exists.

**2.8.1 implementation delta:** the catalogue entry is `enabled` as a data row
(migration 98) while the producer gate stays off; correlation time is the
persisted receipt time, not the provider timestamp; human-control containment is
implemented at consumption; the principal remains `human_initiated`.

**Companions:** `WORKFLOW_EVENT_CORRELATION_AND_RESUME.md`,
`WORKFLOW_TRIGGER_BOUNDARY_AND_AUTONOMY.md`,
`AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`,
`AI_AUTHENTICATED_INBOUND_EVENT_PRODUCER.md`.

---

## 1. Current contract (effective)

- `workflow_event_catalog` is the closed list. `customer.information_provided`
  (`manual_resume`, resource `conversation`) is enabled;
  `conversation.message_received` (`inbound_provider`) is recognized and
  **blocked**.
- No code path records an inbound provider event. A blocked catalogue entry
  cannot be recorded.
- Manual resume is `POST /api/v1/tenant/workflows/executions/:executionId/waits/:waitId/resume`
  with a strict `{ payload, idempotencyKey }` body, requiring JWT, active
  session, `TenantContext`, active membership,
  `tenant.workflows.execution.resume`, the `workflows_execution` capability and
  the global gate.
- Consumption revalidates tenant, execution, original principal, permission,
  capability, gate, definition, the same live wait and the PostgreSQL clock.
  It never adopts the resuming actor as principal.
- One event is consumed by at most one wait. Event + wait + step checkpoint
  commit atomically.

The inbound design must extend this contract, **not** replace it.

---

## 2. Three decisions that must stay separate

| Class | Question | 2.8E.0 answer |
| --- | --- | --- |
| A. Receive a message | Is the message authenticated and persisted? | Already implemented (webhook → inbox → message/attachment). |
| B. Resume an existing execution | May this admitted run continue from this event? | Design candidate; blocked today. |
| C. Start a new execution | Should a new run exist because a message arrived? | **Stays blocked.** Not designed as an enabled path. |

A message is not a trigger. The existence of a wait never authorizes a new
execution. An inbound event can only be a candidate to satisfy an already
admitted wait, and only after authority is revalidated.

---

## 3. Preconditions to record an inbound event candidate

A future producer must prove all of the following **inside the transaction
that persists the message** (or in a durable hand-off that cannot lose it):

1. **Tenant owner:** the receiving `CommunicationLine.tenant_id` is non-null and
   equals the inbox event's tenant. A payload tenant id is never evidence.
2. **Line:** the line is active and belongs to that tenant; the message was
   received on it (`InboxEvent.communicationLineId`).
3. **External identity verified:** the provider signature was validated for
   that line; `wamid` is the unique external id.
4. **Conversation persisted:** the canonical conversation exists, belongs to
   the tenant and is bound to the receiving line.
5. **Message persisted:** the inbound `Message` exists for that conversation
   and tenant, with `externalMessageId = wamid`.
6. **Capability and tenant state:** tenant active and `messaging_inbound`
   enabled at production time; revalidated at consumption.
7. **Producer authority:** the producer is a closed server-side component, not
   a caller-supplied field. `producer` is read from the catalogue.

If any check fails, no candidate row is written. The message may still persist
(as today); it simply cannot satisfy a wait.

---

## 4. Candidate event contract (proposal, not implemented)

```
eventType:      conversation.message_received          (existing blocked entry)
resourceKind:   conversation
resourceId:     persisted Conversation.id
producer:       inbound_provider                      (catalogue-owned)
occurredAt:     provider timestamp, bounded and normalized to UTC
externalEventId:wamid                                  (unique per tenant+producer)
correlationId:  inbox correlation id (optional, UUID)
payload:        bounded object, validated by the wait's expected schema
```

Proposed bounded payload (must be confirmed by product before enabling):

```json
{
  "messageId": "uuid",
  "messageType": "text | document | image | audio | ...",
  "attachmentId": "uuid?",
  "text": "bounded string?",
  "occurredAt": "ISO-8601"
}
```

Rules:

- The payload carries **references and content**, never authority, tenant,
  principal, tool names or workflow ids.
- No phone, contact name or free text is a correlation identity.
- `payloadHash` is computed over canonical JSON and stored with the event.
- The wait's `expectedSchema` decides whether the payload is admissible; an
  unvalidated payload leaves the wait untouched.
- Raw document bytes are never placed in the event payload.

---

## 5. Correlation and temporal window

An event may satisfy a wait only if **all** hold:

1. same tenant;
2. same event type;
3. same resource kind and resource id (the conversation bound to the
   execution's source message);
4. `occurred_at >= wait.not_before_at` (first claim of the logical step);
5. `occurred_at <= wait.expires_at`;
6. wait `waiting` and not expired by the PostgreSQL clock;
7. payload validates against `expected_schema`;
8. at consumption: execution still `pending`/`running`, deadline not passed,
   original principal still authorized, capability and gate still valid,
   definition still valid, step still the same live wait;
9. the event is still `pending` and not consumed by another wait.

No phone matching, no "latest message wins", no implicit fanout. If several
waits are eligible, the existing oldest-wait rule applies and the event is
consumed once.

---

## 6. Idempotency and replay

| Case | Required behavior |
| --- | --- |
| Same `(tenant, producer, externalEventId)` + same payload | Return the existing event; no second row. |
| Same external id + different payload | Reject as incompatible; never overwrite. |
| Event recorded twice by two consumers | Unique constraint wins; one row. |
| Event consumed by a wait | Second consumption finds no pending event. |
| Event after wait expiry/cancel/revoke | Keep as evidence; wait stays terminal. |
| Message replay (same wamid) | Inbox and message dedupe already return the existing row; event must not duplicate. |
| Worker crash before commit | Event and wait untouched. |
| Worker crash after commit | Consistent checkpoint; recovery reads it; no second consumption. |

The event's uniqueness key is the existing
`(tenant_id, producer, external_event_id)` shape; `UNIQUE(consumed_by_wait_id)`
preserves single consumption.

---

## 7. Authority at resume

The event carries none. Consumption must re-read, in the consuming transaction:

- tenant is active;
- execution is `pending`/`running` and its deadline has not passed;
- original principal's user is active, membership active,
  `tenant.workflows.execution.start` permission, `workflows_execution`
  capability, definition and version still valid;
- global gate is on for admitted work;
- the step is the same `waiting` logical step;
- the wait is the same row, still `waiting`, not expired;
- the payload matches the schema.

If authority is lost: wait `revoked`, step `cancelled`, execution `revoked`.
The inbound producer never becomes the principal, and a `human_initiated`
execution never becomes `automation` by receiving an event.

Handover is part of authority: if the conversation is now `attendance_mode =
human`, `bot_enabled = false`, or a human state, the resume must be denied (or
parked for human confirmation), because the AI may no longer act on that
conversation. This check does not exist in the current wait resume path and is a
required addition before enabling inbound resume.

---

## 8. What must not be built

- An inbound event that starts a workflow, creates an execution or enables a
  bot.
- A fake user or a synthetic membership to attribute the message.
- Inheritance of the message sender's (customer's) identity as a principal.
- Inheritance of the workflow creator's permissions indefinitely: authority is
  re-read live, and a future autonomous policy must be a separate persisted,
  versioned, revocable artifact.
- Correlation by phone, contact name or "most recent conversation".
- Automatic resume for any later message: the payload must match the wait.
- A second event inbox or a second workflow engine.

---

## 9. Proposed integration points

| Component | Change class | Notes |
| --- | --- | --- |
| `InboundIngestionService.ingest` | Producer hook | **Implemented 2.8E.1**: event recorded in the same transaction, gated by `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` (default off). |
| `workflow_event_catalog` | Data row status change | **Done**: migration 98 flips `conversation.message_received` to `enabled`; `manual_resume` stays false; no grant. |
| `WorkflowEventInbox` | Reuse | Existing columns suffice; no schema change. |
| Wait consumption sweep | Extension | **Implemented 2.8E.1**: human-control containment before consuming inbound provider events; tenant, principal, capability and gate authority already revalidated. |
| `WorkflowExecution` | No change | Principal remains `human_initiated`. |
| `AiRun` | No change | A resumed AI step still reuses one child per source message; the event itself creates none. |
| New principal `inbound_provider` | Blocked | Requires ADR-006 amendment and an approved policy. |

No migration was needed for the resume design itself. Migration 98 changes only
the catalogue data row; `workflow_event_inbox`, `workflow_waits` and the
catalogue schema are reused unchanged.

---

## 10. Test plan (future implementation)

Two tenants A/B, two lines, two conversations, disposable PostgreSQL, fake
provider, no real WhatsApp:

1. Tenant A message resumes only A's wait; B's wait stays waiting.
2. Same payload on another conversation of A does not match.
3. Phone equal but conversation different does not match.
4. Event before `not_before_at` is historical and never consumed.
5. Event after `expires_at` stays pending as evidence.
6. Invalid payload schema leaves the wait waiting.
7. Handover to human after wait creation blocks resume.
8. Bot re-enabled does not automatically resume a workflow pending for another reason.
9. Replayed wamid creates no second event or consumption.
10. Two eligible waits: one event, oldest wait consumed, other waiting.
11. Revoked original principal → wait revoked, step cancelled, execution revoked.
12. Crash before commit and after commit (real child process).
13. An inbound event never creates a `WorkflowExecution`.
14. A forged `tenantId` or `resourceId` in the payload is ignored/rejected.

---

## 11. Decisions required before enabling

1. Product: which inbound content may satisfy which wait schema.
2. Security: whether an inbound message may resume without a human confirmation.
3. Handover: deny resume vs park for human when attendance is `human`.
4. Principal: keep `human_initiated` (resume only) vs introduce a new
   `inbound_provider` principal for future autonomous admission.
5. Payload schema versioning and retention of message text in event evidence.
6. Whether later messages are queued as candidates or discarded after the first.

Until these are approved, the catalogue entry stays `blocked`.

---

## 12. Verdict B

**B. Inbound event and resume architecture: APPROVED AS DESIGN WITH
CONDITIONS.**

The design preserves the existing wait contract and the separation between
receive, resume and start. Conditions: the catalogue entry remains blocked;
handover revalidation and payload-schema ownership must be implemented and
tested; no new principal is introduced by this design; autonomous start remains
blocked under `RB-WF-AUTONOMY`.
