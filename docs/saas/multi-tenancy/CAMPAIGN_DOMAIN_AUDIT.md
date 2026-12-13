# Campaign and WhatsApp marketing domain audit (Phase 2.6A)

Status: **audit and design only.** No functional change, no migration, no
backfill, no tenant enabled, no real WhatsApp send and no Meta production
account was used. `TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`.

This document describes the code that exists today. It does not assume that a
tenant column, a UUID or a communication line is an isolation boundary.

## 1. Verified repository state

| Item | Verified value |
| --- | --- |
| Branch | `develop` |
| HEAD | `1a26807 docs(tenancy): record Phase 2.5B and 2.5C acceptance evidence` |
| Commits ahead of `origin/develop` | 11 |
| `git status --porcelain` entries | 81 (57 modified, 23 untracked, 1 deleted) |
| Prisma models | 65 |
| Prisma enums | 41 |
| Migration directories | 78 (plus `migration_lock.toml`) |
| Last migration | `00000000000077_notification_recipient_and_read_state` |

The counts match the inventory reported for this phase. No local change was
discarded or overwritten. This audit added documentation only.

Targeted evidence executed during this audit (non-destructive, disposable
database):

| Suite | Result |
| --- | --- |
| `unit/campaigns.test.ts` + `unit/campaign-media.test.ts` | 2 suites, 26 tests passed |
| `postgres/campaigns.postgres.test.ts` (isolated database) | 1 suite, 4 tests passed |

These results prove the current legacy campaign behavior still passes. They do
**not** prove tenant isolation: none of those tests contains a second tenant.

## 2. Domain inventory

### 2.1 Prisma models and physical tables

| Prisma model | PostgreSQL table | Role in this domain |
| --- | --- | --- |
| `Campaign` | `campaigns` | Campaign header, frozen template snapshot, line snapshot, creator, idempotency key |
| `CampaignRecipient` | `campaign_recipients` | One send intent per campaign/phone, with dispatch and delivery state |
| `CampaignAttachment` | `campaign_attachments` | Uploaded campaign media; optionally claimed by one campaign |
| `ManagedTemplate` | `managed_templates` | Local registry of provider template ids per WABA |
| `TemplateStatusEvent` | `template_status_events` | Provider template status callbacks consumed by the SSE stream |
| `CommunicationLine` | `communication_lines` | Provider credentials, phone number id, WABA id, optional `tenantId` |
| `Citizen` | `citizens` | Contact source for the `citizen` audience; optional `tenantId` |
| `Message` | `messages` | Chat-history projection of accepted campaign sends; optional `tenantId` |
| `MessageStatus` | `message_statuses` | Per-message status rows keyed by wamid |
| `Attachment` | `attachments` | Private template media receipt used by direct messaging; optional `tenantId` |
| `OutboxEvent` | `outbox_events` | Durable outbound intent for the tenant messaging path (not used by campaigns) |
| `RealtimeOutboxEvent` | `realtime_outbox_events` | Durable realtime fan-out derived from a conversation |
| `ConversationBulkJob` / `ConversationBulkItem` | `conversation_bulk_jobs` / `conversation_bulk_items` | Adjacent bulk-operation envelope; not a campaign feature |
| `TenantCapability` | `tenant_capabilities` | Per-tenant module availability; campaigns are **not** in the catalog |

No campaign-specific table exists for audiences, segments, tags, exclusions,
schedules, template variables, retries, events or audit. Audiences are an
in-memory request shape and recipients are persisted per send.

### 2.2 Enums

| Enum | Values | Used by |
| --- | --- | --- |
| `CampaignStatus` | `queued`, `running`, `completed`, `needs_review` | `Campaign.status` |
| `CampaignMessageStatus` | `pending`, `sent`, `delivered`, `read`, `failed` | `CampaignRecipient.status` |
| `CampaignDispatchState` | `queued`, `sending`, `accepted`, `finished`, `uncertain` | `CampaignRecipient.dispatchState` |
| `MessageStatusValue` | provider message statuses | `MessageStatus.status`, projected from campaigns |
| `OutboxEventStatus` | outbox lifecycle | `OutboxEvent.status` (not campaigns) |
| `RealtimeOutboxStatus` | realtime lifecycle | `RealtimeOutboxEvent.status` |
| `ConversationChannel` | channel kinds | `CommunicationLine.channel` |
| `TenantCapabilityKey` | `crm`, `tickets`, `messaging_*` | No campaign or template capability exists |

There is no `paused`, `cancelled`, `draft`, `scheduled` or `failed` campaign
state. The audit does not invent them.

## 3. PostgreSQL relationships

### 3.1 Existing constraints (from migrations 40, 51 and 52)

`campaigns`

- PK `id`.
- FK `created_by -> users(id)` `ON DELETE RESTRICT`.
- FK `line_id -> communication_lines(id)` `ON DELETE RESTRICT`.
- Unique `(created_by, idempotency_key)`.
- Indexes `(created_at, id)` and `(status, created_at)`.
- No FK or constraint tying `line_id` to `phone_number_id`, `template_id` or a tenant.

`campaign_recipients`

- PK `id`.
- FK `campaign_id -> campaigns(id)` `ON DELETE RESTRICT`.
- FK `citizen_id -> citizens(id)` `ON DELETE SET NULL`.
- Unique `(campaign_id, phone)`; unique `message_id`.
- Indexes `(campaign_id, status)` and `(campaign_id, dispatch_state, next_attempt_at)`.
- No FK from `message_id` to `messages`; no agreement between campaign tenant and citizen tenant.

`campaign_attachments`

- PK `id`; unique `file_id`; unique `campaign_id`.
- FK `campaign_id -> campaigns(id)` `ON DELETE RESTRICT`.
- Index `(created_by, created_at)`.
- **No FK for `created_by`, `line_id` or `template_id`.** Those values can point to
  deleted or foreign rows.

`managed_templates`

- PK `template_id` (provider template id is globally unique).
- Index `waba_id`.
- No tenant column and no FK to a line or tenant.

`template_status_events`

- PK `id` (bigint sequence); unique `dedupe_key`.
- Index `(waba_id, id)`.
- No tenant column.

### 3.2 Deletion policy

- Deleting a campaign is restricted while recipients or an attachment exist.
- Deleting a recipient is not exposed by any route.
- Deleting a citizen sets `campaign_recipients.citizen_id` to null, keeping the phone and variables.
- Deleting a line is restricted while campaigns reference it.
- Deleting a creator is restricted while campaigns reference them.
- `campaign_attachments` has no FK to the creator or line, so those deletes leave dangling text values.

## 4. Ownership classification

| Entity | Classification | Reasoning |
| --- | --- | --- |
| `Campaign` | **TENANT_SCOPED (required)** | Created for one company's line. It has no tenant column today. |
| `CampaignRecipient` | **TENANT_RELATIONAL** | Derives scope from its campaign. Recipient contact and provider message must agree with the campaign tenant. |
| `CampaignAttachment` | **TENANT_SCOPED** | Exists before a campaign and must be owned at upload. `createdBy` is not ownership. |
| `ManagedTemplate` | **TENANT_SCOPED** | The WABA belongs to a company account. Provider template id stays globally unique. |
| `TemplateStatusEvent` | **TENANT_RELATIONAL / INFRASTRUCTURE** | Provider callback; tenant derived from the verified WABA/line. Needs a historical partition. |
| `CommunicationLine` | **TENANT_SCOPED (nullable historical)** | Already has `tenantId`; nullable means historical/ambiguous. |
| `Citizen` | **TENANT_SCOPED (nullable historical)** | Already has `tenantId`; nullable historical rows must not be reused by tenants. |
| `Message` | **TENANT_SCOPED (nullable historical)** | Already has `tenantId`. |
| `MessageStatus` | **TENANT_RELATIONAL** | Derives from `Message`. |
| `Attachment` | **TENANT_SCOPED (nullable historical)** | Already has `tenantId` and an ownership trigger when linked. |
| `OutboxEvent` / `RealtimeOutboxEvent` | **INFRASTRUCTURE** | Tenant partition is explicit when the event is tenant-owned. |
| `ConversationBulkJob` / `Item` | **INFRASTRUCTURE (adjacent)** | Not campaign data; actor can belong to multiple tenants. |
| Provider identifiers (`template_id`, `waba_id`, `phone_number_id`, `wamid`) | **GLOBAL external identity** | They identify Meta objects. The local rows referencing them must still be tenant-owned. |

Resources that require an explicit `tenantId`: `Campaign`, `CampaignAttachment`,
`ManagedTemplate`, `TemplateStatusEvent` (or an equivalent derived owner).
`CampaignRecipient`, `MessageStatus` and template/media links can derive
ownership through their parent, but the database must enforce agreement with
composite FKs or triggers.

## 5. HTTP routes

All campaign and template routes are **legacy platform routes**. They use the
global JWT and the global `Permission` catalogue. None uses `TenantContext`, a
tenant capability or a scoped repository.

### 5.1 Campaign routes (`/api/v1/campaigns`)

Router middleware: `authMiddleware` + `requirePermissions('campanas_whatsapp.view')`.

| Method | Path | Extra authorization | Controller/service | Entities | Scope | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/` | view | `CampaignService.list` | `campaigns` | none; global list and count | **High** |
| POST | `/` | view + `campanas_whatsapp.create` + `plantillas.view`; citizen source also `ciudadanos.view` | `CampaignService.create` | `campaigns`, `campaign_recipients`, `campaign_attachments`, `citizens`, `communication_lines`, Meta templates | client-supplied `lineId`; no tenant | **High** |
| POST | `/media` | view + `campanas_whatsapp.create` + `plantillas.view` | `CampaignMediaService.upload` | `campaign_attachments`, `communication_lines`, Meta templates, public GCS | client-supplied `lineId`; no tenant | **High** |
| GET | `/:id` | view | `CampaignService.detail` | `campaigns`, `campaign_recipients` | UUID only; no ownership check | **High** |

No route exists for edit, delete, schedule, launch, pause, resume, cancel,
duplicate, recipients listing, statistics export or campaign export. The audit
does not list operations that are not mounted.

### 5.2 Template routes (`/api/v1/templates`)

Router middleware: `authMiddleware` + `requireAnyPermission(['plantillas.view', 'conversaciones.update'])`.

| Method | Path | Extra authorization | Service | Entities | Risk |
| --- | --- | --- | --- | --- | --- |
| GET | `/lines` | any of the two | `TemplateManagementService.lines` | all active WhatsApp `communication_lines` | **High** (cross-company metadata) |
| GET | `/stream` | any of the two | `config` + `TemplateStatusService.since` | line/WABA, `template_status_events` | Medium |
| POST | `/:lineId/samples` | `plantillas.create` or `plantillas.update` (any) | `uploadSample` | line credentials, Meta upload | **High** (credential use) |
| GET | `/:lineId` | any of the two | `list` | line credentials, Meta templates, `managed_templates` | **High** |
| POST | `/:lineId` | `plantillas.create` | `create` | line credentials, Meta, `managed_templates` | **High** |
| POST | `/:lineId/:templateId` | `plantillas.update` | `edit` | same | **High** |
| DELETE | `/:lineId?name=` | `plantillas.delete` | `remove` | same | **High** |
| GET | `/:lineId/:templateId/analytics` | any of the two | `analytics` | same | Medium |

`plantillas.view` and `conversaciones.update` are alternative entry tickets.
A user who can update conversations but has no template permission can still
enumerate lines and read templates.

### 5.3 Other mounted surfaces

- `POST /api/v1/webhook` (Meta HMAC): feeds `TemplateStatusService` and
  `CampaignStatusService` before the ordinary inbound pipeline.
- `POST /tasks/process-campaign` (worker app): campaign id in the body; no
  tenant, capability or gate check.
- `GET /api/v1/campaigns` etc. are **not** mounted under `/api/v1/tenant`.

## 6. Producers

| Producer | Writes | Trigger |
| --- | --- | --- |
| `CampaignService.create` | `campaigns`, `campaign_recipients`, claims `campaign_attachments` | HTTP create |
| `CampaignMediaService.upload` | GCS object, `campaign_attachments` | HTTP media |
| `CampaignWorkerService.processBatch` | recipient claim/attempt/dispatch, `campaigns.status`, `messages`, `message_statuses`, conversations, tickets, realtime | task route or poller |
| `CampaignStatusService.ingest` | recipient status/timestamps/dispatch, then message sync and campaign status | Meta webhook |
| `CampaignMessageService.sync` | `messages`, `message_statuses`, conversation, ticket, realtime | worker and webhook |
| `TemplateManagementService` | `managed_templates`; external Meta templates | template HTTP |
| `TemplateStatusService.ingest` | `template_status_events` | Meta webhook |
| `BackgroundTaskReconciler` | re-dispatches queued/running/needs_review campaigns | reconciliation |
| `CloudTasksDispatcher.dispatchCampaign` | external task enqueue | create, worker, reconciler |

## 7. Consumers

| Consumer | Reads/derives | Context today |
| --- | --- | --- |
| `CampaignWorkerService.processBatch` | campaign by id, recipients, line config | No tenant. Line is read from the campaign row. |
| `CampaignWorkerService.start` | up to 10 campaigns of any tenant | Global poller. |
| `CampaignMessageService.sync` | recipient + campaign, citizen, conversation, ticket, message | Explicit **historical platform** scopes. |
| `CampaignStatusService.ingest` | campaign/recipient by phone number id + phone/callback | No line resolution and no tenant. |
| `CampaignService.list/detail` | campaigns/recipients | No scope. |
| `TemplateManagementService.list` (SSE) | `template_status_events` by WABA | No tenant. |
| Frontend `campaigns-api.ts` and campaign pages | HTTP campaign endpoints | Uses the legacy admin session. |

## 8. Audiences and segmentation

Two sources exist:

1. `citizen`: a list of citizen UUIDs (`citizenIds`, max 2000).
2. `csv`: rows plus a `phoneColumn` (max 2000 rows, max 100 columns per row).

No tag, department, filter, import file, static list, dynamic query or manual
number list exists beyond CSV.

How the audience is built:

- At campaign creation, in the request process. Recipients are persisted
  immediately in `campaign_recipients` (batches of 500).
- The audience is **not** recalculated at execution. Contact and CSV edits cannot
  change a queued send; variables are resolved and stored at creation.
- Duplicates are rejected, not deduplicated: normalized phone equality in the
  request throws `Hay teléfonos duplicados en la audiencia`; the DB also has
  unique `(campaign_id, phone)`.
- Citizen eligibility is `consentGiven = true` and `phone != null`. The query is
  `citizen.findMany({ where: { id: { in: ids }, consentGiven: true, phone: { not: null } } })`
  with **no tenant filter**.
- CSV phones are accepted with no consent, opt-out or exclusion check; the
  client only asserts `consentConfirmed: true`.
- If a contact changes after scheduling, the stored recipient row keeps the old
  phone and variables. The `citizen_id` relation can still point to an edited or
  deleted contact (`ON DELETE SET NULL` only on delete).
- Recipient ownership does not exist. A valid contact UUID is treated as enough
  to copy its phone and fields into the campaign.

Cross-tenant paths found:

- A user who can see another company's citizen UUIDs can pass them as
  `citizenIds` and receive their phone/name/email/neighborhood in the campaign
  variables and messages.
- CSV audience rows are entirely caller-supplied, so any phone can be targeted.
- `CampaignRecipient.citizenId` has no agreement with the campaign's line tenant.

## 9. Consent and exclusions

Existing mechanisms:

- `Citizen.consentGiven` / `consentAt`, filtered for the citizen audience.
- `consentConfirmed: z.literal(true)` in the campaign request; it is an
  attestation, not a verified per-recipient record.
- `consentConfirmedAt` stored on the campaign.
- Newsletter unsubscribe tokens exist for the newsletter domain, not campaigns.

Missing mechanisms (confirmed by code search):

- No opt-out, opt-in, blocklist, exclusion list, communication preference or
  campaign eligibility table.
- No per-recipient eligibility recheck before sending.
- No tenant-level or line-level exclusion.

The audit does **not** claim Meta policy or legal compliance. The current design
depends on the operator's attestation. Before any commercial enablement, a
consent/exclusion source and an eligibility check immediately before the send
must be designed.

## 10. Templates

Lifecycle today:

- Create, list, edit and delete call the Meta Graph API with the line's access
  token and WABA id (`TemplateManagementService`).
- `assertOwnership(lineId, templateId)` pages through the templates of that
  WABA and matches the provider id. It proves the template belongs to the
  **WABA**, not to the caller's company.
- Variable validation, language, approval status and components are read from
  the Meta response; the campaign stores a snapshot.
- Media samples are uploaded to Meta and returned as an opaque handle.
- `ManagedTemplate` records `(templateId, wabaId, createdAt, updatedAt)` and is
  keyed only by the provider template id.
- `TemplateStatusEvent` records provider callbacks by WABA.

Tenant relations today: none. The line is client-supplied; the WABA and
credentials come from that line. `managed_templates` and
`template_status_events` have no tenant column. A campaign can use a template of
any line the caller names, and a user can operate templates on any company's
line using that company's credentials.

A template name is **not** a global identity. The campaign payload sends
`template.name` + `language`, while the stored snapshot carries the provider id.
The provider resolves the name inside the WABA selected by the access token.

## 11. Campaign and template media

Files not linked to `Message` are the campaign attachments:

- Owner: none. `CampaignAttachment.createdBy` is the uploader and is explicitly
  not tenant ownership.
- `uploadedBy`: stored in `created_by`.
- `Attachment.tenantId`: not used. Campaign attachments are a separate table
  with no `tenantId`.
- Storage key: `campanas/<safe campaign name>/<attachment uuid>-<filename>`.
- Namespace: no tenant prefix.
- Template/campaign link: `templateId` and `lineId` are text values with no FKs;
  `campaignId` is nullable and unique.
- URL: the bucket is the public bucket (default `voz_ciudadana_public`) and both
  `url` and `viewUrl` are public object URLs. There is no signed URL and no
  download authorization.
- Reuse: creation only checks `createdBy`, `lineId`, `templateId` and
  `campaignId = null`. A user with memberships in two companies can reuse the
  same file while operating either company because no tenant is checked.
- Deletion: no endpoint. Unclaimed attachments and public objects persist.
- Historical files: no tenant evidence.

Blocked media categories: the campaign path supports IMAGE (JPEG/PNG), VIDEO
(MP4) and DOCUMENT (PDF) according to the template header. Stickers, audio,
location and other types are not supported. Only one file per attachment is
accepted.

The messaging guarantees are **not** reused from `Attachment`. Messaging keeps
media private and tenant-owned; campaigns use a public bucket and an unowned
row.

Residual in the adjacent messaging path: `MessageService.sendTemplate` looks up
an unbound `Attachment` by `{ id, uploadedBy, messageId: null }` without a
tenant predicate, and `uploadTemplateMedia` derives the attachment tenant from a
client-supplied `lineId`. The Attachment ownership trigger only runs when the
row is linked to a tenant-owned message or citizen. This is a cross-tenant media
reuse dependency for Phase 2.6D.

## 12. CommunicationLine and credentials

- The campaign stores `lineId` and a snapshot `phoneNumberId` at creation.
- The line is resolved at execution with
  `WhatsAppLineConfigResolver.resolve({ lineId, allowDefault: false })`.
- `allowDefault: false` prevents a global default line fallback. The worker then
  checks `config.phoneNumberId === campaign.phoneNumberId` and fails the batch
  otherwise.
- The resolver returns no `tenantId` and the line cache does not select it.
  Campaign code cannot validate ownership even in principle.
- The worker does **not** set `bypassCache`, so a deactivated line or rotated
  credential can be served from cache for the TTL (default 60 s). Tenant send,
  media download and HMAC verification do bypass it.
- The line cannot be changed through an HTTP route (there is no edit route).
  It can change only by direct DB mutation.
- If the line is disabled, the resolver throws (`isActive === false`) once the
  cache is fresh/bypassed. The batch stays pending and is retried later.
- During credential rotation the old cached token may be used until expiry.
- If commercial availability changes (tenant suspended or capability off),
  campaigns do not observe it: there is no tenant check.
- Historical/global fallback: none for the line itself (`allowDefault: false`),
  but a line with `tenantId = null` is a historical line and is usable.

## 13. State machine

Campaign (`campaigns.status`):

```
queued ──► running ──► completed
              │           ▲
              └► needs_review
```

`refreshStatus` computes in one SQL statement: `running` if any recipient is
`queued`/`sending`; else `needs_review` if any is `uncertain`; else `completed`.
There is no cancellation, pause, resume or failure state, and no transition
constraint in the database.

Recipient:

```
dispatch: queued ─► sending ─► accepted ─► finished
                        └────► uncertain
status:   pending ─► sent ─► delivered ─► read
                        └────► failed
```

Retries return a throttled recipient from `sending` to `queued` with a later
`next_attempt_at` (max 5 attempts). `uncertain` is terminal for automatic
processing. `CampaignStatusService` guards status regressions with
`allowedPreviousStatuses`, but `dispatchState` has no equivalent transition
constraint.

## 14. Scheduling and lifecycle

- There is no user-facing scheduling endpoint. A campaign is created as
  `queued` and dispatched immediately.
- Internal scheduling exists only for retries: `next_attempt_at` plus Cloud
  Tasks `scheduleTime`.
- Timezone: no campaign timezone is stored; all timestamps are UTC (`timestamptz`).
- Concurrency: per-recipient atomic claim; two workers can process the same
  campaign safely at recipient level. Campaign status updates are idempotent.
- Duplicate scheduling: multiple task enqueues are possible; the recipient claim
  absorbs them.
- Simultaneous execution: one batch per task, but the poller and task route can
  overlap; the claim is the guard.
- Cancellation during processing: not implemented. There is no way to cancel a
  campaign or stop already queued recipients.
- Recovery after interruption: a `sending` recipient older than 120 s is moved
  to `uncertain` with `STALE_SEND_REVIEW_REQUIRED`; it is never resent.
- Tenant suspension / capability disabled: not checked by any campaign path.
- Actor revocation: `createdBy` is never revalidated. Deactivating the creator or
  their membership does not stop a campaign.

The distinction between committed work and external requests already started:
the provider call is not represented by a durable fence token in the campaign
table. `lockedAt` plus `dispatchState` approximate it. If the process dies after
Meta accepted the message but before `messageId`/`acceptedAt` is persisted, the
row becomes `uncertain`; the provider may have sent it. That is honest: no
exactly-once claim, and a cancel operation could never undo an accepted send.

## 15. Workers and asynchronous processing

| Job | Producer | Payload | Persisted ownership | Context today | Retries / lease | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| `/tasks/process-campaign` | `dispatchCampaign` (HTTP create, worker, reconciler) | `{ id }` only | campaign row has no tenant | none; line from campaign | Cloud Tasks; in-worker throttle retries max 5; stale lease 120 s | **High** |
| `CampaignWorkerService.start` poller | worker boot | campaign ids | none | global | 1 s loop, up to 10 campaigns | **High** (fairness) |
| Webhook campaign status | Meta | full signed payload | phone number id in payload | no tenant; no line resolution | Meta retry on 500 | Medium |
| Template status SSE | template webhook | WABA + event rows | WABA only | none | client reconnect | Medium |
| Durable message projection | worker/webhook | recipient id | historical scopes | historical | advisory lock per recipient | **High** |

No worker in this domain can rebuild a verifiable tenant context from the
database today, because the campaign row has no owner column and the line tenant
is not loaded by the resolver. `tenantId` in a future payload must never be the
source of truth.

Consumers that will need cross-cutting adaptation in Phase 2.7 (or earlier in
2.6F/2.6G): campaign worker, campaign status webhook, campaign message
projection, template status stream, bulk actions (adjacent), exports and
analytics.

## 16. Send paths and Outbox

Campaigns do **not** use `OutboxEvent`, `TenantOutboundMessagingService` or the
tenant outbox worker. The path is:

1. `CampaignService.create` commits campaign + recipients + attachment claim.
2. Dispatcher enqueues `/tasks/process-campaign`.
3. `CampaignWorkerService.processBatch` claims recipients and calls Meta
   directly with `fetch(config.messagesUrl, ...)`.
4. On success it stores the wamid on the recipient.
5. `CampaignMessageService.sync` projects a `Message`, conversation, ticket,
   status rows and realtime events under historical scopes.

Existing guarantees that could be reused or adapted:

- Durable Outbox intent with owner columns and composite FKs.
- Correlation id and idempotency key per event.
- Atomic claim + lease + attempt token fencing.
- Bounded retries and terminal `uncertain` quarantine.
- Line-scoped credential resolution without default/historical fallback.
- Server-side global gate and per-tenant capability.

A parallel mechanism is not justified without explaining why the campaign
provider call cannot be represented as an outbox intent. The campaign table
already acts as a durable queue, but it lacks the tenant owner, attempt fence
token and revalidation that the outbox has.

Duplicate windows:

- Claim is atomic; `uncertain` is never requeued automatically, so a crash does
  not normally produce an automatic duplicate.
- A manual operator could requeue rows by SQL; no endpoint exists.
- The 120 s stale threshold can mark a genuinely in-flight row as uncertain
  (no duplicate, but a lost status).
- There is no campaign-level exactly-once claim. Delivery is at-most-once per
  claimed recipient in the normal path, with an uncertain external outcome.

## 17. Campaign idempotency

Existing evidence:

- Campaign intent: unique `(createdBy, idempotencyKey)` plus `requestHash`.
  Replay with the same hash returns the stored id; a different hash is a conflict.
- Recipient intent: unique `(campaignId, phone)`.
- Message projection: unique `Message.idempotencyKey = campaign:<recipientId>`,
  serialized by an advisory lock.
- Provider message: unique `campaign_recipients.messageId`.
- Claim: conditional `updateMany` on `(id, dispatchState = queued,
  nextAttemptAt <= now)`.

Gaps:

- The intent key is per creator, not per tenant. The same dual-tenant user and
  key in another tenant returns the campaign of the first tenant.
- `messageId` is not linked to `Message` or to the line; correlation depends on
  phone + phone number id.
- No attempt token fences post-HTTP writes; the `dispatchState = sending`
  predicate is the only fence.
- No reconciliation job compares provider truth with recipient state.
- There is no distinction between deliberately repeating a campaign (no
  duplicate endpoint), retrying a failed intent (no endpoint), resuming a
  campaign (no endpoint) and recovering a worker (stale → uncertain → manual).

The target design must keep a stable intent identity `(tenant, campaign,
recipient)` and never auto-resend when the external result is unknown.

## 18. Operational limits

| Mechanism | Current value | Scope |
| --- | --- | --- |
| `CAMPAIGN_MESSAGES_PER_SECOND` | env, integer 1–80, default 5 | global process setting |
| Distributed limiter | `PostgresRateLimiter.increment('campaign-send', phoneNumberId, 1)` | per line per second, shared across instances |
| Batch size | 25 recipients | per task |
| Concurrency | 5 sends | per batch |
| Max throttle attempts | 5 | per recipient |
| Retry backoff | `min(300 s, 1 s * 2^attempt) + jitter`, or `Retry-After` | per recipient |
| Campaigns per poll | 10, oldest `updatedAt` first | global |
| Max recipients | 2000 | per campaign |
| JSON body limit | 8 MB for campaigns; 17 MB media | global route |
| Quotas / backpressure / circuit breaker | none | — |

There is no per-tenant, per-campaign or per-membership limit. One company with
many campaigns or lines can occupy the shared worker and database. Rate limits
are technical only; no commercial plan or quota is defined here.

## 19. Delivery states

- Provider acceptance: HTTP 2xx with `messages[0].id`. Stored as
  `messageId`, `dispatchState = accepted`, `acceptedAt`.
- Sent/delivered/read/failed: webhook statuses update the recipient `status`,
  `sentAt`/`deliveredAt`/`readAt`/`failedAt` and `dispatchState` (`accepted` for
  positive states, `finished` for failed). Then `CampaignMessageService.sync`
  projects into `MessageStatus`.
- Uncertain: transport error, 5xx, 2xx without a message id, or a stale send.
  Stored as `uncertain` with an error code; never resent automatically.
- Relations: `campaign_recipients.message_id` (wamid) ↔
  `messages.external_message_id` ↔ `message_statuses.wamid`. There is no FK.
- A webhook can update a campaign only if `campaign.phone_number_id` equals the
  payload phone number id and the recipient phone or callback matches. The
  campaign's `line_id` is never compared with the resolved webhook line, and the
  campaign path resolves no tenant.
- Campaign status and individual recipient status are separate. `accepted` is
  not `delivered`; the worker test explicitly asserts that an HTTP 2xx does not
  claim delivery.

Cross-company update via a webhook is a **potential** risk, not reproduced: it
requires a campaign whose stored `phone_number_id` does not match its line, or a
shared phone number id (prevented by the line unique index). A signed webhook
cannot be forged without the line app secret.

## 20. Statistics and realtime

- Statistics: `CampaignService.detail` computes counts by recipient status,
  dispatch state, delivered/sent totals and uncertain count. Source of truth is
  `campaign_recipients`. No cache. No export endpoint exists.
- Ownership of statistics: none; the query is by campaign UUID only.
- Realtime: there are no campaign-specific events or rooms. Campaign message
  projection emits `message.created` / `conversation.updated` through the
  conversation-derived realtime notifier. For historical conversations this can
  reach the platform admin room; for tenant conversations it would use the
  tenant messaging room.
- Template SSE is a separate WABA-scoped stream, not a campaign room.
- No indirect leak was found beyond the list/detail counts and the global
  campaign list. Reusing ticket or messaging rooms for campaigns is not
  recommended.

## 21. Permissions and capabilities

Existing permissions (global catalogue, seeded, not tenant-assignable):

- `campanas_whatsapp.view|create|update|delete`
- `plantillas.view|create|update|delete`
- `ciudadanos.view` (citizen audience)
- `conversaciones.update` (alternative template route access)

Tenant capability catalog: no `campaigns`, `templates` or `marketing` key.
Tenant-assignable permission slugs: none for campaigns or templates.

Candidates (not decisions):

- Capabilities: `campaigns`, optionally `templates`.
- Permissions: `tenant.campaigns.read`, `tenant.campaigns.manage`,
  `tenant.campaigns.execute`, `tenant.templates.read`,
  `tenant.templates.manage`.

Recommended separation: managing/editing a campaign is not authorization to
send externally. Execution should require an explicit execute permission, the
outbound capability, the global gate, an active tenant, an active membership and
an owned line. `templates` should be separate from `campaigns` because templates
are also used by conversational messaging; a template capability must not be the
only gate for using an approved template in a conversation.

No permission or capability was created in this audit. The Owner receives
nothing automatically.

## 22. Module dependency matrix

| Operation | CRM | Messaging | Media | Templates | Campaigns | Outbound | Realtime |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Create campaign | `tenant.crm.read` to select contacts | line ownership | — | `templates.read` to list/validate | `campaigns.manage` + capability | not yet (no send) | — |
| Select contacts | `tenant.crm.read` + `crm` capability | — | — | — | `campaigns.manage` | — | — |
| Read templates | — | line ownership | — | `templates.read` + capability | `campaigns.read` for campaign context | — | — |
| Attach media | — | line ownership | private media ownership + signed URL | template compatibility | `campaigns.manage` | — | — |
| Schedule | — | line active | — | snapshot valid | `campaigns.manage` | gate for later execution | — |
| Execute | contact snapshot | line active | media available | snapshot valid | `campaigns.execute` | `messaging_outbound` capability + global gate + `tenant.messaging.send` | — |
| Pause/resume | — | — | — | — | `campaigns.execute` | gate rechecked before send | — |
| Cancel | — | — | — | — | `campaigns.execute` | can stop pending, not accepted sends | — |
| Read results | contact read for details | line read for delivery | media read | template read | `campaigns.read` | — | `campaigns.read` for campaign room |

Actor authorization, commercial availability and internal operation
authorization are distinct: a tenant permission never substitutes the global
outbound gate, and a verified tenant context never widens a user's permissions.

## 23. Historical compatibility

- `campaigns` has no tenant column. Historical rows cannot be assigned from `createdBy` alone because a user can belong to multiple companies.
- Strong possible source: `campaign.line_id → communication_lines.tenant_id`, but only when the line has a tenant and the campaign's `phone_number_id` matches the line.
- Ambiguous sources: creator, phone, name, email, template id, attachment uploader. None is sufficient.
- `campaign_recipients.citizen_id → citizens.tenant_id` is supporting evidence, not a campaign owner by itself.
- `managed_templates.waba_id` can be matched to lines with that WABA; if two tenants share a WABA, it is ambiguous.
- Historical rows with `tenant_id = NULL` must remain platform-historical and invisible to tenant routes.

A read-only diagnostic can report, per campaign: line tenant, creator memberships, distinct citizen tenants, WABA tenants, attachment uploader memberships and conflicts. No backfill was executed.

## 24. Confirmed defects

Severity reflects the impact once any tenant-owned campaign data exists; some
paths are currently reachable only by global platform users.

| ID | Severity | File / function | Preconditions | Impact | Evidence | Recommended correction |
| --- | --- | --- | --- | --- | --- | --- |
| C-01 | **High** | `campaign.service.ts` `list`, `detail` | Any caller with `campanas_whatsapp.view` | Every company's campaigns, purposes, totals, recipient phones and statuses are listed/readable by UUID | `findMany`/`count` with no filter; `findUnique({ where: { id } })` | Mandatory campaign scope derived from `TenantContext`; no UUID read without ownership; historical only via explicit scope |
| C-02 | **High** | `campaign.service.ts` `create`; `template-management.service.ts` `config` | Caller knows a line UUID (also enumerable) | Campaign created against another company's line; worker later uses that company's credentials | `resolve({ lineId, allowDefault:false })` with no tenant check | Require tenant context; line must belong to tenant; template WABA must belong to same tenant |
| C-03 | **High** | `campaign.service.ts` `create` citizen branch | Caller knows citizen UUIDs and has citizen view | Copies another company's phone/name/email/neighborhood into recipients and sends to them | `citizen.findMany({ id: { in }, consentGiven: true })` with no tenant filter | Scope to tenant; reject any id outside it; never fall back to global |
| C-04 | **High** | `campaign-media.service.ts` `upload` | Caller has campaign create + template view | Public unauthenticated media; no tenant owner; cross-company reuse by the same uploader | Public bucket `voz_ciudadana_public`; folder `campanas/...`; no tenant in `campaign_attachments` | Tenant context; private bucket; tenant-prefixed key; `tenant_id` + composite FKs; signed URLs |
| C-05 | **High** | `campaign-worker.service.ts` `processBatch`, `start` | Any queued campaign | External sends without tenant capability, global gate, tenant status, membership or actor revalidation; shared worker starvation | No `TENANT_OUTBOUND_MESSAGING_ENABLED` or capability check; global poller | Rebuild tenant from rows; enforce gate + capability + tenant status + line active; scoped claim |
| C-06 | **High** | `campaign-message.service.ts` `sync` | A recipient with a tenant-owned citizen or line | Tenant campaign content is projected into historical/global conversation, ticket and message, or silently dropped | Explicit `historicalPlatform*Scope`; `citizen.findFirst({ id, tenantId: null })` | Derive tenant from campaign/line; use tenant scopes; fail closed if ownership is ambiguous |
| C-07 | Medium | `campaign-worker.service.ts` `send` | A deactivated line or rotated credential | Up to the line-cache TTL, sends with stale credentials | `resolve` without `bypassCache` | `bypassCache: true` and line-active recheck before the provider call |
| C-08 | Medium | `campaign-status.service.ts` `ingest` | Campaign snapshot phone id differs from its line, or provider callback mismatch | Delivery status can be applied to the wrong campaign/recipient; no tenant check | Matches `campaign: { phoneNumberId }` and phone/callback; never compares `lineId` | Resolve line, derive tenant, join campaign by line + tenant, validate recipient |
| C-09 | Medium | `campaign_attachments` schema (migration 51) | Any write | Orphan/dangling creator, line and template references; no tenant agreement possible | Only `campaign_id` FK exists | Add FKs and tenant/composite constraints in 2.6B |
| C-10 | Medium | `campaign.service.ts` idempotency | Same user and key across two tenants | Returns another tenant's campaign metadata or a misleading conflict | Unique `(createdBy, idempotencyKey)` | Tenant-scoped idempotency unique index |
| C-11 | Medium | `templates.routes.ts`; `template-management.service.ts` `lines`, `config` | `plantillas.view` **or** `conversaciones.update` | Cross-company line metadata; template list/create/edit/delete and sample upload using another company's token | No tenant filter on `communicationLine.findMany`; client line id | Tenant context; line ownership; per-route permissions |
| C-12 | Medium | `templates.routes.ts` `/stream`; `template-status.service.ts` `since` | Caller knows a line UUID | Another company's template names, ids and statuses are streamed | Query by WABA only | Derive WABA from an authorized line; tenant-owned registry |
| C-13 | Medium | `campaign_recipients.message_id` schema | Webhook correlation | Provider id, Message and MessageStatus can diverge; no referential link | Bare varchar unique, no FK | Reconcile by provider id with line/tenant checks; add an explicit mapping |
| C-14 | Medium | `campaign-worker.service.ts` limits | Multiple tenants | One tenant can monopolize the shared poller/DB; no per-tenant fairness | Global poll of 10; per-line limiter only | Per-tenant concurrency and fair scheduling; configurable, no commercial quota |
| C-15 | Medium | `message.service.ts` `sendTemplate`, `uploadTemplateMedia` | Dual-tenant user; unbound Attachment | Reuses Tenant A media in Tenant B; attachment owner taken from client-supplied line | Lookup by `uploadedBy` + `messageId: null`; tenant from `lineId` | Enforce attachment tenant = authorized tenant; line from verified context |
| C-16 | Medium | Campaign consent/exclusion gap | CSV audience or changed contact | No opt-out or per-recipient eligibility; messages can be sent after withdrawal | No opt-out model; `consentConfirmed` attestation only | Add exclusion source and pre-send eligibility check (2.6F) |
| C-17 | Low | `campaign-worker.service.ts` dispatch | Process death after provider acceptance | Status can be lost as `uncertain`; no automatic duplicate, but no reconciliation | `lockedAt`/`dispatchState` without attempt token | Reuse outbox attempt fence or add token + reconciliation |

## 25. Potential risks (not reproduced)

| ID | Risk | Why it is not confirmed | Needed evidence |
| --- | --- | --- | --- |
| P-01 | Meta delivery status of line A applied to a campaign of company B | Requires inconsistent `campaigns.phone_number_id` or shared phone id; line unique index prevents the latter | Two-tenant PostgreSQL fixture with a changed line number |
| P-02 | Public campaign media URL guessed by a third party | Object name contains a UUID and a sanitized name; bucket is public | Bucket policy review and URL enumeration test |
| P-03 | WABA shared by two companies leads to template cross-visibility | No WABA-tenant model exists; sharing is not represented | Product/account evidence |
| P-04 | Same template name resolves to a different template after credential rotation | Requires the same phone number id under a different WABA, normally impossible | Provider account evidence |
| P-05 | Realtime leak of campaign messages through a historical conversation | Depends on the historical projection path and the platform room policy | Two-tenant realtime test after 2.6G |
| P-006 | Rate-limit counter growth / DB pressure from many campaigns | Not measured | Load test |

## 26. Evidence gaps

- No two-tenant campaign fixtures exist in the repository.
- No Meta sandbox account or real credentials were used (prohibited here).
- GCS behavior was inspected in code, not against a real bucket.
- Pub/Sub distributed fan-out was not exercised.
- Independent security review remains unavailable.
- Historical production data was not accessed.

## 27. Conclusion

The commercial WhatsApp campaign feature is functional and tested as a single
shared workspace. It has **no tenant ownership** in any of its tables, routes,
workers or media. The line and the citizen are the only indirect ownership
signals, and both are currently selected from caller input. The template and
media paths are equally global.

The domain must not be enabled for tenants. The safe sequence is: data
ownership and constraints first, then scoped repositories and audiences, then
templates/media/lines, then HTTP authorization, then workers and outbox
idempotency, then delivery status/analytics/realtime, then verification.

## 28. Phase 2.6B implementation update

Status: **ownership and containment implemented; campaigns still disabled for
tenants.** Migration `00000000000078_campaign_tenant_ownership` is additive and
assigns no owner. `TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`.

Implemented (details in [CAMPAIGN_DATA_OWNERSHIP.md](CAMPAIGN_DATA_OWNERSHIP.md)):

- `campaigns.tenant_id`, `campaign_attachments.tenant_id`,
  `managed_templates.tenant_id` and `template_status_events.tenant_id`, all
  nullable, immutable once set, FK `RESTRICT`.
- Composite campaign/line and attachment/line/campaign FKs, plus missing
  attachment FKs to creator and line (`NOT VALID` for history).
- Triggers for campaign/line/phone agreement, recipient Citizen and wamid
  agreement, attachment agreement, WABA/registry agreement, status-event
  agreement and line identity stability.
- Partial tenant idempotency index. The global `(created_by, idempotency_key)`
  index is kept during expand, so per-tenant idempotency is **not** claimed yet.
- Legacy `/api/v1/campaigns` and `/api/v1/templates` are contained to
  historical rows. They never resolve a tenant-owned line or contact.
- Campaign worker, poller, reconciler, status webhook and message projection
  fail closed for tenant-owned campaigns.
- Campaign media refuses tenant-owned lines before touching storage.

Defect movement from §24:

| ID | 2.6B state |
| --- | --- |
| C-01, C-11, C-12 | 2.6C added scoped repositories/services (legacy route stays historical); full tenant HTTP is 2.6E/2.6D |
| C-02, C-03 | Legacy path refuses private line/contact; 2.6C scopes the private service path, HTTP is 2.6E |
| C-04, C-15 | Contained (no tenant file created); private media is 2.6D |
| C-05, C-06, C-07 | Worker/message/status paths fail closed for private campaigns; execution is 2.6F |
| C-08 | Status webhook matches historical campaigns only; full 2.6G |
| C-09 | Attachment FKs and composite agreement added |
| C-10 | 2.6C migration 79 removed the global index; tenant and historical partial indexes verified physically |
| C-13 | No FK to a UUID; wamid agreement checked when a Message projection exists |
| C-14, C-16, C-17 | Unchanged; 2.6F |

No two-tenant defect was reproduced as a live cross-company read/write; the new
PostgreSQL suite proves the database now rejects the cross-tenant combinations.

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
- The tenant campaign HTTP surface exposes only list, detail, create and private media; execution is absent.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Execution is now an explicit, durable operation: campaign creation still persists only, and the private worker revalidates ownership, actor, line, template, consent and opt-out before any provider call.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).


## Phase 2.6H update

All 17 confirmed defects and 6 potential risks were re-evaluated. Cross-tenant access and unauthorized send paths are corrected or contained. The pre-send revalidation window was tested with a barrier and a second PostgreSQL connection; three guard gaps were closed (global gate, campaigns/messaging_outbound re-read, messaging_media capability). Final record: [CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md](CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md).
