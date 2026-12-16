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


## Phase 2.6F update

The campaign worker path is now integrated for private campaigns through the tenant outbox + `CampaignExecutionGuard`; the historical `CampaignWorkerService` remains contained for tenant campaigns.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

The outbox worker remains the only private send engine. `CampaignExecutionGuard` revalidates authorization immediately before send; delivery webhooks now project results onto the owning recipient. No second dispatcher or broker was added.

## Phase 2.7B update

- `InboxEvent` consumers (Cloud Tasks, polling, batching, lease recovery) share `resolveInboundExecution`. Parked rows return to `pending` with `INBOUND_PARK_<REASON>` and no retry consumed.
- `ConversationBulkJob` is classified as a user/historical job with an explicit owner. The historical worker claims only `tenant_id IS NULL`; tenant jobs stay pending.
- `ExportJob` is a platform-admin job with an explicit authorization class. The worker refuses unclassified rows. See `BULK_AND_EXPORT_OWNERSHIP.md`.
- Claims keep `FOR UPDATE SKIP LOCKED`, unique claim tokens, DB-clock leases and existing fencing. A durable context is not a lease.
- Pub/Sub fan-out (2/2) and realtime ingress (13/13) were re-run in 2.7B.

## Phase 2.7C update

The outbox tenant path acquires the shared line budget after ownership checks
and before the provider call. On exhaustion it releases the lease and the
send-attempt fence, schedules `nextRetryAt`, does not increment `retryCount`
and never marks the recipient uncertain. Campaign intents acquire inside the
campaign guard. The worker exposes `POST /tasks/cron/cleanup-rate-limits` for
bounded counter/bucket maintenance.

## Phase 2.7D: concurrency, fairness and admission

Worker wiring (`backend/src/worker.ts`, `backend/src/routes/index.ts`):
- One `DistributedSemaphore` per process built from the validated environment
  policy; shared through PostgreSQL, never through process memory.
- `OutboxProcessorService` uses it after the token bucket and before the final
  revalidation/provider call.
- Tenant selection uses `selectFairTenantWork` + `TenantWorkScheduler`.
- Private producers receive `OutboxAdmissionService`; campaign execution keeps
  its resumable `preparing` state on saturation.
- Inbox parking writes `parked_until`/`park_count`; polling excludes events in
  backoff.

Ordering and ownership guarantees are detailed in
`DISTRIBUTED_CONCURRENCY_CONTROL.md` and `FAIRNESS_AND_WORK_SELECTION.md`.
Historical workers (bulk, legacy campaign, export) are not covered.

## Phase 2.7E update

- API and worker processes run an authorization-invalidation consumer over a
  durable PostgreSQL log; Pub/Sub push is an accelerator, not the fan-out
  guarantee.
- Workers mark invalidated lines dirty and bypass the line cache; sensitive
  sends already pass `bypassCache`.
- Parked Inbox events are reactivated only after the persisted execution
  boundary re-authorizes them, in a bounded batch with jitter. Payload, owner,
  line and park accounting are preserved; no new contact/message/ticket is
  created by an invalidation.
- Session revocation does not cancel every durable job of the actor. Each
  domain keeps its own pre-effect authorization, fence and uncertain-result
  rules; uncertain results are never resent.
- `cleanup-rate-limits` still requires a periodic invocation; that remains a
  2.7G item (P-006).

Evidence: `DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`.

## Phase 2.7G: maintenance and retention

The worker exposes `POST /tasks/cron/retention-maintenance` in addition to the
existing cron endpoints. It runs `OperationalRetentionService`:

- `outbox_events`: only `sent`, past the cutoff, not campaign-linked and without
  uncertain-attempt evidence;
- `realtime_outbox_events`: only `published`, unlocked, past the cutoff;
- `authorization_invalidation_events`: only `published`, unlocked, past the
  cutoff (the relay still owns pending/failed/dead-lettered rows).

Dry-run is the default (`RETENTION_DRY_RUN=true`). Each policy is batched and
re-applies its predicate to the delete. Two replicas can run it concurrently
without a harmful duplicate deletion. See `DATA_RETENTION_AND_MAINTENANCE.md`.

`cleanup-rate-limits` and `retention-maintenance` still require a periodic
invocation in deployment; no Scheduler job for them exists in the repository
(P-006). Handler invocation is verified locally in `worker-app.test.ts`.

## Phase 2.7H (final)

- The tenant bulk claim now shares the durable `tenant_work_scheduler` cursor:
  asymmetric demand no longer lets the largest backlog monopolize claims
  (150/0/0 → 50/50/50 in the bounded experiment).
- Multiprocess suites are stable across 40/40 repetitions; two integral
  PostgreSQL runs are green.
- The send-attempt fence, uncertain quarantine and retention protections are
  unchanged. Historical workers remain outside the private coordination and are
  documented as such.
- Full record: `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.

## Phase 2.8C inbox and AI workers

Worker batch requests carry `batchKey` and `generation`; keys are derived from a persisted `(tenant, line, conversation)` binding. Legacy phone-only tasks are acknowledged without processing. Polling and reconciliation admit eligible unclassified inbox rows using event IDs. Migration 90 is additive, but old workers still understand phone grouping; do not mix old and new batch consumers during any future rollout. See [invocation lifecycle](AI_TOOL_INVOCATION_LIFECYCLE.md) for retry and fencing semantics.

Phase 2.8C.1 adds no worker activation. `AiRunRecovery.recoverAbandoned` is the only new sweep: it
claims expired `running` runs with `FOR UPDATE SKIP LOCKED`, revalidates the lease, preserves
completed receipts, fails abandoned receipts and quarantines ambiguous evidence. It makes no model,
provider, HTTP or message call and never resets budgets or deadlines. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Workflow step worker (2.8D.2)

`WorkflowExecutionRunner` polls PostgreSQL for ready steps. It expires overdue deadlines and
abandoned leases, claims one step with `FOR UPDATE SKIP LOCKED`, revalidates live authority,
executes a deterministic step outside the claim transaction, and confirms a fenced checkpoint.
It emits structured events (`workflow.step.completed`, `workflow.step.failed`,
`workflow.step.fenced`, `workflow.execution.revoked`) with execution, step, attempt, tenant and
correlation ids only - never full private inputs or secrets. It makes no model, provider, HTTP or
message call. `WORKFLOW_EXECUTION_WORKER_ENABLED` defaults to false.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 worker responsibilities

The workflow worker loop now also runs `expireWaits`, `recoverWaits` and
`matchPendingEvents` before claiming. A suspended wait holds no lease, so the worker is
free for other work. Event matching is bounded per iteration. No new worker process or
queue was introduced; expiration remains poll-driven.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective checkpoint

- SEC-WF-01 closed: `tenant_work_scheduler` is keyed by `(tenant_id, work_class)`
  (migration 97); the historical skew regression now asserts the correction.
- SEC-WF-02 wired behind default-off gates through `WorkflowConsumerRuntime`;
  no worker process was deployed or enabled.
- Adversarial matrix: 29 DIRECT / 3 PARTIAL (#9, #11, #18).
- No gate, grant, capability or tenant was enabled.
- Evidence: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 inbound event producer

- No new worker or consumer: the producer runs inside the existing inbound
  ingestion transaction; matching/expiry/recovery stay in the existing
  `WorkflowExecutionRunner` cycle.
- `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` is a new default-off gate,
  independent from inbound reception, workflow execution and AI execution.
- The event is written to `workflow_event_inbox` with the message, in one
  PostgreSQL transaction; there is no in-memory post-commit delivery.
- Human-control containment runs before consuming inbound provider events.
- Migration 98 changes one catalogue data row only.
- Evidence: `AI_PHASE_2.8E.1_ACCEPTANCE.md`,
  `AI_AUTHENTICATED_INBOUND_EVENT_PRODUCER.md`.

## Conversational control events (2.8E.2)

- `conversation.control_returned` audit row: actor, previous/next control state,
  previous/next flow state, parked event count, bounded reason.
- One durable `conversation.handover` realtime outbox event per effective
  return, written in the same transaction (none on an idempotent replay).
- Pending `conversation.message_received` events are set to `rejected` with
  `rejection_reason = human_control_returned`; they are evidence, not triggers.
- A handover event is not a workflow trigger. Nothing is resumed by these
  events.
- Migration: none. Gates: none enabled.

## Phase 2.8E.3 document consumer (2026-12-14)

`DocumentProcessingWorker` is a private PostgreSQL consumer of
`document_processing_jobs`. It is constructed only when
`DOCUMENT_PROCESSING_WORKER_ENABLED` and `TENANT_DOCUMENT_PROCESSING_ENABLED` are
true, and is polled by the existing `WorkflowConsumerRuntime` (one interval, no
overlap, graceful stop). It claims with `FOR UPDATE SKIP LOCKED`, a per-tenant
advisory transaction lock, a lease and an attempt token; it records fairness in
the `document` work class of `tenant_work_scheduler`. It produces no workflow
event and starts no workflow, AI run or message. With no authorized parser/OCR
engine it settles jobs as blocked instead of pretending to extract.

## Phase 2.8E.4 extraction consumer (2026-12-14)

`StructuredExtractionWorker` is a private PostgreSQL consumer of
`structured_extraction_jobs`. It is constructed only when
`STRUCTURED_EXTRACTION_WORKER_ENABLED` and `TENANT_STRUCTURED_EXTRACTION_ENABLED`
are true, and is polled by the existing `WorkflowConsumerRuntime` (one interval,
no overlap, graceful stop). It reuses the `document` work class, claims with
`SKIP LOCKED` plus a per-tenant advisory transaction lock, and uses a lease,
attempt token, heartbeat, deadline and recovery. It produces no workflow event
and starts no workflow, AI run, ticket update or message. Its configured
production provider is the honest `unavailable` adapter; fake providers exist
only in tests.

## Phase 2.8E.5 quotation request consumer

The quotation request consumer claims `quotation_requests` with `SKIP LOCKED`,
a lease bounded by the request deadline and a UUID attempt token. It calls the
fake adapter outside the transaction and settles under the fence. It produces no
workflow event and starts no workflow. The simulated adapter emits no external
event. `QUOTATION_REQUEST_WORKER_ENABLED` defaults to false.


## Phase 2.8E.6 update

The quotation request consumer is now constructed in `worker.ts` behind `QUOTATION_REQUEST_WORKER_ENABLED` + `TENANT_QUOTATION_CASES_ENABLED` + `QUOTATION_SIMULATED_ADAPTER_ENABLED` and registered as `quotation-worker` in `WorkflowConsumerRuntime`. All gates remain default-off.

## Phase 2.8F.2 update

No new queue or worker was created. The budget authority is an in-process
service used by callers around an existing durable operation. The quotation
consumer keeps its existing runtime; its claim now uses the `quotation` work
class in `tenant_work_scheduler` and a per-tenant in-flight bound. All gates
remain default-off.
