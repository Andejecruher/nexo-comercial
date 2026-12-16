# Workflow Event Correlation and Authorized Resume (Phase 2.8D.4D, extended by 2.8E.1)

Status: implemented. One wait is resumed by one validated, tenant-owned event.
No event starts a workflow. Phase 2.8E.1 adds the authenticated inbound message
producer as a candidate source; autonomous triggers remain blocked.

## 1. Event catalogue

`workflow_event_catalog` (migration 96, data extended by 98) is the physical
closed list; `workflow-event.catalog.ts` is the code projection, and a test
asserts parity.

| Event | Resource | Producer | Status | Manual resume |
| --- | --- | --- | --- | --- |
| `customer.information_provided` | conversation | `manual_resume` | enabled | yes |
| `conversation.message_received` | conversation | `inbound_provider` | enabled (2.8E.1) | no |

`enabled` means admissible as a wait/event row, not a trigger and not a tenant
enablement. Migration 98 changes only that data row: no column, capability,
permission, grant or tenant is enabled. Existing ticket realtime events are
**transport** events for the frontend; they are not automatically business
triggers and are not in the enabled catalogue.

## 2. Durable event record

`workflow_event_inbox` stores: event id, tenant, type, resource kind/id,
producer, occurrence time, record time, optional external event id and
correlation id, bounded payload and its hash, status (`pending`, `consumed`,
`rejected`) and consumption evidence.

- It is not a second Outbox: the Outbox publishes to clients; this inbox is
  consumed by workflow waits and has no fanout.
- The producer comes from the catalogue, never from the caller.
- `(tenant_id, producer, external_event_id)` makes ingestion idempotent when the
  producer supplies an external id.
- `UNIQUE(consumed_by_wait_id)` means one event is consumed by at most one wait.
- A trigger verifies that the event's conversation resource belongs to the event
  tenant. A payload `tenantId` is never ownership evidence.

## 3. Correlation

An event satisfies a wait only when **all** hold:

1. same tenant;
2. same event type;
3. same resource kind and resource id (the conversation bound to the
   execution's source message);
4. event `occurred_at >= wait.not_before_at` (first claim of the logical step);
5. event `occurred_at <= wait.expires_at`;
6. the wait is `waiting` and not expired by the PostgreSQL clock;
7. the payload validates against the wait's expected schema;
8. the execution, tenant, membership, permission, capability and gate are still
   valid at consumption.

No phone, name, text or workflow name is a correlation identity. An event of
another conversation of the same tenant does not match. The event occurrence
time is the persisted authenticated receipt time (clamped to the PostgreSQL
clock), not the provider-supplied timestamp: provider time is second-truncated
and controlled by the sender, and a message received just after a wait was
claimed must not look historical.

## 3.1 Human-control containment (2.8E.1)

Before consuming an event whose producer is `inbound_provider`, the live
conversation is inspected: `attendance_mode`, `bot_enabled`, `status`,
`conversation_meta.flow_state` and `handover_at`. If a human owns it, the bot is
disabled, a handover timestamp exists, the conversation is closed or the flow is
a human state, the wait and the event stay untouched (`contained`) and expire by
their own clock. Resuming never changes the bot state and never reactivates a
bot. The full handover contract is 2.8E.2.

## 4. Event before the wait

The event row is durable independently of the wait. If it commits first, the
matching sweep finds it after the wait commits. The temporal window is
`not_before_at`, not "the wait row existed first": an event that occurred before
the step was ever claimed is historical and is never consumed, while the
claim/commit race loses nothing. Both commit orders are tested.

No implicit fanout: when several waits are eligible, the oldest wait wins and
the event is consumed once. The others stay waiting.

## 5. Resume authority

The event carries no authority. Consumption re-reads:

- the tenant is active;
- the execution is `pending`/`running` and the deadline has not passed;
- the original principal's user is active, membership active, and the
  `tenant.workflows.execution.start` permission, `workflows_execution`
  capability and definition are still valid;
- the global gate is on (unless an already admitted work path is being
  cancelled/read);
- the step is still the same `waiting` logical step;
- the wait is the same row, still waiting and not expired.

If the original principal lost authority, the wait is `revoked`, the step is
`cancelled` and the execution is `revoked`. A manual actor never inherits the
original principal: `resumed_by_user_id` is evidence only. A `human_initiated`
execution never becomes `automation` by receiving an event.

## 6. Atomic consumption and checkpoint

One transaction commits:

1. event `pending -> consumed` with `consumed_by_wait_id`;
2. wait `waiting -> consumed` with event id, payload and hash;
3. step `waiting -> succeeded` with the validated payload as output;
4. DAG reconciliation (successors ready, execution outcome);
5. deferred triggers verify that a consumed wait has a succeeded step and that
   the step's success is backed by the consumed wait.

A crash before commit leaves the event and wait untouched (verified by killing a
real child process while it is blocked inside the transaction). A crash after
commit leaves a consistent checkpoint that recovery reads; a duplicate event
finds no active wait and creates no second checkpoint or successor.

## 7. Duplicate and late events

| Case | Behavior |
| --- | --- |
| Same external id + same payload | Replayed: same event id, no second row. |
| Same external id + different payload | Rejected (`incompatible`). |
| Event after the wait was consumed | No active wait; no change. |
| Event after expiry | Kept pending as evidence; the wait stays expired. |
| Event after cancellation/revocation | Kept pending; the wait stays terminal. |
| Event of another resource or tenant | Not matched; a foreign resource is refused at insertion. |
| Event without an authorized producer | `blocked` catalogue entries cannot be recorded. |

## 8. Manual resume HTTP

`POST /api/v1/tenant/workflows/executions/:executionId/waits/:waitId/resume`

Body (strict): `{ payload: object, idempotencyKey: string }`.

It requires JWT, active session, TenantContext, active membership,
`tenant.workflows.execution.resume`, the `workflows_execution` capability and the
global gate. The wait must belong to the execution and the tenant (otherwise an
opaque 404), the event type must allow manual resume, and the payload must match
the expected schema. A compatible replay returns 200, an incompatible one 409.

## 9. DTO

The wait DTO exposes only `id`, `stepId`, `status`, `eventType`, `expiresAt`,
`consumedAt` and `createdAt`. Correlation keys, expected schemas, payloads,
resource ids, resumed-by actor and internal errors never leave the server.

## 10. Inbound producer (2.8E.1)

`InboundWorkflowEventProducer` records at most one
`conversation.message_received` event inside the transaction that persists the
inbound message. Its gate `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` defaults
to false. Identity is `(tenant, producer, wamid)`; the payload is
`{ messageId, text? }`; the resource is the persisted conversation. It never
supplies a principal, a wait id or a workflow id. See
`AI_AUTHENTICATED_INBOUND_EVENT_PRODUCER.md`.
