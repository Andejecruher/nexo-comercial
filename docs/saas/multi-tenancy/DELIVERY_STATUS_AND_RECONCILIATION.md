# Delivery status and reconciliation (Phase 2.4G)

Status: **implemented and verified for the webhook receipt path and the outbound
send-attempt fence**. Automatic reconciliation of an uncertain send still
depends on an explicit, verifiable provider reference.

## Contextual receipt flow

1. Meta POST reaches the webhook; HMAC is verified for every line in the batch.
2. The parser records `phoneNumberId` **per status entry** from
   `change.value.metadata.phone_number_id`.
3. The receipt is persisted in `webhook_event_logs` (durable) before the 200.
4. `DeliveryStatusService` resolves the line from PostgreSQL by
   `whatsapp_phone_number_id`. Unknown or inactive lines have no effect.
5. The tenant is derived from the line row (never from the payload).
6. A scoped `MessageRepository` is built: tenant scope for owned lines, explicit
   historical scope only for a line with `tenant_id IS NULL`.
7. The message is located by wamid **inside** that tenant partition and the
   conversation must belong to the same line that received the receipt.
8. The transition is applied, the status row persisted, and a durable realtime
   event emitted only when a new status was created.

A webhook for line A cannot update a message of line B, even inside one tenant.

## State machine

| Conceptual state | Persisted representation | Notes |
| --- | --- | --- |
| pending / queued | `outbox_events.status = pending` | no external call yet |
| processing | `outbox_events.status = sending` + lease | one worker |
| accepted by provider | `outbox_events.wamid` checkpoint | provider id persisted |
| sent | `outbox_events.status = sent`, `messages.external_message_id` | final local state |
| delivered / read | `message_statuses.status` (`delivered`, `read`) | append-only timeline |
| failed | `message_statuses.status = failed` or outbox `dead_lettered` | provider rejection |
| uncertain | `outbox_events.status = dead_lettered` + `messages.meta.deliveryState = uncertain` | never auto-resent |
| cancelled | dead-lettered with a revocation reason | ownership/authorization lost |

Transition rules (`MessageRepository`):

- Rank order is `sent < delivered < read`; an equal or lower status is ignored.
- `read` is terminal-positive: a late `failed` receipt is ignored after `read`.
- Status inserts are serialized with a per-wamid advisory lock.
- Duplicate receipts do not create rows and do not emit realtime events.

## Send-attempt fence (lease recovery)

The scenario: worker A claims the event, calls the provider, the provider accepts,
and the process dies before persisting the response. After lease expiry worker B
recovers the event.

`outbox_events.send_attempted_at` / `send_attempt_token` (migration 69) record the
attempt **before** the provider call:

- The marker is written with a conditional update (`wamid IS NULL AND
  send_attempted_at IS NULL`), so exactly one execution can cross the boundary.
- A recovering worker that finds an attempt marker without a provider id
  quarantines the event as `uncertain` and does not call the provider.
- A definitive provider rejection (`MetaApiError`) or a pre-send application error
  clears the marker and keeps the normal bounded retry.
- A transport/unknown error keeps the marker: the provider may have accepted it.
- The wamid checkpoint is written before the final transaction, so a later DB
  failure retries only the checkpoint.

This gives at-most-once external send after a recovered lease. It does not give
exactly-once delivery, and a crash between the marker and the HTTP call loses the
send until an operator reconciles it.

## Reconciliation of uncertain results

Automatic reconciliation is only allowed with an unambiguous reference:

- a persisted provider wamid already bound to the outbox/message, or
- a later provider webhook carrying that same wamid.

The system must **not** correlate a webhook to an uncertain message by phone,
text, timestamp proximity or any heuristic. When no unambiguous reference exists,
the event stays quarantined (`dead_lettered`, `deliveryState = uncertain`) and
requires manual resolution. No uncertain message is resent automatically.

## Observed limits

- Delivery receipts for logs persisted before 2.4G lack `phoneNumberId`; they
  cannot be routed safely and will be exhausted into
  `DELIVERY_RECONCILIATION_EXHAUSTED` instead of using a default line.
- A provider that accepts a message but returns no id leaves the event uncertain.


## Phase 2.6F update

Campaign acceptance is recorded as `dispatch_state = accepted` and `status = sent`; it is not delivery. Uncertain campaign attempts remain quarantined and are never resent automatically.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

Private campaign delivery projection now runs inside the same transaction that persists `message_statuses`: wamid + tenant + line -> outbox intent -> recipient -> execution. Duplicates and late events are ignored; uncertain attempts stay quarantined.
