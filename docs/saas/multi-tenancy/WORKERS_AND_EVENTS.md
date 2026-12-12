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

## Phase 2.5F ticket producers and consumers

Adapted producers (durable outbox, same transaction as the mutation):

- `TicketService.createTicket` → `ticket.created`
- `TicketService.assignTicket` → `ticket.assigned`
- `TicketService.transferTicket` → `ticket.updated` (action transfer)
- `TicketService.updateStatus` → `ticket.updated` or `ticket.closed`
- `TicketService.closeTicketDurable` → `ticket.closed`

The realtime envelope derives its tenant from the conversation row. The
notification recipient is resolved from the persisted ticket assignee and
revalidated against active membership and ticket permission. A failed
transaction leaves neither the outbox row nor the notification.

Consumers:

- Notification projector: adapted (recipient + revalidation).
- Tenant notification feed: adapted.
- Realtime gateway ticket room: adapted (unit-verified).
- Bulk-action worker: **blocked** (no verified actor/ticket scope per item; 2.7).
- AI tools / handover: **blocked** (execution context incomplete; 2.8).
- Campaign consumers: unchanged; ticket creation remains tenant-aware through
  the scoped service.

Delivery is at-least-once. Exactly-once is not claimed. Duplicate Pub/Sub
delivery is absorbed by the unique `event_id`, not by the socket layer.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Notification projection and idempotency were re-verified; the bulk worker remains historical-only.

## Phase 2.6B update — campaign workers

The campaign path is a direct Meta call and does **not** use
`TenantOutboundMessagingService`; the global `TENANT_OUTBOUND_MESSAGING_ENABLED`
gate does not protect it by itself. 2.6B adds explicit containment:

- `CampaignWorkerService.processBatch` returns `noop` for a campaign with
  `tenant_id` set, before stale-send handling, recipient claim, status change,
  credential resolution or provider call.
- The poller and `BackgroundTaskReconciler` select historical campaigns only.
- `refreshStatus` only updates historical campaigns.
- `CampaignMessageService.sync` returns for a tenant-owned campaign and does not
  project it into the historical conversation/ticket/message scopes.
- `CampaignStatusService.ingest` matches only recipients of historical
  campaigns; a wamid/phone coincidence cannot update a private campaign.

The work stays durable and recoverable; it is never marked sent and an
uncertain external outcome is never resent. Tenant-aware execution and the
Outbox representation belong to 2.6F.

## Phase 2.6C update

Private campaign creation persists without any execution effect: it does not
enqueue a worker task, resolve send credentials, call Meta, create a historical
Message/Conversation/Ticket, emit a `platform:admin` event or mark recipients as
sent. Dispatch is only invoked by the explicit historical scope. The worker,
poller, reconciler, `refreshStatus`, status webhook and
`CampaignMessageService.sync` keep the 2.6B containment. Tenant-aware execution
and Outbox representation remain 2.6F.


## Phase 2.6D update — template, WABA and media isolation

Status: technically implemented and verified. No tenant enabled, no campaign
permission seeded, no real send, no Meta production account, no bucket/ACL
change; `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. 2.6E and 2.6F were not
started.

- `TemplateRepositoryScope` is mandatory, branded and runtime-validated; read
  and write are separated and the historical partition is explicit.
- WABA ownership is concurrency-safe through `waba_ownerships` and an upsert
  (migration 80). Same-tenant lines may share a WABA; another tenant, or a
  historical line, cannot.
- `TemplateManagementService` is scoped; a foreign line/template/WABA is never
  a fallback.
- Tenant template media uses private storage with a tenant namespace and signed
  access. `MessageService.sendTemplate` / `uploadTemplateMedia` resolve
  attachments by explicit tenant owner, not uploader or UUID.
- Private campaigns persist without dispatch; campaign media upload for tenants
  remains blocked until 2.6F.

Details and evidence:
[CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md).


## Phase 2.6E update

Status: implemented and verified technically. No tenant was enabled, no campaign
was executed, no WhatsApp message was sent, no Meta production account was
queried, no bucket or ACL changed and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
Phase 2.6F and 2.6G were not started.

- `campaigns` and `templates` join the closed capability catalog and are disabled
  by default (migration 81 creates no capability row).
- `tenant.campaigns.read|manage|execute` and `tenant.templates.read|manage` are
  catalogue permissions, never automatic grants. `execute` enables no send path.
- The tenant campaign and template HTTP boundaries enforce JWT → TenantContext →
  capability → RBAC → scoped service → scoped repository.
- Private campaign creation persists without dispatch; private media uses the
  private bucket with signed access; the private template stream is blocked.
- Migration 81 also hardens WABA ownership for lines that predate the ownership
  row. The real upgrade path is covered by PostgreSQL tests.
- The campaign worker, poller, reconciler, status sync and Message projection remain contained for private campaigns. 2.6E creates no execution intent.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).
