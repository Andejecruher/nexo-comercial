# Workers and durable events

Status: Phase 2.4F adapts the outbound WhatsApp path; Phase 2.4G adapts the
delivery-status receipt path, the media worker and durable realtime ownership.
Other workers remain global/historical and are not authorized for tenant-owned
operational data.

## Event families

| Table | Purpose | Owner |
| --- | --- | --- |
| `outbox_events` | outbound delivery intents to WhatsApp | optional `tenant_id`; `NULL` = historical partition; `send_attempted_at` fences the external call |
| `inbox_events` | inbound webhook work | `tenant_id` derived from the receiving line (2.4E) |
| `realtime_outbox_events` | durable realtime fan-out | `tenant_id`/`conversation_id`/`communication_line_id` derived from the conversation (2.4G) |

A tenant-owned outbox event is not a "historical event with extra metadata":
it is a different execution partition. A worker must never downgrade it by
dropping its owner reference (the database rejects that update).

## Dispatch

- Tenant HTTP send commits `message` + `outbox_events` in one transaction, then
  dispatches the event id through Cloud Tasks (when configured).
- Dispatch failure does not lose the intent: the row stays `pending` and the
  worker poller/reconciler can pick it up.
- The task payload contains only the event id. No phone content, no token, no
  line credentials.
- The polling dispatcher selects ids only. Operational content is never loaded
  into a shared context: each id is processed with its own reconstructed
  context.

## Processing and concurrency

`OutboxProcessorService.processEventById`:

1. loads the persisted event;
2. skips terminal states and honors an active lease;
3. routes tenant events to `processTenantEvent` and historical events to the
   legacy path;
4. claims atomically:

```sql
UPDATE outbox_events
SET status = 'sending', locked_at = now(), locked_by = 'worker-<pid>'
WHERE id = $1 AND retry_count = $2
  AND (status IN ('pending','failed')
       OR (status = 'sending' AND (locked_at IS NULL OR locked_at < now() - lease)));
```

Only one worker wins `count = 1`. A second worker either sees a fresh lease and
stops or fails the claim and returns `noop`. There is no mutable global
`activeTenantId`; each event's tenant lives in local variables of its own call.

Expired leases are recoverable: a crashed worker's event becomes eligible after
the 5-minute lease.

### Send-attempt fence (2.4G)

Before the provider call the worker writes `send_attempted_at` and
`send_attempt_token` with a conditional update (`wamid IS NULL AND
send_attempted_at IS NULL`). A recovered lease that finds an attempt without a
provider id is quarantined as `uncertain` instead of being resent. A definitive
provider rejection clears the fence; an ambiguous transport error keeps it.
See `DELIVERY_STATUS_AND_RECONCILIATION.md`.

### Delivery status worker

`DeliveryStatusService` resolves the receiving line from the persisted webhook
`phone_number_id`, derives the tenant from the line row, and applies the status
only through a repository scoped to that tenant. The message's conversation must
belong to the same line. Unknown/inactive lines have no effect and no default.

## Retries

- Retryable errors: event `failed`, `retry_count + 1`, bounded backoff,
  `next_retry_at`; ownership is never changed.
- Definitive errors: `dead_lettered` with an explicit error code.
- Ambiguous transport errors: `dead_lettered` + `deliveryState = uncertain`;
  never resent automatically.
- Provider success without `messages[0].id`: `dead_lettered`.
- The retry limit is `QUEUE_CONFIG.MAX_RETRIES`.

## Isolation rules for workers

- No Express request is required or reconstructed.
- No privileged `TenantContext` is rebuilt from a job payload.
- `historicalPlatformCrmScope`/`historicalPlatformMessagingScope` are never a
  fallback for a tenant event.
- Credentials come from the event's line only, with `allowDefault: false`.
- Logs may include tenant id, event id and error type; never tokens, secrets,
  message content or phone numbers beyond existing masked conventions.

## What is still blocked

Inbox AI orchestration for tenant-owned lines, campaigns, bulk actions,
templates without verified attachment ownership, exports, frontend workspace
switching and per-tenant module enablement remain non-isolated or unimplemented
for tenant data. The media worker and durable realtime path are technically
adapted (2.4G) but commercial operation stays disabled. They must stay disabled
until their own checkpoints and the rollout gates are complete.
