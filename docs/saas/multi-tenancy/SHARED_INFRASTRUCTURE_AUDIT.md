# Shared Infrastructure & Distributed Systems Audit

**Phase:** 2.7A
**Branch:** `develop` at `7226a1d`
**Date:** 2026-12-11
**Status:** Audit only. No functional code, migration, deployment or tenant enablement was performed.

This document is the evidence base for `DISTRIBUTED_INFRASTRUCTURE_PLAN.md`,
`INFRASTRUCTURE_SECURITY_MATRIX.md` and `CROSS_DOMAIN_DEPENDENCY_REGISTER.md`.
Documentation is never treated as a substitute for the effective code: every
claim below was checked against the repository at `7226a1d`.

---

## 1. Method and constraints

- Source inspection of `backend/src`, Prisma schema/migrations, Docker Compose,
  deployment workflow and the multi-tenancy documentation set.
- Non-destructive execution against the local Pub/Sub emulator and the
  disposable PostgreSQL harness only.
- No commit, push, merge, reset, rebase, deploy or backfill.
- No productive credential, Meta endpoint, WhatsApp send, bucket or GCP
  infrastructure was touched.
- `TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false` (default in
  `backend/src/config/env.config.ts:183`).
- No dependency was installed.

## 2. Verified repository state

| Item | Reported | Verified in this audit |
| --- | --- | --- |
| Branch / HEAD | `develop` / `7226a1d` | `develop` / `7226a1d697ecf69b036a1068ad9f0866f33fcdc9` |
| Commits ahead of `origin/develop` | 16 | 16 (`git log origin/develop..HEAD`) |
| Modified files | 44 | 44 |
| Untracked files | 16 | **17** (the 17th is `docker_nuke.sh`, a user file; it was preserved) |
| Staged / deleted | 0 / 0 | 0 / 0 |
| `git diff --check` | clean | clean (no output) |
| Prisma models | 68 | 68 |
| Prisma enums | 42 | 42 |
| Migration directories | 83 | 83 (latest `00000000000082_campaign_execution_and_outbox_intents`) |

The pre-existing working-tree changes were not altered. Only documentation files
were added or updated by this phase.

## 3. Effective runtime topology

Three deployable processes exist, plus the Pub/Sub push path into the API:

```mermaid
flowchart LR
  subgraph API["API process (Cloud Run service)"]
    A1[Express HTTP]
    A2[WebSocket gateway /admin]
    A3[Pub/Sub push endpoints]
    A4[RealtimeApiSubscriber]
    A5[Cloud Tasks task routes]
  end

  subgraph WK["Worker process (Cloud Run worker)"]
    W1[InboxProcessor poller]
    W2[OutboxProcessor poller]
    W3[RealtimeOutboxRelay]
    W4[Export / media / delivery reconcilers]
    W5[BulkActionWorker]
    W6[Legacy campaign worker]
    W7[Cloud Tasks /tasks/* handlers]
  end

  subgraph RR["Realtime relay process (optional, min 1 instance)"]
    R1[RealtimeOutboxRelay loop]
  end

  PG[(PostgreSQL)]
  PS[(Google Pub/Sub)]
  CT[(Cloud Tasks)]
  META[(Meta WhatsApp API)]
  GCS[(Cloud Storage)]

  API --> PG
  WK --> PG
  RR --> PG
  W2 --> PS
  W3 --> PS
  R1 --> PS
  PS -->|push /pubsub/realtime| A3
  CT -->|OIDC HTTP| A5
  W7 --> META
  WK --> GCS
```

Key facts:

- The API process does **not** run inbox/outbox loops by default in the
  Compose topology (`WORKERS_ENABLED=false`), but it hosts the WebSocket gateway
  and the Pub/Sub push endpoints (`docker-compose.dev.yml`, `api` service;
  `backend/src/server.ts:136-180`).
- The worker runs the loops only when `WORKERS_ENABLED` and not
  `DISABLE_INTERNAL_POLLING` (`backend/src/worker.ts:109,142-153`). The GCP
  deployment sets `DISABLE_INTERNAL_POLLING=true` (`docs/deploy/deploy-gcp.yml:492`),
  so production work is driven by Cloud Tasks, with the realtime relay as a
  separate always-on process.
- `startExclusiveInterval` prevents a process from stacking its own ticks
  (`backend/src/utils/exclusive-interval.ts:5-24`). It is a **per-process**
  guard, not a distributed one.
- Multiple API replicas each establish their own Pub/Sub push subscription
  (fan-out); multiple workers share the same database claims.

## 4. Component inventory

| Component | File | Process | Responsibility | Producers | Consumers | Shared state | Dependencies | Scope | Main risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Express API | `backend/src/server.ts` | API | HTTP, WS bootstrap, push routes | Clients, Meta webhook | Controllers | PostgreSQL | PG, Pub/Sub | Global + tenant | Per-request auth is JWT-only (§14) |
| WebSocket gateway | `services/realtime/websocket-gateway.service.ts` | API | Rooms, emit, revalidation | Realtime subscriber, legacy bus | Admin sockets | Rooms in memory, adapter via Pub/Sub | Pub/Sub adapter | Tenant rooms | 60 s revocation window |
| Pub/Sub push handler | `routes/pubsub.routes.ts` | API | Decode durable/ephemeral events | Pub/Sub | Realtime subscriber | None durable | OIDC middleware | Global | Every replica receives every event |
| Realtime subscriber | `services/realtime/realtime-api-subscriber.service.ts` | API | Dedupe, project, emit | Push handler | Gateway, NotificationProjector | In-process dedupe LRU | PG for projection | Global | Dedupe is per instance (idempotent projection mitigates) |
| Realtime relay | `services/realtime/realtime-outbox-relay.service.ts` | Worker / relay | Publish durable outbox | DB rows | Pub/Sub | `realtime_outbox_events` | PG, Pub/Sub | Tenant-derived | No retention of published rows |
| Inbox processor | `services/events/inbox-processor.service.ts` | Worker | Ingest webhook events | Meta webhook | Orchestrator | `inbox_events`, batch windows | PG, provider | Inbound | Polling path bypasses capability parking (§14) |
| Outbox processor | `services/events/outbox-processor.service.ts` | Worker | Send provider messages | Domain services, campaign execution | Meta | `outbox_events` | PG, provider, Cloud Tasks | Tenant / historical | Fairness and rate limits (§12-13) |
| Legacy campaign worker | `services/campaigns/campaign-worker.service.ts` | Worker | Historical campaign sends | Campaign rows | Meta | `campaign_recipients` | PG, provider | Historical only (`tenantId: null`) | Global poll; not tenant-aware |
| Campaign execution | `services/campaigns/campaign-execution.service.ts` | Worker (HTTP) | Authorize execution, create intents | Tenant API | Outbox | `campaign_executions`, `campaign_recipients`, `outbox_events` | PG | Tenant | No operator revocation command |
| Campaign guard | `services/campaigns/campaign-execution.guard.ts` | Worker | Final pre-send revalidation | Outbox | Provider | Reads only | PG, provider | Tenant | TOCTOU narrowed, not eliminated |
| Media service | `services/media/*` | Worker | Upload/download/reconcile | Message/campaign | GCS / Meta | GCS objects | GCS, provider | Tenant + historical | Orphan objects |
| Delivery status | `services/whatsapp/delivery-status.service.ts` | Worker | Apply Meta statuses, reconcile | Webhook log | Campaign delivery, realtime | `webhook_event_logs` | PG | Tenant-derived | Bounded reconciliation attempts |
| Bulk worker | `services/bulk/bulk-action-worker.service.ts` | Worker | Execute bulk conversation actions | `POST /bulk-action` | Domain services | `conversation_bulk_*` | PG | **No tenant scope** | Cross-tenant action (§15) |
| Export processor | `services/exports/export-processor.service.ts` | Worker | Generate XLSX, clean up | Export API | GCS/Drive | `export_jobs` | PG, GCS | User-owned, no tenant column | Not tenant-owned |
| Cloud Tasks dispatcher | `services/tasks/cloud-tasks-dispatcher.service.ts` | API/Worker | Enqueue task HTTP calls | Domain services | Worker routes | Cloud Tasks queues | GCP Tasks | Global queues | No per-tenant queue control |
| Background reconciler | `services/tasks/background-task-reconciler.service.ts` | API/Worker | Re-dispatch stranded tasks | DB rows | Cloud Tasks | DB | PG, Tasks | Global | No tenant fairness |
| Postgres rate limiter | `services/postgres-rate-limiter.service.ts` | API/Worker | Fixed-window counters | Provider, campaign, auth | Callers | `rate_limit_counters` | PG | Per key | App-clock windows, no prune |
| Lockout service | `services/lockout.service.ts` | API | Login/refresh throttling | Auth routes | Auth | `rate_limit_counters`, `identity_lockouts` | PG | Per IP/identity | Distributed via PG (good) |
| Line credential cache | `services/communication-line-cache.service.ts` | API/Worker | Cache line secrets | Repos | Provider | In-memory `Map` | None | Per process | No cross-instance invalidation |
| Storage (private tenant media) | `services/media/private-tenant-media.store.ts` | Worker/API | Signed access, namespaced objects | Message/campaign | Clients | GCS | GCS | Tenant namespace | Authorization still required |

## 5. Producers and consumers

| Producer | Event / work | Path | Durable record | Consumer |
| --- | --- | --- | --- | --- |
| Meta webhook | Inbound message/status | `webhook.controller` → `InboundIngestionService` | `inbox_events`, `webhook_event_logs` | Inbox processor / orchestrator |
| Domain services (messaging, tickets, campaigns) | Realtime critical event | `RealtimeNotifier.notifyCritical` | `realtime_outbox_events` (+ `notifications` in the same tx) | Realtime relay → Pub/Sub → API subscriber → WS |
| Messaging / AI / ticket services | Outbound message | `OutboxProcessor.enqueue` or campaign intent | `outbox_events` | Outbox processor → WhatsApp provider |
| Campaign execution | Recipient intent | `CampaignExecutionService.persistIntent` | `outbox_events`, `messages`, `campaign_recipients` | Outbox processor + campaign guard |
| Webhook delivery receipts | Status update | `DeliveryStatusService.apply` | `message_statuses`, `campaign_recipients`, realtime outbox | Campaign delivery projection |
| Bulk API | Bulk action | `BulkActionQueue.enqueue` | `conversation_bulk_jobs/items` | `BulkActionWorker` |
| Export API | Export job | `ExportJobService.createJob` | `export_jobs` | Export processor |
| Worker cron | Reconciliation | `worker-app.ts` cron routes | None | Media, delivery, bulk, export, care-mode |

Non-outbox paths that still exist:

- Legacy `campaign-worker.service.ts` calls Meta with `fetch` directly (historical
  campaigns only; tenant campaigns return `noop`).
- `ConversationsService.transfer` and `MessageService.sendMessage` are invoked
  directly by the bulk worker.
- The delivery-status webhook path is not an outbox producer, but it projects
  into campaign state transactionally.

## 6. Durable work inventory and classification

| Entity | Owner | Tenant | Actor | Idempotency | Claim / lease / fence | Retries | Retention | Recovery | Classification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `InboxEvent` | Inbound webhook | `tenantId` (nullable) + line | Implicit | `wamid` unique, `idempotencyKey` | `lockedAt/lockedBy`, batch claim token + lease | `retryCount` max 5, delays | Retention service (30 d terminal / 90 d parked / 5000 parked per tenant) | Poller, reconciler, Cloud Tasks | TENANT_SCOPED (owner on row) |
| `OutboxEvent` | Send intent | `tenantId` (nullable) + line + actor | `actorUserId` | Partial unique per partition | `lockedAt/lockedBy`, `sendAttemptToken`, `sendAttemptedAt` | `retryCount` max 5 | **None** | Poller, reconciler, Cloud Tasks | TENANT_SCOPED / historical partition |
| `RealtimeOutboxEvent` | Realtime projection | Derived `tenantId` + conversation | Implicit | `id` = event id | `lockedAt/lockedBy` (UUID instance) | `attempts` max 5 | **None** | Relay, reconciler | TENANT_RELATIONAL |
| `Notification` | Notification center | Derived `tenantId` | `recipientUserId` (resolved) | `eventId` unique | None | Pub/Sub redelivery | **None** | Projection replay | TENANT_RELATIONAL |
| `CampaignExecution` | Campaign authorization | `tenantId` | `actorUserId` | `(tenant, campaign)` unique, `(tenant, idempotencyKey)` unique | None (status transitions) | Preparation retry | **None** | Re-execute endpoint | TENANT_SCOPED |
| `CampaignRecipient` | Per-recipient intent | Via campaign / execution | Execution actor | `(campaignId, phone)` unique | `lockedAt`, `dispatchState` | `attempts` max 5 | **None** | Uncertain quarantine | TENANT_RELATIONAL |
| `ConversationBulkJob` | Bulk request | **None** | `actorId` | `(actorId, requestKey)` + payload hash | None | None | **None** | None | **Unclassified / legacy-global** |
| `ConversationBulkItem` | Bulk item | **None** (conversation id only) | Via job | `(jobId, conversationId)` | `claimedAt`, global advisory lock | Uncertain on 5xx | **None** | Stale `running` → `uncertain` | **Unclassified / legacy-global** |
| `ExportJob` | Export | **None** (`scopeSnapshot` JSON) | `requestedByUserId` | Job id | `status` transition | Watchdog | Purged after expiry | Reconcile cron | Platform user work |
| `TemplateStatusEvent` | Template webhook | `tenantId` (nullable) | Implicit | `dedupeKey` | None | None | **None** | None | TENANT_SCOPED / historical |
| `BatchWindow` / `BatchWindowClaim` | Inbound batching | Via phone / line, not tenant | Implicit | `(phone, generation)` | Claim token + lease | Successor generation | None | Reconciler | INFRASTRUCTURE |
| `RateLimitCounter` | Throttling | None (key-dependent) | None | `(scope, key, window)` | Atomic upsert | N/A | **No scheduled prune** | Window expiry | INFRASTRUCTURE |
| `RefreshSession` | Session | User | User/device | `(user, device, jti)` | `revokedAt`, `expiresAt` | N/A | Expired rows purged at auth ops | Re-login | GLOBAL identity |
| `WebhookEventLog` | Webhook audit | Derived | Implicit | Row id | `processedOk`, `errorMessage` | 10 reconciliation attempts | **None** | Delivery reconciler | INFRASTRUCTURE / audit |

## 7. Durable execution context and ownership

The five domain scopes share one proven pattern:

| Property | Messaging / CRM / Ticket / Campaign / Template |
| --- | --- |
| Discriminated union | `tenant` \| `verified-tenant` \| `platform-historical` \| `infrastructure` |
| Construction | Factory functions only |
| Runtime validation | `assert*RepositoryScope` on every repository call |
| Immutability | Private `Symbol` brand, non-enumerable |
| Tenant context | Validates `membershipStatus === active`, `tenantStatus === active`, permissions |
| Verified tenant | Explicit persisted `tenantId` + operation + access |
| Historical | Explicit operation; `tenantId = null` partition; never a fallback |
| Infrastructure | Operation only; cannot read domain records |
| Read/write | Separate capabilities; campaign adds `execute` |

Evidence: `backend/src/repositories/{messaging,crm,ticket,campaign,template}-scope.ts`.

What is missing for durable work:

- There is no shared **job** context. Each subsystem invents its own:
  `OutboxEvent` stores tenant/line/actor/message; `CampaignExecution` stores
  tenant/actor/line; `ConversationBulkJob` stores only an actor; `ExportJob`
  stores a JSON scope snapshot.
- Broker-supplied identifiers are re-read in the campaign path but not in every
  consumer (bulk and export are the counter-examples).
- No contract distinguishes user-initiated, provider-initiated, infrastructure,
  historical and future AI work.

The minimal contract is designed in `DISTRIBUTED_INFRASTRUCTURE_PLAN.md` §6.
The existing domain scopes are kept: a generic abstraction must not erase
domain-specific permission rules.

## 8. Cloud Tasks

- One dispatcher, several logical task types: campaign, export, inbox,
  batch, outbox, realtime (`cloud-tasks-dispatcher.service.ts:8-15`).
- Routing splits tasks into the base queue, `-ai`, `-delivery` and `-documents`
  queues (`:98-108`). Queues are global; there is no per-tenant queue, routing
  or quota.
- The worker endpoint is protected by private Cloud Run ingress + IAM/OIDC
  (`worker-app.ts:87-88`). The task route accepts only `{ id: uuid }` (or
  `{ phone, generation }`) and re-reads the durable row.
- OIDC token uses the configured service account (`:87-90`).
- Dispatch uses a 1 s timeout and no SDK retry; durable records and the
  reconciler own retries (`:109-110`).
- Task names are not set, so Cloud Tasks de-duplication by name is **not**
  used. Idempotency comes from the durable row claim.
- Concurrency/rate limits are whatever the deployed queues define; they are not
  enforced or evaluated in code. A queue limit is not a per-tenant limit.

## 9. Pub/Sub

- Topic: `realtime-events` (`pubsub-realtime-transport.service.ts:15`).
- Publish: durable and ephemeral events, with `conversationId` as ordering key
  (`:44-63`).
- Delivery: push subscription into `POST /pubsub/realtime`; OIDC verified
  against audience + service account in production
  (`pubsub-push-auth.middleware.ts:50-106`).
- Every API replica has its own push subscription (fan-out): each replica emits
  to its own sockets. This is fan-out, **not** a work queue: it must never be
  used to claim exclusive work.
- Ack: HTTP 2xx. Non-2xx triggers broker redelivery according to subscription
  policy (there is no in-code ack/nack).
- Redelivery: guarded by the subscriber's in-process LRU (60 s TTL) and by
  `Notification.eventId` uniqueness. The LRU is per instance; the durable
  projection is idempotent.
- Ordering: ordering key set, but ordering delivery depends on the subscription
  configuration, which is external to the repo.
- Dead-letter: no code-level dead-letter for the push path; the subscription's
  own policy is external.
- AI stream uses a separate push endpoint `POST /pubsub/ai-stream`.

Verified distributed evidence (run in this audit):

- Socket.IO GCP adapter fan-out: **2/2 passed** against the local emulator.
- Realtime ingress: **13/13 passed** on disposable PostgreSQL, including
  "delivers eager ingress through real Pub/Sub, the push handler and two
  Socket.IO replicas".

These cover fan-out and ingress. They do **not** cover revocation, fairness,
rate limiting, backpressure or recovery.

## 10. Inbox, Outbox and Realtime Outbox

### Inbox

- Claim: `FOR UPDATE SKIP LOCKED`, batch 10, ordered by `created_at`
  (`inbox-processor.service.ts:292-334`). **No tenant fairness.**
- Lease: fixed `QUEUE_LEASE_MS`; stale `processing` rows are reclaimable.
- Retries: exponential delays `[1,5,30,120,600]`, max 5, then `dead_lettered`
  (`messaging.constants.ts:8-11`; `inbox-processor.service.ts:260-289`).
- Batch path: advisory lock per phone, durable `BatchWindowClaim` with token and
  lease, predecessor ordering, `SKIP LOCKED` membership (`:360-480`).
- Capability parking exists in `processEventById` (`:140-153`) but **not** in the
  polling `processItem` path (§14, finding SI-02).

### Outbox

- Historical (`tenant_id IS NULL`): `FOR UPDATE SKIP LOCKED`, batch 20, FIFO
  (`outbox-processor.service.ts:1060-1112`).
- Tenant: `row_number() PARTITION BY tenant_id`, one intent per tenant per round,
  batch 20 (`:1122-1156`). Fairness is per batch only (§12, SI-07).
- Claim: conditional `updateMany` on id + retryCount + status/lease
  (`:1158-1180`).
- Fencing: `sendAttemptToken` + `sendAttemptedAt` written before the provider
  call; a recovered lease without a provider id is quarantined as uncertain
  (`:487-508`, `:570-596`).
- Retries: max 5; uncertain errors are terminal (`:366-392`).
- No retention.

### Realtime outbox

- Claim: `FOR UPDATE SKIP LOCKED`, batch, ordered by `created_at`, UUID instance
  id (`realtime-outbox-relay.service.ts:124-158`).
- Ownership: persisted row wins; payload/row disagreement is invalidated
  (`:168-185`).
- Retries: max 5, exponential, `dead_lettered` terminal (`:263-289`).
- No retention of `published` rows.

## 11. Rate limiting inventory

| Mechanism | Location | Algorithm | Key | State | Scope | Multi-instance behaviour | Failure mode | Classification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Outbound WhatsApp | `whatsapp.provider.ts:63-68` | Fixed window 1 s | **Destination phone** | PostgreSQL `rate_limit_counters` | Per destination number | Shared through PG (except app-clock skew) | Throws; send fails | Per request / per destination, **not per line or tenant** |
| Campaign send | `campaign-execution.guard.ts:268-278`, `campaign-worker.service.ts:105` | Fixed window 1 s | WABA phone number id | PostgreSQL | Per line/WABA | Shared through PG | Parks 1 s | Per line (campaign only) |
| Campaign global poll | `campaign-worker.service.ts:212-241` | Sequential batch, 10 campaigns | None | None | Global historical | Each worker polls | Duplicate work, claims protect | Per process |
| Login / refresh | `lockout.service.ts:52-77` | Fixed window | IP | PostgreSQL | Per IP | Shared | 429 | Per IP |
| Public endpoints | `public-ip-rate-limit.middleware.ts` | Fixed window | IP | PostgreSQL | Per IP | Shared | 429 | Per IP |
| Auth endpoints | `middlewares/rate-limit.middleware.ts` | Fixed window + lockout | IP / identity | PostgreSQL | Per IP/identity | Shared | 429 | Per IP/identity |
| Bulk actions | `bulk-action-worker.service.ts:62-83` | Advisory lock + 1 s cooldown | Global | PostgreSQL advisory lock | Global | Serialized across replicas | Skips tick | Global |
- Cloud Tasks queue limits: external configuration, not in code.
- Outbox/inbox/media: no rate limits; only batch sizes and exclusive intervals.
- `OUTBOUND_RATE_PER_SECOND = 10` is the constant applied to the destination
  phone, not to a line or tenant (`messaging.constants.ts:22-23`).

No limit is currently keyed by tenant, except indirectly through line ownership
in the campaign path. No distributed concurrency semaphore exists.

## 12. Fairness (C-14)

Current tenant outbox selection:

```sql
row_number() OVER (PARTITION BY oe.tenant_id ORDER BY oe.created_at, oe.id) AS tenant_rank
...
ORDER BY tenant_rank, tenant_id, id
LIMIT :batch
```

Guarantees:

- Fairness **within one batch**: one intent per tenant before a second.
- Fairness **between batches**: not guaranteed.
- Fairness **between workers**: not guaranteed; each worker runs its own batch.
- Global fairness / no starvation: not guaranteed.
- In-flight concurrency per tenant: unbounded up to batch size × workers.
- Inbox and realtime relay have no tenant fairness at all.
- The legacy campaign poller is global and serves only historical campaigns.

The large-tenant/small-tenant case: a tenant with thousands of pending intents
gets one slot per round, which is fair per round, but it keeps that slot in every
round and can still occupy the worker's provider-call time; a tenant with one
intent waits behind the same round boundaries. There is no per-tenant
concurrency cap or weighted share.

The plan defines a minimum fair policy in `DISTRIBUTED_INFRASTRUCTURE_PLAN.md` §7.

## 13. Backpressure and resource exhaustion

| Condition | Current behaviour | Gap |
| --- | --- | --- |
| Outbox grows | Unbounded rows; poller reads 20 per round | No per-tenant queue cap, no tenant queue-depth alert, no admission control |
| Inbox overload | Unbounded rows; retention only for terminal/parked | No tenant fairness, no global backlog cap |
| Many campaigns by one tenant | Execution prepares all recipients in an unbounded loop | No per-tenant intent cap or concurrency slot |
| Provider slow | Send awaits provider; batch items run with `Promise.allSettled` | No circuit breaker; lease recovery handles crash |
| Retry accumulation | Max 5 then dead-letter | Dead-letter rows are never reviewed or purged |
| Storage failure | Media errors become retryable or uncertain | Orphan object handling is partial |
| PostgreSQL connection exhaustion | `PRISMA_CONNECTION_LIMIT` per process; exclusive intervals reduce stacking | No global pool budget across processes |
| Worker restart | Lease recovery + reconciler | Tenant work can be re-ordered; unknown results quarantined |
| Pub/Sub redelivery | In-process dedupe + unique projection | Redelivery storms have no explicit bound |
| Mass bulk action | Global lock serializes all tenants | One tenant can monopolize the bulk queue |

No policy currently silently drops authorized work: blocked work is parked or
dead-lettered with a reason. That property must be preserved by any future
backpressure design.

## 14. Invalidation and revocation

### What exists

| State | Invalidated how | Checked per request | Checked per heartbeat | Before external effect |
| --- | --- | --- | --- | --- |
| Access token | Expiry only (15 m default) | JWT signature/expiry | WS session check | Campaign guard, not every send |
| Refresh session | `revokedAt` at refresh | No | WS every 60 s | No |
| User active | Membership resolution | Tenant routes | WS | Campaign guard |
| TenantMembership | DB read | Tenant routes | WS | Campaign guard |
| TenantRole / permissions | DB read | Tenant routes | WS | Campaign guard |
| TenantCapability | DB read, no cache | Tenant routes / services | WS rooms | Outbox + guard re-read |
| Tenant status | DB read | Tenant routes | WS | Guard parks |
| CommunicationLine | In-memory cache 60 s; bypass on sensitive sends | Partial | No | `bypassCache` on tenant sends |
| Credentials | Line cache | Partial | No | `bypassCache` |
| WebSocket rooms | 60 s revalidation | No | Yes | N/A |
| Worker caches | Process-local | No | No | Partial |

### Effective behaviour

- HTTP `authMiddleware` verifies only the JWT (`auth.middleware.ts:33-49`).
  A revoked session therefore remains usable until token expiry on routes that
  do not resolve a tenant context.
- Tenant context resolution re-reads user active, membership active and tenant
  status on every tenant request (`tenant-context.service.ts:180-206`).
- WebSocket revocation is bounded by the 60 s heartbeat plus Pub/Sub delivery;
  presence state is a per-process `Map` (`websocket-gateway.service.ts:33,522-580`).
- The line cache invalidation helpers only mutate the local process map
  (`communication-line-cache.service.ts:142-176`). There is no cross-instance
  invalidation event.
- `TenantCapabilityService` has no cache, so capability changes are immediate
  where it is consulted.
- Template status SSE (`templates.routes.ts:79-127`) is a per-process DB poll;
  the private tenant stream is blocked (C-12).

### Revocation of asynchronous work

| Work state | Behaviour |
| --- | --- |
| Pending outbox intent, capability/tenant disabled | Parked (`noop`), revalidated later |
| Pending campaign intent, execution revoked | Guard denies with `cancelled` |
| Claimed / preparing | Guard re-reads execution, actor, line, tenant, capabilities |
| External call in flight | **Cannot be undone**; result is accepted or uncertain |
| Uncertain result | Quarantined, never auto-resent |
| Terminal | Dead-lettered / sent / cancelled |

The 2.6H final revalidation is the reusable part: `revalidateBeforeSend`
(`campaign-execution.guard.ts:297-419`). It is campaign-specific in its
permission set and eligibility rules, but its ordering (re-read after the slow
external window, before the send) is the pattern to generalize.

No operator command exists to revoke a campaign execution: `revoked` is only
written automatically when there are no eligible recipients
(`campaign-execution.service.ts:310-318`; no revoke route in
`tenant-campaigns.routes.ts`).

## 15. Bulk actions

Effective operations (`bulk-action.schema.ts` / worker): `send_message`,
`activate_bot`, `deactivate_bot`, `close_tickets`.

| Property | Current state |
| --- | --- |
| Actor | `job.actorId` (user id) |
| Tenant | **Not stored** on job or item |
| Permission | Global `BULK_PERMISSIONS` checked at enqueue and re-checked per item |
| Capability | Not checked |
| Target ownership | Not checked: `conversation_ids` are accepted as-is |
| Per-item authorization | Only actor permission slugs |
| Domain authorization | Whatever the called service enforces (often legacy/unscoped) |
| Idempotency | `(actorId, requestKey)` + payload hash; message per-item key |
| Retries | None; 5xx → `uncertain`, 4xx → `failed` |
| Concurrency | One global advisory lock, one batch at a time |
| Partial results | Per-item status exposed by `status()` |
| Tenant fallback | None, because there is no tenant at all |

The existing services are reused, but the job has no verifiable owner and the
conversation target is not validated against the actor's membership. This is
finding SI-01.

## 16. Recovery and reconciliation

| Mechanism | Current behaviour |
| --- | --- |
| Outbox lease recovery | Stale `sending` rows reclaimable; attempt fence quarantines unresolved sends |
| Inbox recovery | Stale `processing` reclaimable; retries bounded |
| Campaign execution | Re-POST resumes preparation; no admin recovery of `uncertain` |
| Campaign recipient | `uncertain` requires manual review; no reviewed tool |
| Media workers | Reconcile loop (`sync-media` cron) |
| Bulk jobs | Stale `running` → `uncertain`; no automatic replay |
| Delivery status | `webhook_event_logs` reconciliation, max 10 attempts |
| Realtime outbox | Stale `publishing` reclaimable; dead-letter terminal |
| Background tasks | Reconciler re-dispatches pending/failed/stale work, capped per type |
| Export | Watchdog + expiry reconcile |

There is no global super-recovery tool, which is correct. What is missing is an
**auditable, authorized** recovery workflow for uncertain campaign/bulk results.
No mechanism may mark a delivery as accepted arbitrarily.

## 17. Retention and dead-letter

| Entity | Current retention | Dead-letter / quarantine |
| --- | --- | --- |
| `InboxEvent` | 30 d terminal, 90 d parked, 5000 parked/tenant; bounded purge | `dead_lettered` with reason, purged after terminal retention |
| `OutboxEvent` | **None** | `dead_lettered`, kept forever |
| `RealtimeOutboxEvent` | **None** | `dead_lettered`, kept forever |
| `TemplateStatusEvent` | **None** | None |
| `Notification` | **None** | None |
| `CampaignExecution` / `CampaignRecipient` | **None** | `uncertain` state |
| Bulk jobs/items | **None** | `uncertain` state |
| `ExportJob` | TTL + reconcile purge | Failed/expired purged |
| `RateLimitCounter` | Window rows remain; `prune()` has no caller | N/A |
| `WebhookEventLog` | **None** | `DELIVERY_RECONCILIATION_EXHAUSTED` |
| Logs / audit | Append-only `AuditLog`; structured logs external | N/A |

These are technical defaults, not contractual retention periods. Legal or
commercial periods require approval. No real data was deleted in this audit.

## 18. Multimedia and orphan objects

Recovered from `MEDIA_ISOLATION.md` and `STORAGE_ISOLATION.md`:

- Private tenant media is namespaced and signed; a namespace alone is not
  authorization.
- Upload-before-persist can leave orphan GCS objects when the DB write fails or
  when a concurrent campaign media uploader loses the race (documented orphan).
- Historical public objects remain public; their migration is deliberately not
  executed.
- `Attachment` ownership/tenant column is still incomplete.
- No transversal orphan inventory or compensating cleanup exists.

No cleanup was executed.

## 19. Notifications

- `Notification` derives `tenantId` from the durable envelope, never the payload.
- `recipientUserId` is resolved from persisted ticket/conversation authorization
  at projection time; a suspended user or revoked membership yields `NULL`
  (retained but undelivered) (`notification-projector.service.ts:120-199`).
- `eventId` is unique and projection is `createMany({ skipDuplicates: true })`,
  so Pub/Sub redelivery is idempotent.
- Reassignment after projection does not rewrite `recipientUserId`; the read
  path must still revalidate. This is a residual tickets-domain risk to be
  confirmed in 2.7E/2.7G, not a new cross-tenant defect.
- Mark-read and mark-all authorization belong to the tickets/notifications HTTP
  boundary and were not reopened in this audit.

## 20. Observability

Present:

- Structured JSON logs (`structured-logger.ts`) with event names, correlation
  ids in many boundaries, tenant id in some retention/outbox logs.
- Realtime boundary logs and in-process counters/histograms
  (`realtime-observability.service.ts`).
- Append-only `AuditLog` for administrative actions.
- Prisma error field extraction without leaking SQL values.

Absent:

- No Prometheus, OpenTelemetry or external metrics backend (verified by search).
- No queue-depth, lease-expiry, uncertain-result, backpressure or rate-limit
  dashboards/alerts.
- No metric labels standardised across domains.
- No per-tenant incident query that joins logs, jobs and audit by correlation.

Label cardinality guidance: `tenantId`, `eventType`, `status`, `attempt` are
acceptable bounded dimensions; `jobId`, `messageId`, `recipientId`, phone
numbers and conversation ids must stay in logs, never metric labels.

## 21. Availability and failure behaviour

| Dependency failure | Current behaviour | Classification |
| --- | --- | --- |
| PostgreSQL unavailable | Requests fail; durable work stays; leases recover | Temporary, fail-closed |
| Pub/Sub unavailable | Realtime relay retries from outbox; push delivery delayed | Temporary; durable source kept |
| Cloud Tasks unavailable | Dispatch fails; durable rows + reconciler | Temporary; reconciler covers |
| Storage unavailable | Media read/upload retryable; no send | Temporary |
| External provider unavailable | Outbox retries/uncertain; campaign parks/retries | Temporary or uncertain |
| Cache unavailable | No external cache; in-memory line cache bypassable | Degraded, not authoritative |
| Worker interrupted | Lease recovery, attempt fence | Temporary |
| Gateway restarted | Clients reconnect; rooms rebuilt; heartbeat revalidates | Temporary |

Fail-open paths: none found for tenant authorization. The `authMiddleware`
itself is not a revocation check, which is a staleness window, not fail-open.
Pub/Sub OIDC verification is skipped outside production when unconfigured; in
production missing configuration throws at startup. The polling inbox path does
not re-apply capability parking (SI-02), which is a policy bypass while polling
is enabled.

## 22. Existing distributed tests

Harness:

- `docker-compose.dev.yml`: `postgres`, `pubsub-emulator`, `pubsub-init`.
- `backend/jest.postgres.config.js` creates one disposable database, runs
  `prisma migrate deploy`, drops it afterwards.
- Emulator port `8680`; tests skip without `PUBSUB_EMULATOR_HOST`.
- `docs/saas/multi-tenancy/TESTING.md` documents the environment.

Verified in this audit:

| Suite | Result | Guarantees covered |
| --- | --- | --- |
| `websocket-gateway.adapter.fanout.test.ts` | 2/2 | Two Socket.IO instances share the GCP Pub/Sub adapter; room emit and namespace broadcast from A reach a socket on B |
| `realtime-ingress.postgres.test.ts` | 13/13 | Durable ingress, dedupe, ticket association, abort semantics, recovery after transport failure, 30 s window cap, window sealing, stale claim protection, dead-letter and generation release, stable failed-batch membership, eager ingress through real Pub/Sub + push + two Socket.IO replicas |

Additional tests needed: revocation convergence, fairness under two tenants,
rate-limit aggregation across instances, lease theft/fencing under concurrent
workers, bulk-action tenant isolation, retention, backpressure, load.

## 23. Confirmed defects

Full detail (preconditions, evidence, impact, containment, correction) is in
`INFRASTRUCTURE_SECURITY_MATRIX.md`.

| ID | Severity | Summary |
| --- | --- | --- |
| SI-01 | High (legacy reachability) | Bulk jobs/items have no tenant owner and no per-item tenant authorization |
| SI-02 | Medium | Inbox polling path bypasses tenant status/capability parking enforced by the task path |
| SI-03 | Medium | HTTP access tokens are not checked against refresh-session revocation |
| SI-04 | Medium | Outbound rate limit outside campaigns is per destination phone, not per line/tenant/WABA |
| SI-05 | Medium | No retention for outbox, realtime outbox, notifications, template events, campaign work or bulk work |
| SI-06 | Medium | `rate_limit_counters` is never pruned (P-006) |
| SI-07 | Medium | Tenant fairness is batch-local only; no per-tenant concurrency (C-14) |
| SI-08 | Low | WebSocket revocation is bounded by the 60 s heartbeat; presence is per process |
| SI-09 | Low | Line credential cache has no cross-instance invalidation |
| SI-10 | Low | No operator-drivable campaign execution revocation or audited uncertain recovery |
| SI-11 | Low | Rate limiter counts rejected attempts and uses app clocks |
| SI-12 | Low | `ExportJob` has no tenant owner; a JSON scope snapshot is the only context |

## 24. Potential risks (not confirmed defects)

- Realtime push fan-out means every API replica attempts the notification
  projection; the unique `eventId` makes it correct but multiplies DB work.
- A tenant with many communication lines can exceed any future tenant-wide
  limit even if each line respects its own.
- Campaign preparation is unbounded per campaign, so one request can create a
  large intent backlog.
- `lockedBy = worker-${pid}` is not a unique instance identity across hosts.
- Notification recipient immutability after reassignment.
- Export scope snapshot tampering would require direct DB access.
- Pub/Sub subscription ordering/dead-letter policy is external and not verified
  in the repository.

## 25. Blockers

- Independent security review remains pending.
- Distributed rate limits, global fairness, guaranteed revocation, tenant-aware
  bulk actions, retention and auditable recovery are not implemented.
- Operational consent/opt-out and reconciliation workflows are not complete.
- Commercial authorization remains blocked by insufficient evidence.

## 26. Recommendation for Phase 2.7B

Proceed with **Durable Job Context & Ownership** first:

1. Define one branded, runtime-validated `DurableJobContext` that distinguishes
   user, provider, infrastructure, historical and AI work, reusing the shape of
   the existing domain scopes without replacing their permission rules.
2. Persist owner and actor on every durable job at enqueue time; never trust the
   broker payload as the owner.
3. Adopt revalidation-before-effect as a shared pattern, taking the 2.6H guard
   ordering as the reference.
4. Fix the inbox polling bypass and the bulk job owner as the first concrete
   consumers.
5. Keep rate limiting, fairness, invalidation, bulk execution, retention and
   observability in their own checkpoints (2.7C–2.7G), per
   `DISTRIBUTED_INFRASTRUCTURE_PLAN.md`.

## Phase 2.7B update

- **SI-02 corrected:** inbox polling, batching and lease recovery now run the same persisted execution boundary as Cloud Tasks. See `INBOX_EXECUTION_BOUNDARY.md`.
- **SI-01 contained:** `ConversationBulkJob` has an explicit owner (tenant + membership, or explicit historical); the worker only claims historical jobs and rejects private conversations. See `BULK_AND_EXPORT_OWNERSHIP.md`.
- **SI-12 contained:** `ExportJob` has an explicit `platform_admin` authorization class; unclassified legacy rows are contained; the global export is pinned to historical citizens.
- **SI-03 bounded:** `requireActiveSession` checks the refresh session on the HTTP producers of private durable work. Full transversal review remains 2.7E.
- **Durable context:** `DurableJobContext` (user/provider/infrastructure/historical, `ai` reserved) added in `backend/src/services/jobs/durable-job-context.ts`.
- **ADR-003:** PostgreSQL coordination is proposed and accepted for development; contention/fairness validation belongs to 2.7C.
- Not implemented in 2.7B: distributed rate limiting, semaphores, fairness, invalidation bus, generalized retention, admin dashboard, private bulk execution, private exports, tenant-aware AI.

## Phase 2.7C update

- Distributed rate limiting implemented on PostgreSQL: shared per-line and
  per-tenant token buckets, DB-clock authority, atomic multidimensional
  acquisition, fail-closed coordination and durable outbox deferral.
- SI-04 corrected for the private outbound path: the destination anti-spam
  window stays but is line-scoped; messaging and campaigns share the line
  budget. Historical consumers remain outside the shared budget (explicit).
- SI-11 corrected: attempt counters keep counting rejected attempts (anti-abuse);
  admission budgets do not consume on rejection; all windows use the DB clock.
- SI-06: rate-limit cleanup is wired to `/tasks/cron/cleanup-rate-limits`;
  P-006 stays open pending general load evidence.
- No tenant enabled, no commercial operation. See `DISTRIBUTED_RATE_LIMITING.md`.

## Phase 2.7D update

- **SI-07 corrected within an explicit scope:** tenant outbound selection now
  uses a durable round-robin cursor across batches and workers, and in-flight
  work is bounded by a leased distributed semaphore per tenant/line/global.
  Evidence: `FAIRNESS_AND_WORK_SELECTION.md`,
  `DISTRIBUTED_CONCURRENCY_CONTROL.md`.
- **C-14:** the campaign path shares the same selector, token bucket and
  semaphore as individual messaging; a large campaign cannot take every slot.
  It is not a universal fairness guarantee for historical consumers.
- **Backpressure:** private outbound producers use atomic per-tenant admission;
  parked Inbox events use a bounded backoff without consuming retries. See
  `BACKPRESSURE_AND_QUEUE_ADMISSION.md`.
- **SI-06/P-006 remains open:** cleanup route exists, but no checked-in
  scheduled invocation or general load evidence.
- Inbox/realtime tenant fairness, historical consumers, and the invalidation
  bus remain out of scope (2.7E+). No tenant enabled.

## Phase 2.7E update

SI-03 is addressed on the shared HTTP boundary: every Bearer access token is
checked against its persisted refresh session (sid), the session owner, its
revocation/expiry and the user status; tokens without sid are rejected. SI-08
gains invalidation-driven WebSocket revalidation with a 60 s heartbeat fallback
and a 120 s fail-closed staleness bound. SI-09 gains cross-instance line-cache
invalidation plus the preserved `bypassCache` on sensitive paths. Durable
invalidation intents are written in the same transaction as the mutation and
relayed through the existing Pub/Sub infrastructure; each instance also catches
up from PostgreSQL. Evidence: `DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`,
`SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md`,
`REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`. No tenant enabled.

## Phase 2.7F update

- **SI-01 addressed for tenant bulk:** `ConversationBulkJob` has an explicit tenant/membership owner, items are executed per item with re-read authority, and the domain services own each effect (`TENANT_BULK_ACTIONS_AND_EXECUTION.md`).
- **SI-12 contained:** exports are explicitly `platform_admin`; unclassified legacy rows are not executed; private tenant exports stay blocked (`EXPORT_ISOLATION_AND_DOWNLOAD_AUTHORIZATION.md`).
- Bulk now uses a fenced lease, but `claimedAt` was a millisecond timestamp: see 2.7G.

## Phase 2.7G update

- **SI-05 addressed for transport rows:** state-specific retention (never a uniform TTL) with dry-run by default; commercial, authorization and execution evidence is explicitly not eligible. `DATA_RETENTION_AND_MAINTENANCE.md`.
- **SI-06:** both maintenance handlers exist (`cleanup-rate-limits`, `retention-maintenance`) and are locally invoked in tests. No Scheduler job for them exists in the repository; production invocation remains unconfigured.
- **SI-10 remains blocked:** no product policy for campaign revoke or uncertain recovery; `uncertain` stays quarantined and a revoked execution is never auto-reactivated.
- Bulk fencing now uses a random `attemptToken` per attempt (migration 88) instead of the timestamp, and `close_tickets` persists its target ticket before the effect. `JOB_RECOVERY_AND_RECONCILIATION.md`.

## Phase 2.7H final audit update

- **Stability:** the intermittent crashed-holder failure was a harness timing
  assumption (1 s lease vs child startup), not a product defect. It was
  reproduced in isolation and corrected with deterministic DB-clock state;
  40/40 multiprocess repetitions pass. The `afterAll` teardown was hardened
  (`DROP DATABASE ... WITH (FORCE)` + bounded retry) without forceExit. See
  `INFRASTRUCTURE_STABILITY_REPORT.md`.
- **Bulk fairness residual (SI-07 family):** reproduced (150/0/0) and corrected
  by reusing the durable tenant cursor (50/50/50), preserving ownership,
  authorization, idempotency and fencing. `bulk-fairness.postgres.test.ts`.
- **Final matrix:** SI-01, SI-02, SI-03, SI-04, SI-07, SI-08, SI-09 and SI-11 are
  corrected within their documented scope; SI-05 is partially corrected;
  SI-06 and SI-10 remain open/blocked; SI-12 is contained.
- **Integral PostgreSQL:** two runs green (57 and 58 suites; 697 and 699 passed,
  1 skipped each). **Unit/integration:** 207 suites, 2029 tests green.
- No tenant enabled, no commercial authorization, Phase 2.8 not started.
