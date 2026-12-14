# Legacy route security audit

Status: **mounted-family inventory complete; tenant isolation is not complete.**
Every router mounted in `backend/src/routes/index.ts` is classified below. This
does not mean every module is tenant-isolated: families marked
`PLATFORM_HISTORICAL` or `PENDING` must not be enabled for tenant access.

## Classification legend

- `TENANT_AWARE`: derives scope from `TenantContext`; client tenant input is
  never authorization.
- `PLATFORM_ADMINISTRATIVE`: global platform roles/permissions (SUPER_ADMIN or
  panel roles). Not reachable with a tenant-scoped role alone.
- `PLATFORM_HISTORICAL`: legacy platform session guard; operates on historical
  unassigned rows or platform-wide data.
- `PUBLIC` / `INFRASTRUCTURE`: intentionally unauthenticated (rate-limited,
  HMAC, push auth or token-gated) or machine-to-machine.
- `PENDING`: not individually proven; tenant access stays blocked.

## Verified tenant-aware surfaces

| Route family | File | Classification | Evidence / state |
| --- | --- | --- | --- |
| Tenant messaging | `tenant-messaging.routes.ts` | TENANT_AWARE | JWT + `TenantContext` + RBAC + capability; PostgreSQL suites |
| Tenant context | `tenant-context.routes.ts` | TENANT_AWARE | Resolves membership/tenant from PostgreSQL; no client tenant trust |
| Tenant CRM | `tenant-crm.routes.ts` | TENANT_AWARE | JWT + `TenantContext` + `tenant.crm.read/write` + `crm` capability; PostgreSQL suite |
| Tenant tickets | `tenant-tickets.routes.ts` | TENANT_AWARE | JWT + `TenantContext` + `tenant.tickets.read/manage` + `tickets` capability; `tenant-tickets-http` (39) |
| Tenants / Owner | `tenants.routes.ts` | MIXED | Public registration, Owner context, `SUPER_ADMIN` admin; capability admin audited |
| Webhook | `webhook.routes.ts` | PUBLIC/INFRASTRUCTURE | HMAC per line; tenant derived from the resolved line |
| Auth | `auth.routes.ts` | MIXED | Public login/refresh/reset + tenant-context endpoints |
| Public | `public.routes.ts` | PUBLIC | Intentionally unauthenticated, rate-limited |

## CRM-related legacy routes (Phase 2.3.2)

Every legacy CRM family is `PLATFORM_HISTORICAL`: `authMiddleware` +
`requirePanelRole()` + a global platform permission. They resolve the
historical unassigned-row `CrmRepositoryScope`; they never read a
`TenantContext` and never accept a tenant UUID as authorization. Tenant access
to these routes must stay blocked (no tenant role grants these global
permissions, and Owners receive no global `UserRole`).

| Method | Path | Permission | Service / repository | Entity | Scope | Classification | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/citizens` | `ciudadanos.view` | `CitizensService` / `CitizenRepository` | Citizen | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| POST | `/api/v1/citizens` | `ciudadanos.create` | same | Citizen | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| GET | `/api/v1/citizens/:id` | `ciudadanos.view` | same | Citizen | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| PATCH | `/api/v1/citizens/:id` | `ciudadanos.update` | same | Citizen | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| DELETE | `/api/v1/citizens/:id` | `ciudadanos.delete` | same | Citizen | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| POST/DELETE | `/api/v1/citizens/:id/tags/:tagId` | `ciudadanos.update` | same | CitizenTag | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| POST | `/api/v1/citizens/tags/bulk` | `ciudadanos.update` | same | CitizenTag | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| GET | `/api/v1/citizens/:id/profile` | `ciudadanos.view` | same | Citizen + conversations | historical | PLATFORM_HISTORICAL | Indirect conversation consumer; blocked for tenants |
| GET | `/api/v1/citizens/:id/tickets` | `ciudadanos.view` | `TicketService` | Ticket | historical | PLATFORM_HISTORICAL | Ticket module not isolated; blocked for tenants |
| GET | `/api/v1/admin/tags` | `etiquetas.view` | `TagsService` / `TagRepository` | Tag | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| POST | `/api/v1/admin/tags` | `etiquetas.create` | same | Tag | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| PATCH/DELETE | `/api/v1/admin/tags/:id` | `etiquetas.update/delete` | same | Tag | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| GET | `/api/v1/admin/departments` | `departamentos.view` | `DepartmentsService` / `DepartmentRepository` | Department | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| GET | `/api/v1/admin/departments/:slug/availability` | `departamentos.view` | same | Department + schedule | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| POST/PATCH/DELETE | `/api/v1/admin/departments[/:id]` | `departamentos.*` | same | Department + schedules/exceptions | historical | PLATFORM_HISTORICAL | Audited, unchanged |
| GET | `/api/v1/admin/neighborhoods` | `barrios.view` | `NeighborhoodsService` / `NeighborhoodRepository` | Neighborhood (global catalog) | n/a | PLATFORM_HISTORICAL | Shared catalog; no tenant ownership |
| POST/PATCH/DELETE | `/api/v1/admin/neighborhoods[/:id]` | `barrios.*` | same | Neighborhood | n/a | PLATFORM_HISTORICAL | Global catalog mutations stay platform-only |

Indirect CRM consumers (exports, analytics, bulk actions, AI tools, campaigns,
tickets) remain blocked for tenant-owned data.

## Mounted router inventory and endpoint families

Source of truth: `backend/src/routes/index.ts`.

### Platform administrative

| Mount | Router | Endpoints | Guard | Direct Prisma / raw SQL | Class | Risk / state |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/v1/tenants` | `tenants.routes.ts` | `GET /`, `POST /`, `GET/PATCH /:id`, `PATCH /:id/status`, `GET/PATCH /:id/branding`, `PUT/DELETE /:id/branding/logo`, `GET /:id/capabilities`, `PUT /:id/capabilities/:capability` | `authMiddleware` + panel role; capability admin `SUPER_ADMIN` | `TenantRepository`, `TenantBrandingRepository`, `TenantCapabilityService` | PLATFORM_ADMINISTRATIVE | Audited capability admin; no tenant data leak |
| `/api/v1/owner` | `tenants.routes.ts` | `GET /tenant` | `authMiddleware`; tenant resolved from the session user | `TenantRepository` | MIXED (tenant-aware read) | No client tenant id accepted |
| `/api/v1/admin` | `users.routes.ts` | `GET /users`, `GET /users/:id`, `POST /users`, `POST /users/invite`, `PATCH/DELETE /users/:id`, `DELETE /users/:id/delete`, `POST /users/:id/reset-password`, `DELETE /users/:id/invitations/:invitationId`, `GET /config` | `authMiddleware` + panel role + permissions | `UserRepository`, `PrismaService` | PLATFORM_ADMINISTRATIVE | Platform user administration; not a tenant surface |
| `/api/v1/admin` | `notifications.routes.ts` | `GET /notifications` | `authMiddleware` | `prisma.notification.findMany`, `$queryRaw clock_timestamp` | PLATFORM_ADMINISTRATIVE | Raw SQL is a clock read, not a filter |
| `/api/v1/admin` | `roles-permissions.routes.ts` | `GET /permissions`, `GET/PATCH /permissions/:id`, `GET /roles`, `GET /roles/:id`, `POST/PATCH/DELETE /roles`, `PUT /roles/:id/permissions`, `POST/DELETE /roles/:id/permissions/:permissionId` | `authMiddleware` + panel role | `AuthorizationRepository` | PLATFORM_ADMINISTRATIVE | Global RBAC only; tenant roles are separate |
| `/api/v1/admin/ai` | `admin-ai.routes.ts` | `GET/POST /agents`, `GET /agents/:id`, `GET /agents/:id/detail`, `PUT /agents/:id/topics`, `PATCH/DELETE /agents/:id`, `GET/POST /tools`, `GET/PATCH/DELETE /tools/:id`, `GET/POST /topics`, `GET/PATCH/DELETE /topics/:id`, `POST /topics/:id/tools`, `GET/POST /prompts`, `GET/PATCH/DELETE /prompts/:id`, `POST /prompts/:id/activate`, `GET/POST /lines`, `GET/PATCH /lines/:id`, ... | `authMiddleware` + panel role + permissions | `PrismaService` via repositories | PLATFORM_ADMINISTRATIVE | AI module not tenant-isolated; blocked for tenants |
| `/api/v1/admin` | `events.routes.ts` | `GET/POST /events`, `GET/PATCH /events/:id`, `POST /events/:id/registrations`, `POST /events/registrations/:id/check-in`, `GET /events/:id/attendance`, `PATCH /events/attendance/:id`, `POST /events/:id/close`, `GET /events/:id/stats` | `authMiddleware` + panel role + permissions | `EventRepository`, `AttendanceRepository` | PLATFORM_ADMINISTRATIVE | Event module not tenant-aware |
| `/api/v1/admin/email-test` | `email-diagnostics.routes.ts` | `GET /configuration`, `POST /connection`, `POST /send`, `POST /template`, `POST /diagnostics` | `authMiddleware` + `requirePermissions` | `EmailDiagnosticsService` | PLATFORM_ADMINISTRATIVE | Uses configured mail provider; no customer data |
| `/api/v1/admin` | `neighborhoods.routes.ts`, `tags.routes.ts`, `departments.routes.ts` | See CRM section | `authMiddleware` + panel role + permissions | CRM repositories (historical scope) | PLATFORM_HISTORICAL | Tenant access blocked |

### Legacy operational

| Mount | Router | Endpoints | Guard | Direct Prisma / raw SQL | Class | Risk / state |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/v1/citizens` | `citizens.routes.ts` | 10 endpoints (CRM section) | panel role + permissions | `CitizenRepository` | PLATFORM_HISTORICAL | Historical unassigned rows |
| `/api/v1/conversations` | `conversations.routes.ts` | `POST /bulk-action`, conversation CRUD/status/assign/transfer/read, message list/send, attachment signed-url/content | `jwtMiddleware` + panel role + permissions | `ConversationRepository`/`MessageRepository` (historical scope); raw SQL advisory locks and claim queries in processors | PLATFORM_HISTORICAL | Attachment routes verified to 404 tenant-owned files; other endpoints not tenant-aware |
| `/api/v1/messages` | `messages.routes.ts` | `POST /:id/retry`, `POST /:id/status` | `jwtMiddleware` + panel role | `MessageService` / historical `MessageRepository` | PLATFORM_HISTORICAL | No TenantContext |
| `/api/v1/handover` | `handover.routes.ts` | `POST /take`, `POST /release`, `POST /transfer` | `jwtMiddleware` + panel role | `ConversationRepository` (historical) | PLATFORM_HISTORICAL | No TenantContext |
| `/api/v1/tickets` | `tickets.routes.ts` | `GET /`, `GET /:id`, `GET /:id/messages` | `jwtMiddleware` + panel role | `TicketRepository` | PLATFORM_HISTORICAL | Ticket module not tenant-isolated |
| `/api/v1/campaigns` | `campaigns.routes.ts` | `GET /`, `POST /`, `POST /:id/...`, `GET /:id` | `authMiddleware` + panel role + permissions | campaign services/repositories | PLATFORM_HISTORICAL | Commercial WhatsApp campaigns preserved; not tenant-aware |
| `/api/v1/templates` | `templates.routes.ts` | Template list/upload/sync/status/media endpoints | `authMiddleware` + panel role + permissions | template services | PLATFORM_HISTORICAL | Not tenant-aware |
| `/api/v1/analytics` | `analytics.routes.ts` | `GET /dashboard`, `/tickets`, `/agents`, `/departments` | `jwtMiddleware` + panel role + `analytics.view` | `AnalyticsRepository` | PLATFORM_HISTORICAL | Aggregate platform data; no tenant partition |
| `/api/v1/exports` | `exports.routes.ts` | `GET /:id/download` (token-gated, mounted before session auth), `GET /feature-flag`, `GET /`, `POST /:module`, `GET /:id`, `POST /:id/download-token` | Download: single-use token + expiry. Rest: `authMiddleware` + panel role + scope `admin` | `ExportController` → `prisma.exportJob`, `ExportJobService` | PLATFORM_HISTORICAL | Download is not session-authenticated by design; token is consumed and job expired/failed is rejected. Scoped list uses `scopeAllows` |
| `/api/v1/ai-agents` | `ai-agents.routes.ts` | `GET /` | `authMiddleware` + `requireAnyPermission(conversaciones.view, tickets.view)` | `AiAgentsService` | PLATFORM_HISTORICAL | Read-only list; not tenant-aware |
| `/api/v1/system` | `system.routes.ts` | `GET /audit-logs`, `GET /inbox-events`, `GET /outbox-events`, `POST /outbox-events/:id/retry`, `POST /inbox-events/:id/reprocess` | `authMiddleware` + panel role + `requireRole(['SUPER_ADMIN'])` | `SystemService` / `SystemRepository` | PLATFORM_ADMINISTRATIVE | Platform-wide operational data; SUPER_ADMIN only |
| `/api/v1/realtime` | `realtime-telemetry.routes.ts` | `POST /telemetry` | `jwtMiddleware` | metrics only | PLATFORM_HISTORICAL | No tenant data returned |

### Tenant-aware

| Mount | Router | Endpoints | Guard | Class |
| --- | --- | --- | --- | --- |
| `/api/v1/tenant/messaging` | `tenant-messaging.routes.ts` | conversation list/get/messages, send (gated), read/status/assign/transfer, attachment content | JWT + `TenantContext` + tenant permission + capability | TENANT_AWARE |
| `/api/v1/tenant/crm` | `tenant-crm.routes.ts` | see `CRM_ISOLATION.md` | JWT + `TenantContext` + `tenant.crm.read/write` + `crm` capability | TENANT_AWARE |
| `/api/v1/auth` | `auth.routes.ts` + `tenant-context.routes.ts` | `POST /login`, `GET /activate-account/validate`, `POST /activate-account`, `POST /forgot-password`, `GET /reset-password/validate`, `POST /reset-password`, `POST /refresh`, `GET /me`, `POST /logout`, tenant list/select/context | Mixed: public auth + JWT for tenant context | MIXED |
| `/api/v1/users` | `users.routes.ts` | `GET /me`, `PATCH /me`, `GET/PUT /me/notification-preferences` | `authMiddleware` (self only) | SELF |

### Public / infrastructure

| Mount | Router | Endpoints | Guard | Class | Notes |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/public` | `public.routes.ts` | `GET /barrios`, `POST /registro-ciudadano`, `GET /eventos/semana`, `POST /eventos/:eventId/asistencia`, `POST /newsletter/subscribe`, `GET /newsletter/verify/:token`, `POST /newsletter/confirm/:token`, `POST /newsletter/unsubscribe` | Rate limiter; explicit public service methods | PUBLIC | No tenant Context; returns only public catalog/forms |
| `/api/v1/webhook` | `webhook.routes.ts` | `GET /` (verification), `POST /` (HMAC) | Meta HMAC per resolved line; raw body | PUBLIC/INFRASTRUCTURE | Tenant derived from the line, never the payload |
| `/api/v1/pubsub` | `pubsub.routes.ts` | `POST /realtime`, `POST /ai-stream` | Pub/Sub push authentication | INFRASTRUCTURE | No user context |
| `/api/v1/internal` | `multimodal-test.routes.ts` | `POST /test/audio/transcribe`, `/test/document/extract`, `/test/image/analyze`, `/test/video/process`, `POST /multimodal/test` | `authMiddleware` + internal header/role check | INFRASTRUCTURE | Test-only surface; must stay restricted |

## Raw SQL and direct Prisma findings

- Raw SQL is concentrated in durable event processing (`inbox-processor`,
  `outbox-processor`, `realtime-outbox-relay`, `background-task-reconciler`),
  transaction locks (`fsm-lock`, `message.service`, tenant outbound, inbound
  ingestion) and the batch/claim paths. These run server-side, never from client
  filters, and tenant-owned rows are resolved from persisted ownership.
- `audit.repository.ts` uses `$executeRawUnsafe` to stay agnostic to the
  generated Prisma Client. The query string is built internally from fixed
  column names; values are parameterized. Risk noted, no user input is
  interpolated.
- `webhook.controller.ts` writes `InboxEvent` directly with the resolved line
  owner. `export.controller.ts` reads `ExportJob` by the authenticated user and
  applies the scope snapshot. `notifications.controller.ts` reads
  `Notification` for the authenticated user; its raw SQL only reads the clock.

## Not done / blocked

- A per-endpoint proof (negative HTTP test) for every one of the ~150 mounted
  endpoints is not complete. Families marked `PLATFORM_HISTORICAL` or `PENDING`
  must not be enabled for tenant access.
- The dedicated legacy attachment HTTP matrix (two tenants, two attachments,
  dual-membership user) remains pending; the 404 behavior is implemented and
  unit-verified.
- Modules that are not tenant-isolated (tickets, campaigns, AI agents, exports,
  analytics) remain blocked for tenant access and must not be enabled.

## Mounted router class summary

| Family | Mount | Class |
| --- | --- | --- |
| Tenants admin | `/api/v1/tenants` | PLATFORM_ADMINISTRATIVE |
| Public tenants | `/api/v1/public/tenants` | PUBLIC |
| Owner tenants | `/api/v1/owner` | TENANT-AWARE READ |
| Auth | `/api/v1/auth` | MIXED |
| Tenant messaging | `/api/v1/tenant/messaging` | TENANT_AWARE |
| Tenant CRM | `/api/v1/tenant/crm` | TENANT_AWARE |
| Users | `/api/v1/users` | SELF |
| Admin | `/api/v1/admin` | PLATFORM_ADMINISTRATIVE / HISTORICAL |
| CRM citizens | `/api/v1/citizens` | PLATFORM_HISTORICAL |
| Conversations | `/api/v1/conversations` | PLATFORM_HISTORICAL |
| Messages | `/api/v1/messages` | PLATFORM_HISTORICAL |
| Handover | `/api/v1/handover` | PLATFORM_HISTORICAL |
| Tickets | `/api/v1/tickets` | PLATFORM_HISTORICAL (2.5B: owned tickets excluded) |
| Campaigns | `/api/v1/campaigns` | PLATFORM_HISTORICAL |
| Templates | `/api/v1/templates` | PLATFORM_HISTORICAL |
| Analytics | `/api/v1/analytics` | PLATFORM_HISTORICAL |
| Exports | `/api/v1/exports` | PLATFORM_HISTORICAL (token-gated download) |
| AI agents | `/api/v1/ai-agents`, `/api/v1/admin/ai` | PLATFORM_HISTORICAL |
| Internal | `/api/v1/internal` | INFRASTRUCTURE |
| Public | `/api/v1/public` | PUBLIC |
| Realtime telemetry | `/api/v1/realtime` | PLATFORM_HISTORICAL |
| System | `/api/v1/system` | PLATFORM_ADMINISTRATIVE |
| Webhook | `/api/v1/webhook` | PUBLIC/INFRASTRUCTURE |
| Pub/Sub push | `/api/v1/pubsub` | INFRASTRUCTURE |

No insecure access found in the verified families was left uncorrected. This
audit does not declare Phase 2.4 route isolation complete.

## Phase 2.5B ticket containment

The ticket family remains `PLATFORM_HISTORICAL`, now enforced instead of
assumed:

- `GET /tickets`, `GET /tickets/:ticketId`, `GET /conversations/:id/tickets`
  and the per-ticket message view return only rows whose ticket, conversation
  and citizen are historical (`tenant_id IS NULL`). An owned ticket resolves as
  404 on these paths.
- `assignTicket`, `closeTicket`, `updateStatus` and by-id reads reject owned
  tickets with `TICKET_TENANT_SCOPE_REQUIRED`.
- The ticket total cache is partitioned (`historical` today), analytics counts
  only historical tickets, and the notification feed lists only historical
  notifications.
- AI tools and the bulk worker inherit the same mutation guard. The bulk worker
  is not tenant-aware; tenant-owned items remain blocked.
- This is temporary containment, not the tenant ticket API. `TicketRepositoryScope`
  is 2.5C and the tenant HTTP surface is 2.5D. No ticket route is enabled for a
  tenant.

## Phase 2.5E scope update

Assignment and department transfer are now implemented only on the tenant-aware
surface (`POST /api/v1/tenant/tickets/:ticketId/assign|transfer`). The legacy
`/tickets` router is still read-only and historical-scoped: it cannot see,
assign or transfer a tenant-owned ticket. Reopen and physical deletion remain
blocked. No legacy route gained tenant access. See
[TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md).

## Phase 2.5D scope update

`/api/v1/tenant/tickets` is now a tenant-aware surface: JWT + `TenantContext` +
`tickets` capability + `tenant.tickets.read`/`tenant.tickets.manage`. The
legacy `/tickets` router keeps its platform guard and its explicit historical
scope, so it never returns tenant-owned tickets and the new tenant permissions
do not grant access to the historical panel. Assignment, transfer, reopen,
physical deletion, tenant analytics and tenant notification delivery remain
blocked. See [TICKET_HTTP_AUTHORIZATION.md](TICKET_HTTP_AUTHORIZATION.md).

## Phase 2.5C scope update

Legacy ticket consumers no longer rely on an implicit historical default: each
construction site passes an explicit `platform-historical` scope. Tenant-aware
producers (inbound ingestion, message service) build a verified tenant scope
from the persisted owner. `/tickets`, `/conversations/:id/tickets`, analytics
and the notification feed remain platform/historical surfaces and never return
tenant-owned tickets. (The `tickets` capability was added later, in 2.5D, and
does not apply to these historical surfaces.)

## Phase 2.5F

The legacy platform notification feed (`/api/v1/admin/notifications`) is
unchanged and remains historical-only (`historicalNotificationWhere`). Tenant
ticket notifications are served exclusively by
`/api/v1/tenant/notifications`, which requires TenantContext, the `tickets`
capability and a ticket permission, and filters by recipient. No legacy route
was widened to serve tenant notifications.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Legacy ticket/message/analytics/notification surfaces remain historical-only; bulk/AI consumers stay blocked.

## Phase 2.6B update — campaign and template routes

`/api/v1/campaigns` and `/api/v1/templates` remain global-JWT legacy routes.
They are now contained to historical data:

- `GET /campaigns` and `GET /campaigns/:id` filter `campaigns.tenant_id IS NULL`.
- `POST /campaigns` and `POST /campaigns/media` refuse a tenant-owned line; a
  tenant-owned attachment or Citizen is never reused.
- `GET /templates/lines` lists historical lines only.
- Every template operation resolving a tenant-owned line is refused.
- `GET /templates/stream` reads historical events and denies a WABA shared with
  a tenant-owned line.

A UUID, WABA, phone number or idempotency key is still not authorization. 2.6C
added the scoped campaign repository/service boundary; the tenant-aware HTTP
boundary is 2.6E and was not implemented here.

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
- Legacy campaign/template routers remain platform-historical; the new tenant permissions grant no access to them and legacy routes cannot see private rows.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Historical campaign routes/workers remain historical-only. A tenant campaign is a noop for the legacy worker, poller, reconciler and status sync even with a known UUID or crafted payload.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

The legacy `CampaignStatusService` remains historical-only (`campaign.tenantId = null`). Private delivery projection is a separate tenant-scoped path; the legacy migration/refresh/poller paths were not widened.


## Phase 2.6H update

Legacy campaign/template routes, workers, poller, reconciler, webhook and
projection remain contained to historical (tenant NULL) rows. Re-verified in the
2.6H regression run (39 PostgreSQL suites, 564 tests). No new fallback to a
tenant-owned resource was found. Historical paths not covered by the global gate
remain documented above.

## Phase 2.7B update

- `/conversations/bulk-action` and `/conversations/bulk-action/:jobId` remain legacy global-panel routes. They now pass an explicit `historical` owner.
- A historical bulk job cannot enqueue or execute a private conversation; the database trigger also rejects cross-scope items.
- Private bulk jobs are invisible to the historical status endpoint and are not claimed by the worker.
- `/exports/*` remains admin-scope only (except the token-gated download). Exports are explicitly classified as platform-global and the dataset is pinned to historical citizens.
- Legacy export rows without an authorization class are not executed and their files are not served through the classified paths.

## Phase 2.7G

No legacy route was added or widened. The historical bulk consumer keeps its
legacy claim path (advisory lock, timestamp-based lease) and is not covered by
the tenant attempt-token fence; it only executes historical jobs and historical
conversations. `close_tickets` intent persistence applies to the tenant
consumer, where the durable owner exists. Export routes keep the same scope
chain; the token-gated download now refuses to emit a new signed URL when the
requesting actor is no longer authorized. No tenant was enabled.

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

---

## Phase 2.8B update

The 28 legacy `/api/v1/admin/ai` routes keep their `ai.view` + `ai.create` guard but are now
bound to the historical partition:

- Agent, topic, prompt and tool queries filter `owner_scope='platform_historical'`,
  `tenant_id NULL`; a tenant UUID returns 404.
- Line list/get/patch filter `communication_line_tenant_id NULL`; tenant lines are invisible.
- Responses are redacted DTOs (no access token, app secret, verify token, webhook secret,
  external header or credential values).
- `GET /api/v1/ai-agents` is likewise historical-only.

Private line AI binding is a separate tenant route (`PATCH /api/v1/tenant/ai/lines/:id`) with
`tenant.ai.configuration.manage`. No legacy `ai.*` permission grants that authority.
