# Ticket & customer-service domain audit (Phase 2.5A)

Status: **audit completed in 2.5A; data-ownership portion implemented in 2.5B;
scoped repositories and services implemented in 2.5C; tenant HTTP authorization,
ticket RBAC and the `tickets` capability implemented in 2.5D; assignment,
department transfer and membership revalidation implemented in 2.5E**. The
remaining checkpoints (2.5F–2.5G) are still pending. No tenant is enabled and no
commercial ticket isolation is claimed.

2.5E evidence and policy: [TICKET_ASSIGNMENT_AND_TRANSFER.md](TICKET_ASSIGNMENT_AND_TRANSFER.md).

It does not assume that earlier reports describe the effective implementation:
every claim below was checked against `backend/prisma/schema.prisma`, the
migration SQL and the listed consumers.

## 1. Scope and method

Read and cross-checked:

- `AGENTS.md` and the Engram protocol.
- `backend/prisma/schema.prisma` (all 65 models).
- The ticket, message, conversation, notification, tenant and hardening
  migrations (`00000000000015`, `42`, `43`, `50`, `58`, `59`, `60`–`73`).
- `backend/src` ticket, messaging, CRM, AI, ingress, orchestrator, realtime,
  notification, analytics and worker code.
- `docs/saas/multi-tenancy/` (ADR-001, ADR-002, TABLE_CLASSIFICATION,
  CRM_ISOLATION, MESSAGING_ISOLATION_PHASE_2.4, SECURITY_MATRIX,
  OUTBOUND_MESSAGING_ISOLATION, REALTIME_ISOLATION, MEDIA_ISOLATION).
- `odd/tasks/multi-tenancy-phase-2.md`.

No real data was read. No tenant was enabled. No WhatsApp message was sent.

## 2. Executive summary

The ticket domain is **functionally mature and tenant-blind**. Tickets are
created and closed by inbound ingestion, the AI orchestrator, AI tools,
conversation lifecycle code and a bulk worker; they are listed and read by two
legacy HTTP surfaces. None of those paths carries a tenant owner into the
`Ticket` row, and no ticket repository enforces a tenant scope.

The effective database has **no tenant column and no tenant-aware constraint**
on `tickets` or `ticket_messages`. Ownership is only indirect, through
`tickets.conversation_id → conversations.conversation_tenant_id` and
`tickets.citizen_id → citizens.citizen_tenant_id`, both nullable, with no
constraint that they agree with each other.

Current exposure is contained only by the fact that the legacy ticket HTTP
routes are platform-guarded and the ticket-message repository runs with the
historical (`tenant_id IS NULL`) messaging scope. That is not isolation: the
ticket list and ticket detail endpoints read every tenant's ticket metadata.

**Recommendation:** do not enable any ticket UI or capability for a tenant until
checkpoints 2.5B–2.5G are complete. The main risk is read/act-by-UUID across
tenants, followed by cross-tenant relational integrity.

## 3. Verified inventory

### 3.1 Ticket enums (exist)

| Enum | Values | Classification |
| --- | --- | --- |
| `TicketStatus` | `OPEN`, `IN_PROGRESS`, `RESOLVED`, `CLOSED` | GLOBAL catalog |
| `TicketPriority` | `LOW`, `MEDIUM`, `HIGH`, `URGENT` | GLOBAL catalog |
| `TicketSource` | `WHATSAPP`, `WEB`, `OTHER` | GLOBAL catalog |
| `TicketActorType` | `CITIZEN`, `AGENT`, `BOT`, `SYSTEM` | GLOBAL catalog |

### 3.2 `Ticket` / `tickets`

| Column | Type | Constraint |
| --- | --- | --- |
| `id` | uuid | PK |
| `conversation_id` | uuid | NOT NULL, FK → `conversations(id)` ON DELETE CASCADE |
| `citizen_id` | uuid | NOT NULL, FK → `citizens(id)` ON DELETE CASCADE |
| `folio` | varchar(32) | NOT NULL, **global** unique `uq_tickets_folio` |
| `status` | `ticket_status` | default `OPEN` |
| `priority` | `ticket_priority` | default `MEDIUM` |
| `source` | `ticket_source` | default `WHATSAPP` |
| `title` / `description` | varchar(255) / text | nullable |
| `department_slug` | varchar(100) | nullable, **no FK** to `departments` |
| `assigned_user_id` | uuid | FK → `users(id)` ON DELETE SET NULL |
| `close_reason` / `close_summary` | varchar(50) / text | nullable |
| `escalation_reason` | varchar(500) | nullable |
| `closed_at` | timestamptz(6) | nullable |
| `created_at` / `updated_at` | timestamptz(6) | NOT NULL |

Tenant column: **none**.

Indexes and keys:

- `uq_tickets_folio` (unique, global).
- `uq_tickets_one_active_per_conversation` (partial unique on
  `conversation_id` where `status IN (OPEN, IN_PROGRESS)`). This index exists
  only in SQL; it is not representable in the Prisma schema.
- `tickets_conversation_id_status_idx`, `tickets_citizen_id_idx`,
  `tickets_assigned_user_id_idx`, `tickets_status_idx`,
  `tickets_updated_at_id_idx`, `tickets_status_updated_at_id_idx`,
  `tickets_department_slug_updated_at_id_idx`,
  `tickets_assigned_user_id_updated_at_id_idx`.

### 3.3 `TicketMessage` / `ticket_messages`

| Column | Type | Constraint |
| --- | --- | --- |
| `id` | uuid | PK |
| `ticket_id` | uuid | NOT NULL, FK → `tickets(id)` ON DELETE CASCADE |
| `message_id` | uuid | NOT NULL, FK → `messages(id)` ON DELETE CASCADE |
| `actor_type` | `ticket_actor_type` | default `CITIZEN` |
| `created_at` | timestamptz(6) | NOT NULL |

Tenant column: **none**. Unique `(ticket_id, message_id)`; indexes on both
columns. Nothing proves that the ticket and the message belong to the same
tenant or even the same conversation.

### 3.4 Adjacent models that participate in the ticket domain

| Model | Ticket-related field | Ownership today |
| --- | --- | --- |
| `Conversation` | `active_ticket_id` FK → `tickets(id)` ON DELETE SET NULL | Tenant column exists (`conversation_tenant_id`, nullable) |
| `Message` | `ticket_id` FK → `tickets(id)` ON DELETE SET NULL | Tenant column exists (`tenant_id`, nullable) |
| `Notification` | `ticket_id` uuid, **no FK** | **No tenant column**; global feed |
| `Assignment` | conversation-level only (`conversation_id`, `user_id`, `department_slug`) | Tenant column exists (nullable) |
| `Department` | referenced only by `tickets.department_slug` string | Tenant column exists (nullable), unique `(tenant_id, slug)` |
| `DepartmentSchedule*` | no direct ticket link | Tenant columns exist |
| `AiRun` / `AiToolCall` | tool payloads may contain ticket ids (JSON) | No ticket ownership column |
| `RealtimeOutboxEvent` / `OutboxEvent` | carry ticket events / ticket ids in payload | Tenant owner columns exist |

### 3.5 Entities that do **not** exist

No model exists for any of the following. They must not be assumed in the
isolation design:

- Ticket category / type catalog.
- SLA policy, SLA clock, breach rows (SLA is only an in-memory 10-minute
  heuristic in `AnalyticsService`).
- Ticket history / audit trail.
- Ticket transfer entity (transfers exist at conversation level).
- Ticket attachment (attachments reach tickets only through `Message`).
- Ticket automation / rules.
- Ticket-specific worker or queue.
- Ticket notification preference.
- Ticket comment (comments are `Message` rows linked through `TicketMessage`).

## 4. Entity classification

Legend: **G** global, **T** tenant-scoped, **R** tenant-relational,
**PH** platform-historical, **I** infrastructure.

| Entity | Class | Justification |
| --- | --- | --- |
| `Ticket` | **T** | It is an independently queried and mutated aggregate: HTTP list/detail by id, AI tools by id, bulk worker, analytics. Deriving ownership only through a join is not a security boundary when the row is addressable by UUID. It needs an explicit immutable `tenant_id`. |
| `TicketMessage` | **R** | It has no independent lifecycle and is always loaded through a ticket, but it has a second parent (`Message`) that can belong to another tenant. Ownership can be derived from `Ticket`; no redundant tenant column is strictly required if the database enforces ticket/message/conversation agreement. |
| `Message` (the `ticket_id` relation) | **T** | Already tenant-scoped. `ticket_id` must be constrained to a ticket of the same tenant; `ON DELETE SET NULL` must not silently detach tenant-owned messages. |
| `Conversation` (`active_ticket_id`) | **T** | Already tenant-scoped. The pointer must reference a ticket of the same tenant; clearing it is acceptable because it is a pointer, not ownership. |
| `Notification` | **R** | It is a per-tenant feed projection queried independently. Today it has no tenant column and the feed is global; it needs explicit tenant ownership (or a strictly enforced parent) and a scoped read path. |
| `Assignment` | **R** | Conversation staffing, already tenant-scoped; it is the closest existing "transfer" record and must keep validating active membership. |
| `Department` | **T** | Tenant routing configuration. `tickets.department_slug` must resolve to a department of the same tenant. |
| `DepartmentSchedule*` | **R** | Already classified in the CRM work; not duplicated here. |
| `Citizen` | **T** | Contact identity; already tenant-scoped with nullable historical partition. |
| `User` | **G** | Global identity. It never owns a ticket; `TenantMembership` authorizes assignment. |
| `TenantMembership` | **G/T relation** | Global identity-to-workspace relation; must be consulted for assignee validity. |
| `Attachment` | **T** | Already tenant-scoped. A ticket attachment is an attachment of a message; the message/ticket/attachment chain must agree. |
| `CommunicationLine` | **T** | Resolved through conversation; no direct ticket column. |
| `RealtimeOutboxEvent` | **I** | Durable transport. The tenant owner must be derived from the conversation/ticket row, never from the event payload. |
| `OutboxEvent` | **I** | Durable outbound transport; not a ticket source of truth. |
| Ticket enums | **G** | Closed value catalogs. |

`Ticket` is the only ticket-domain entity that must gain an explicit tenant
column in the first migration. `Notification` needs one because it is a
separate read surface. `TicketMessage` should not get a tenant column by
default: a trigger (and, if the column is added, a composite FK) can enforce the
invariant with less duplication.

## 5. Producers and consumers

### 5.1 Producers (create / mutate tickets)

| File / function | Operation | Context today | Risk |
| --- | --- | --- | --- |
| `services/ingress/inbound-ingestion.service.ts` (`process`) | `getOrCreateActiveTicket`, `attachMessageToTicket` inside the inbound transaction | `tenantId` is resolved from the line and persisted on the inbox event; it is **not** passed to `TicketService` | Ticket created for a tenant-owned conversation has no owner column |
| `services/orchestrator/message-orchestrator.service.ts` (steps 4b) | `getOrCreateActiveTicket`, `attachMessageToTicket` | Works from `conversationId`/`citizenId`; no tenant argument | Same; also runs outside the durable transaction (existing TODO) |
| `services/message.service.ts` (`resolveActiveTicketId`) | Attaches the active ticket to outbound messages | Conversation context only | Message can point at a ticket whose tenant is not validated |
| `services/orchestrator/conversation-state-machine.ts` + `ConversationRepository.closeActiveTickets*` | Closes active tickets when a conversation closes/restarts | Uses `MessagingRepositoryScope`; `closeActiveTicketsInTransaction` filters `conversation.tenantId` | The only tenant-aware ticket mutation today; still no ticket-level owner |
| `ai/tools/close-ticket.tool.ts` | Closes by `ticketId` or `conversationId` | `TicketService` by id; no tenant check | A tenant-configured agent can close another tenant's ticket if it knows the UUID |
| `ai/tools/assign-department-v2.tool.ts` | Sets `departmentSlug` on the active ticket | No tenant/department validation | Can reference another tenant's department slug |
| `ai/tools/escalate-to-human.tool.ts` | Sets ticket `IN_PROGRESS` | No tenant check | Same |
| `ai/tools/close-conversation.tool.ts` | Closes active ticket then conversation | No tenant check on the ticket | Same |
| `services/bulk/bulk-action-worker.service.ts` | `close_tickets`, `send_message` preconditions | Worker has no tenant context; claims all pending items | Cross-tenant mass mutation under one platform process |
| `services/tickets/ticket.service.ts` (`assignTicket`, `closeTicket`, `updateStatus`) | Generic mutations by id | No scope parameter | Cross-tenant act-by-UUID |

### 5.2 Consumers (read / expose tickets)

| Surface | File / function | Tenant filter today | Risk |
| --- | --- | --- | --- |
| `GET /api/v1/tickets` | `routes/tickets.routes.ts` → `TicketsController.list` → `TicketService.listTicketsPage` → `TicketRepository.listTicketsPage` | **None** (platform JWT + panel role + `conversaciones.view`/`tickets.view`) | Lists every tenant's tickets |
| `GET /api/v1/tickets/:ticketId` | `TicketsController.getTicket` → `TicketService.getTicketDetail` | **None** | Reads any tenant's ticket by UUID |
| `GET /api/v1/tickets/:ticketId/messages` | `TicketsController.getTicketMessages` → `MessageRepository.listByTicket` | Historical messaging scope (`tenant_id IS NULL`) | Does not leak tenant messages, but is functionally empty for tenant-owned tickets and has no ticket ownership check |
| `GET /api/v1/conversations/:id/tickets` | `TicketsController.listByConversation` → `TicketService.listByConversation` | **None** beyond conversation existence | Reads ticket history of any conversation UUID |
| `GET /api/v1/analytics/tickets` | `AnalyticsService` → `AnalyticsRepository` | **None**; global aggregation | Leaks counts, SLA and agent metrics across tenants |
| `GET /api/v1/admin/notifications` | `NotificationsController` | **None**; global feed | Leaks ticket/contact metadata from all tenants |
| Realtime subscriptions | `socket-subscribe-auth.ts` | Conversation-based, tenant-aware for tenant-owned conversations | Good pattern; ticket events ride conversation rooms |
| Notification projection | `notification-projector.service.ts` | Derives `ticketId` from events | Notification row is global |
| Realtime event builders | `message-event.builder.ts`, `ticket-event.builder.ts` | Tenant is derived later by `RealtimeNotifier` from the conversation row | Safe only while the conversation owner is correct |
| Exports | `ExportModule` = `citizens` only | n/a | No ticket export exists today; must stay blocked if added |
| Handover | `controllers/handover.controller.ts` | No ticket references | No direct impact |
| Frontend | `frontend/` | No ticket consumer found in source | API exposure is the current surface |

### 5.3 Raw SQL

No raw SQL statement in the repository targets `tickets` or `ticket_messages`.
Raw SQL exists for messaging/outbox advisory locks and provider lookups; those
paths can indirectly affect tickets only through the conversation close path
already listed.

## 6. Dependency and integrity analysis

```mermaid
erDiagram
  Tenant ||--o{ Conversation : owns
  Tenant ||--o{ Citizen : owns
  Tenant ||--o{ Department : owns
  Tenant ||--o{ TenantMembership : has
  User ||--o{ TenantMembership : joins
  Conversation ||--o{ Ticket : contains
  Citizen ||--o{ Ticket : requests
  Department ||..o{ Ticket : "slug (no FK)"
  User ||..o{ Ticket : "assigned (no membership check)"
  Ticket ||--o{ TicketMessage : links
  Message ||--o{ TicketMessage : links
  Message }o--|| Ticket : "ticket_id (SET NULL)"
  Conversation }o--|| Ticket : "active_ticket_id (SET NULL)"
  Ticket ||..o{ Notification : "ticket_id (no FK)"
```

Existing constraints are sufficient only for referential existence and
conversation-level cardinality. They are **not** sufficient for tenant
ownership:

- `tickets.conversation_id` and `tickets.citizen_id` are independent FKs; a
  ticket can point at tenant A's conversation and tenant B's citizen.
- `ticket_messages` can link tenant A's ticket to tenant B's message.
- `conversations.active_ticket_id` can point at another tenant's ticket.
- `messages.ticket_id` can point at another tenant's ticket and is cleared on
  ticket deletion.
- `tickets.assigned_user_id` has no membership validation.
- `tickets.department_slug` has no department FK.
- `notifications.ticket_id` has no FK at all.
- `tickets.folio` is globally unique.

Where stronger integrity is needed: composite FKs on
`(tenant_id, conversation_id)`, `(tenant_id, citizen_id)`,
`(tenant_id, ticket_id)`; a ticket consistency trigger; an assignee membership
trigger; a department composite FK; a tenant-scoped folio uniqueness rule; and
an immutability trigger for `tickets.tenant_id`.

## 7. Asynchronous processing

| Producer | Path | Can reuse a verified context? |
| --- | --- | --- |
| Inbound WhatsApp message | Webhook → `InboxEvent` (`tenant_id`, `communication_line_id`) → `InboundIngestionService` → ticket | **Yes.** The line tenant is verified and persisted; it must be passed to the ticket service. |
| Orchestrator / AI runtime | `MessageOrchestrator` → `TicketService` | **Yes**, if the conversation owner is loaded and passed; today it is not. |
| AI tools | `AiToolRunner` → `TicketService` | **Only if** the tool execution context carries the tenant and the tool never accepts a ticket id from arbitrary input without scoping. |
| Conversation close / restart | `ConversationStateMachine` → tenant-scoped `ConversationRepository` | **Yes** for the parent; the ticket update itself is bounded by `conversation.tenantId`. |
| Bulk actions | `ConversationBulkJob` (no tenant) → worker | **No.** The worker must stay blocked from tenant-owned tickets until it rebuilds context from the conversation and validates membership. |
| Realtime ticket events | `RealtimeNotifier` derives tenant from the conversation row | **Yes** for ownership derivation; payload is not authoritative. |
| Notifications | Projector from durable events | Ownership can be derived from the event's conversation, but the row has no owner today. |
| Outbox | Outbox worker processes messaging intents | Not a ticket producer; must never synthesize ticket ownership from payload. |

No parallel infrastructure is needed: `InboxEvent`, `OutboxEvent` and
`RealtimeOutboxEvent` already carry tenant ownership and are the right
transport. The missing link is the ticket row and the scoped service.

## 8. Threat model: confirmed vs potential

### 8.1 Confirmed defects (by code/schema inspection)

| ID | Defect | Evidence |
| --- | --- | --- |
| C1 | Cross-tenant ticket listing | `TicketRepository.buildTicketListWhere` has no tenant predicate; `GET /tickets` is platform-guarded only |
| C2 | Cross-tenant ticket read by UUID | `findTicketById` / `findTicketWithRelations` use `where: { id }` with no owner check |
| C3 | Cross-tenant ticket mutation by UUID | `assignTicket`, `closeTicket`, `updateStatus` update by id only |
| C4 | Ticket has no explicit tenant owner | Schema/migration 43; ownership only through nullable parents |
| C5 | Ticket can bridge two tenants | Independent FKs to conversation and citizen; no composite FK/trigger |
| C6 | Ticket can be assigned to a non-member | `assigned_user_id` FK to `users` only; no membership check |
| C7 | Ticket can reference another tenant's department | `department_slug` is a plain string |
| C8 | TicketMessage can bridge two tenants | Independent FKs to ticket and message |
| C9 | Message can lose its ticket link | `messages.ticket_id` ON DELETE SET NULL |
| C10 | Conversation active pointer can cross tenants | `conversations.active_ticket_id` plain FK |
| C11 | Global ticket folio uniqueness | Cross-tenant collision and existence oracle |
| C12 | Global ticket count cache | `ticket-total-cache.ts` key has no tenant; once scoping lands it would mix totals |
| C13 | Global analytics over tickets | `AnalyticsService.buildTicketWhere` has no tenant |
| C14 | Global notification feed | `Notification` has no tenant column; `/admin/notifications` has no scope |
| C15 | Bulk worker closes tickets without tenant context | `BulkActionWorker` claims all pending items |
| C16 | Ticket message view is blind to tenant messages | `MessageRepository` is constructed with `historicalPlatformMessagingScope` |
| C17 | No ticket capability or tenant ticket route | `TenantCapabilityKey` lacks `tickets`; `/tenant/*` routers have no ticket route |

### 8.2 Potential risks (not yet proven exploitable)

| ID | Risk | Why it is not confirmed |
| --- | --- | --- |
| P1 | AI agent is tricked into acting on another tenant's ticket | Requires UUID knowledge and a tenant-configured agent; the tool has no scope check, so the design gap is real but exploitation depends on the runtime prompt/tool input |
| P2 | Realtime notification leaks another tenant's ticket | Events are routed through conversation rooms; the leftover risk is the global notification feed (C14) and a 60-second membership revalidation window |
| P3 | Attachment cross-tenant reuse through a ticket | Attachments are reached through messages; the existing media isolation covers tenant-owned attachments, but the ticket/message/attachment chain is not constrained |
| P4 | Historical admin reads tenant data through "historical" scope | Only if the historical scope is ever widened from `tenant_id IS NULL`; the current contract forbids it |
| P5 | Mass export of tickets | No ticket export module exists today; adding one without scope would be a new exposure |
| P6 | Concurrent ticket creation across tenants | The partial unique index is per conversation, so cross-tenant collision is not possible; the risk is the global folio collision and cache |

## 9. Limits of this audit

- No real database was queried; the effective schema was read from the
  migration chain. A drift check against PostgreSQL is part of 2.5B.
- No independent security reviewer was available. This is a non-independent
  technical review.
- No ticket UI exists in the frontend source, so the audit covers the API and
  async surfaces.
- No tenant was enabled and no capability was granted.

## 10. Phase 2.5B implementation update

Migration `00000000000074_ticket_tenant_ownership` and the containment changes
address the data-ownership portion of the confirmed defects:

| ID | 2.5B state |
| --- | --- |
| C1, C2, C5–C11 | Contained or constrained: legacy reads are historical-only; cross-tenant writes are rejected by PostgreSQL. |
| C3 | Legacy mutations of owned tickets are blocked; scoped mutation is 2.5C. |
| C4 | `tickets.tenant_id` added (nullable historical partition, immutable). |
| C12 | Cache key includes the partition (`historical` today). |
| C13 | Analytics restricted to historical tickets. |
| C14 | Notifications persist an owner and the global feed is historical-only. |
| C15, C16, C17 | Blocked/contained; the bulk worker and tenant-aware AI remain pending (2.5F). The tenant ticket HTTP boundary is implemented in 2.5D. |

`TicketMessage` keeps derived ownership (no redundant tenant column). The full
model, constraints and evidence are in
[TICKET_DATA_OWNERSHIP.md](TICKET_DATA_OWNERSHIP.md).

## Phase 2.5F addendum

Notification production is no longer limited to conversation events. Ticket
assignment, transfer and status changes now write durable outbox events, and the
projector addresses the resulting notification to the persisted ticket assignee
after revalidating membership and ticket permission. The full producer/consumer
table and the remaining blocked consumers are in
[TICKET_NOTIFICATIONS_AND_EVENTS.md](TICKET_NOTIFICATIONS_AND_EVENTS.md).

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The 17 confirmed defects and 6 potential risks are now traced individually; P3 was confirmed as a media-authorization bypass and corrected.
