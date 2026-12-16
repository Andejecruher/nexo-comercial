# Complete Prisma model classification

Starting inventory: 60 models at `4ff5f20`; the last row adds the 61st.
**Scope below is the intended security classification, not an implemented guarantee.**
Existing constraints/indexes were read from `schema.prisma`; SQL-only indexes and
triggers must additionally be preserved from the migration chain.
Every ordinary UUID `id` primary key is omitted from the compact key column.

## Shared rules

- **G (GLOBAL)**: identity/platform/catalog data. No blanket tenant column.
- **T (TENANT_SCOPED)**: explicit tenant ID, backfill only from confirmed ownership,
  then tenant-leading indexes and same-tenant compound foreign keys.
- **R (TENANT_RELATIONAL)**: explicit tenant ID even when a parent also has one,
  because independent queries and writes must remain bounded.
- **I (INFRASTRUCTURE)**: declare global versus tenant purpose explicitly; a nullable
  tenant column without a scope discriminator is not a safe bypass.
- Family names refer to the access-surface map in [the audit](DATABASE_AUDIT.md).
- For **every T/R row**, required tests include cross-company UUID reads/writes,
  mismatched relation assignment, filtering/counts and indirect/nested access.
- For **every I row**, additionally test concurrent tenants, retries, dedupe,
  leases, suspended companies and missing context.
- For **every G row**, test that platform/global data cannot confer tenant access.

## Matrix

`U` means existing unique constraint; `K` means existing composite primary key;
`I` means existing index fields (not a proposed tenant index).
Foreign-key relations are abbreviated; the current schema remains the exhaustive
field-level definition. Migration strategies apply only after ownership validation.

| Prisma / PostgreSQL                                          | Responsibility / family                          | Scope / tenant ID                                                       | Relations                                           | Existing keys and indexes; migration and principal risk                                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User / users                                                 | Global login / Identity                          | G / no                                                                  | ownership, roles, sessions, operational actors      | U email; I email. Preserve global identity; actor references require membership validation, not user duplication                                                                                    |
| UserNotificationPreference / user_notification_preferences   | Personal preferences / Identity                  | G, mixed JSON review / not blanket                                      | User                                                | U userId; I userId. Keep identity preferences global; move tenant subscriptions into explicit tenant state rather than sharing operational JSON                                                     |
| ExportJob / export_jobs                                      | Private exports / CRM                            | T / yes                                                                 | requestedByUserId and scope snapshot, no modeled FK | I user/created, status/expiry, status/completed. Resolve confirmed requester+resource ownership; snapshot and file/token authorization can leak data                                                |
| UserInvitation / user_invitations                            | Account/invite tokens / Identity                 | G account + future R membership / explicit purpose                      | User                                                | U tokenHash; I user/status, expiry. Extend existing mechanism; never activate unrelated memberships                                                                                                 |
| PasswordReset / password_resets                              | Identity recovery / Identity                     | G / no                                                                  | User                                                | U tokenHash; I user, expiry. No workspace grant on reset                                                                                                                                            |
| Role / roles                                                 | Privilege definition / Identity                  | T plus explicit platform namespace / yes for operational                | UserRole, RolePermission                            | U name, slug; I name, slug. Expand first; later replace global uniques with tenant keys plus platform-only constraints; do not break global seed/lookups                                            |
| Permission / permissions                                     | Platform permission catalog / Identity           | G / no                                                                  | RolePermission                                      | U slug; I module, slug, active, system. Separate assignable operational permissions from platform privileges                                                                                        |
| UserRole / user_roles                                        | Current global role grants / Identity            | G platform + future R membership / explicit                             | User, Role                                          | U user/role; I user, role. Evolve existing relation using membership and same-tenant role keys; no parallel RBAC                                                                                    |
| RolePermission / role_permissions                            | Role permission grants / Identity                | R operational, explicit platform branch / yes for operational           | Role, Permission                                    | K role/permission; I role, permission. Parent role supplies confirmed scope; prevent platform permission escalation                                                                                 |
| Neighborhood / neighborhoods                                 | Geographic catalog / CRM                         | G catalog, validate custom data / no blanket                            | Citizens                                            | U matchKey/municipality; I name, matchKey trigram, postalCode, municipality/trigram, state, zone. Shared geography is not shared citizen counts or tenant customization                             |
| Citizen / citizens                                           | Contact identity in one company / CRM            | T / yes                                                                 | Neighborhood, conversations, tags, events           | U phone, voterKeyFingerprint, curpFingerprint; I those and email. Confirm owner per record; tenant-scope business uniqueness, retain existing historical fields without restoring electoral modules |
| Conversation / conversations                                 | Customer channel history / Messaging             | T / yes                                                                 | Citizen, User, Ticket, CommunicationLine            | I transferredAt, assignedUser, citizen/status, activeTicket. Resolve line/customer ownership; circular ticket links and raw SQL need compound constraints                                           |
| ConversationRead / conversation_reads                        | Per-member read cursor / Messaging               | R / yes                                                                 | User, Conversation                                  | K user/conversation; I conversation. Require member and conversation in same company                                                                                                                |
| Message / messages                                           | Message history and dispatch / Messaging         | T / yes                                                                 | Conversation, Ticket, User, Attachment              | U idempotencyKey; I conversation/time/id, direction, ticket/time/id, externalMessageId, sender, ticket. Preserve provider routing guarantees; cyclic attachment links need staged constraints       |
| Attachment / attachments                                     | Private media / Messaging                        | T / yes (derived today; explicit column pending) | Message, Citizen, User, line scope                  | U message/providerMedia; I message, citizen, mediaId, processingState/retry. Migration 67 rejects message/citizen tenant disagreement. 2.4G verifies line/message tenancy in the worker and namespaces new objects by tenant; an unbound upload still has only `uploadedBy`, so template media stays blocked |
| Tag / tags                                                   | Company labels / CRM                             | T / yes                                                                 | CitizenTag                                          | U name; I name. Scope label names per tenant after validated backfill                                                                                                                               |
| AuditLog / audit_logs                                        | Security/operation evidence / Infrastructure     | I mixed / explicit operation scope                                      | User actor; target type/id                          | I actor, action, target, createdAt. Preserve global platform audit; never infer target ownership from actor alone                                                                                   |
| CitizenTag / citizen_tags                                    | Contact labeling / CRM                           | R / yes                                                                 | Citizen, Tag, User actor                            | U citizen/tag; I citizen, tag. Both parents and assigning member must match                                                                                                                         |
| ConversationMeta / conversation_meta                         | Flow state and locks / Messaging                 | R / yes                                                                 | Conversation, CommunicationLine                     | U conversation; I flowState, lockedByUser, line, conversation/flow. Preserve existing line-sync trigger; add tenant checks, not replace it                                                          |
| MessageStatus / message_statuses                             | Delivery timeline / Messaging                    | R / yes                                                                 | Message; wamid                                      | I wamid, message. 2.4G: line resolved from the signed callback; message lookup scoped to tenant and owning line; read is terminal; no cross-line update                                                  |
| InboxEvent / inbox_events                                    | Incoming durable work / Infrastructure           | I tenant / yes                                                          | message/line references in payload                  | U wamid; I phone, time, status/time, message, phone/generation/status. Preserve necessary global provider dedupe; reject unknown lines                                                              |
| BatchWindow / batch_windows                                  | Debounce batching / Infrastructure               | I tenant / yes                                                          | phone and batch generation                          | PK phone; I readyAt/generation. Phone-only batching can merge companies; key must include tenant/line as appropriate                                                                                |
| BatchWindowClaim / batch_window_claims                       | Batch leases / Infrastructure                    | I tenant / yes                                                          | phone/generation                                    | K phone/generation; I lease/completed, phone/completed/generation. Change keys only with in-flight recovery plan                                                                                    |
| OutboxEvent / outbox_events                                  | Durable outgoing delivery / Infrastructure       | I tenant / yes (owner column + historical partition)                     | message/conversation/line/actor and payload          | U idempotencyKey per partition (partial indexes); I phone, status/retry, conversation, tenant/status/retry, tenant/message, tenant/line. Migrations 68/69 persist validated resource scope and a send-attempt fence; payload is never an authorization source |
| RealtimeOutboxEvent / realtime_outbox_events                 | Durable socket events / Infrastructure           | I tenant / yes (migration 69 owner columns)                              | conversation/line envelope                          | I status/retry, eventType, createdAt, tenant/createdAt, conversationId. Owner is derived from the conversation and immutable; a trigger rejects cross-tenant or cross-line rows; the relay validates the payload against the row |
| Notification / notifications                                 | Workspace notification feed / Messaging          | R / yes (tenant_id added in 2.5B; historical NULL) | eventId, line scope, Ticket                     | U eventId; I occurredAt, createdAt/id, tenant/occurred/id. 2.5B adds an immutable owner derived from the durable event and a composite FK to the ticket; the global feed is historical-only until 2.5F |
| WebhookEventLog / webhook_event_logs                         | Callback evidence / Infrastructure               | I mixed / known tenant or explicit unresolved quarantine                | correlation/provider payload                        | I correlationId, time, success/time. Unresolved provider callbacks must not run under a default company                                                                                             |
| Department / departments                                     | Team routing configuration / Support             | T / yes                                                                 | schedules; string slug references elsewhere         | U slug; I slug, active. Tenant slug uniqueness plus real composite relations; string joins are not integrity                                                                                        |
| DepartmentSchedule / department_schedules                    | Weekly availability / Support                    | R / yes                                                                 | Department                                          | U department/day; I department, day. Backfill through validated department                                                                                                                          |
| DepartmentScheduleInterval / department_schedule_intervals   | Working intervals / Support                      | R / yes                                                                 | DepartmentSchedule                                  | U schedule/start/end; I schedule/sort. Reject other-company schedule IDs                                                                                                                            |
| DepartmentScheduleException / department_schedule_exceptions | Availability exceptions / Support                | R / yes                                                                 | Department                                          | I department, recurrence, date ranges, recurrence windows, yearly bounds. Keep existing interval semantics                                                                                          |
| DepartmentExceptionInterval / department_exception_intervals | Exception intervals / Support                    | R / yes                                                                 | DepartmentScheduleException                         | U exception/start/end; I exception/sort. Same-company parent enforcement                                                                                                                            |
| Event / events                                               | Company events / Events                          | T / yes                                                                 | organizer User; registrations                       | U slug; I status, startsAt, visibility/status/time, visibility/time, organizer. Public slugs must explicitly resolve a tenant                                                                       |
| EventRegistration / event_registrations                      | Event attendees / Events                         | R / yes                                                                 | Event, Citizen                                      | U event/citizen; I event, citizen, status. Both parents must match                                                                                                                                  |
| EventCheckin / event_checkins                                | Attendance history / Events                      | R / yes                                                                 | Event, Registration, User actor                     | I event, registration. Registration/event/member consistency                                                                                                                                        |
| Assignment / assignments                                     | Conversation staffing / Messaging                | R / yes                                                                 | Conversation, User                                  | I conversation, user, active. Identity alone does not authorize assignment                                                                                                                          |
| CommunicationLine / communication_lines                      | Company provider credentials/channel / Messaging | T / yes                                                                 | AiAgent, legacy AiAgent relation                    | U channel/externalIdentifier; I phone, agent IDs, active/AI. Retain provider routing uniqueness; remove cross-company credential fallback only with validated replacement                           |
| AiAgent / ai_agents                                          | Company assistant / AI                           | T / yes                                                                 | lines, agent topics                                 | U slug; I active. Independent settings and credentials; never inherit another company's defaults                                                                                                    |
| AiTopic / ai_topics                                          | Company topic / AI                               | T / yes                                                                 | system AiPrompt                                     | U slug; I active, systemPrompt. Circular prompt links require two-pass migration                                                                                                                    |
| AiPrompt / ai_prompts                                        | Private prompt versions / AI                     | T / yes                                                                 | AiTopic and system topic links                      | U topic/version; I topic/active. Both cyclic parent scopes must agree                                                                                                                               |
| AiTool / ai_tools                                            | Executable company tools / AI                    | T / yes                                                                 | topic grants, calls                                 | U name; I kind/active. Tool parameters and model text cannot change authorization context                                                                                                           |
| AiTopicTool / ai_topic_tools                                 | Topic tool grants / AI                           | R / yes                                                                 | AiTopic, AiTool                                     | U topic/tool; I topic/active, tool. Same-company execution authorization                                                                                                                            |
| AiAgentTopic / ai_agent_topics                               | Agent/topic/prompt binding / AI                  | R / yes                                                                 | AiAgent, AiTopic, AiPrompt                          | U agent/topic; I agent/active, topic/active, prompt. Validate all three parents                                                                                                                     |
| AiRun / ai_runs                                              | Private execution/history / AI                   | T / yes                                                                 | conversation, citizen, line, agent, topic, prompt   | I conversation/time, line/time, agent/topic/time. Prevent cross-company retrieval, logs and tool execution                                                                                          |
| NewsletterSubscriber / newsletter_subscribers                | Current public newsletter / Marketing            | G platform newsletter until ownership proven; tenant newsletters need T | token hashes and email                              | U email; I status, confirm/unsubscribe hashes. Do not arbitrarily assign Nexo's platform audience to a company                                                                                      |
| Ticket / tickets                                             | Support case / Support                           | T / yes (tenant_id added in 2.5B; historical NULL) | Conversation, Citizen, User, Message, Department, Tenant | U folio (now per tenant + partial historical); I conversation/status, citizen, assignee, status, updated/id, compound feed filters, tenant-leading feeds. 2.5B adds composite FKs and consistency/immutability/membership triggers. Scoped repository is 2.5C          |
| TicketMessage / ticket_messages                              | Case message linkage / Support                   | R / derived from Ticket (no tenant column)       | Ticket, Message                                     | U ticket/message; I ticket, message. 2.5B trigger requires ticket/message tenant and conversation agreement                                                                                          |
| AiToolCall / ai_tool_calls                                   | Tool execution evidence / AI                     | R / yes                                                                 | AiRun, AiTool                                       | I run/time, tool, status. Enforce run/tool scope and sanitize secrets                                                                                                                               |
| RefreshSession / refresh_sessions                            | Global login session / Identity                  | G / no blanket                                                          | User                                                | U user/device/jti; I user/time, expiry. Never recover revoked membership/role through token refresh                                                                                                 |
| RateLimitCounter / rate_limit_counters                       | Abuse and provider budgets / Infrastructure      | I mixed / scope-key encoding                                            | scope, bucketKey, time                              | K scope/bucket/window; I scope/window. Global login limits remain global; tenant operation keys need explicit tenant                                                                                |
| IdentityLockout / identity_lockouts                          | Global identity lockout / Infrastructure         | I global / no                                                           | identityKey                                         | U identityKey; I lockedUntil. Keep account abuse protection independent from selected workspace                                                                                                     |
| TemplateStatusEvent / template_status_events                 | Provider template callbacks / Infrastructure     | I tenant / yes via verified WABA/line                                   | WABA and dedupe key                                 | U dedupeKey; I wabaId/id. Preserve provider identity/dedupe requirements; quarantine unknown WABA                                                                                                   |
| ManagedTemplate / managed_templates                          | Company WhatsApp template registry / Marketing   | T / yes                                                                 | WABA/provider template ID                           | PK templateId; I wabaId. Preserve provider identity uniqueness. Template approval is not company authorization                                                                                      |
| Campaign / campaigns                                         | Commercial WhatsApp dispatch / Marketing         | T / yes                                                                 | creator User, CommunicationLine                     | U creator/idempotency; I time/id, status/time. Preserve campaigns; creator may belong to multiple companies, so creator alone cannot backfill scope                                                 |
| CampaignRecipient / campaign_recipients                      | Dispatch recipients/status / Marketing           | R / yes                                                                 | Campaign, Citizen                                   | U messageId, campaign/phone; I campaign/status, dispatch/retry. Campaign, contact, provider message and retry scope must agree                                                                      |
| CampaignAttachment / campaign_attachments                    | Campaign media / Marketing                       | T/R / yes                                                               | Campaign optional, creator reference                | U fileId, campaignId; I creator/time. Unattached uploads need explicit tenant before campaign exists                                                                                                |
| ConversationBulkJob / conversation_bulk_jobs                 | Bulk operation envelope / Infrastructure         | I tenant / yes                                                          | actorId, requestKey                                 | U actor/requestKey. Persist tenant and membership scope; actor can belong to multiple companies                                                                                                     |
| ConversationBulkItem / conversation_bulk_items               | Bulk resource items / Infrastructure             | R / yes                                                                 | BulkJob, conversationId without modeled FK          | U job/conversation; I status/claimedAt. Add actual same-tenant resource FK before enabling processing                                                                                               |
| Tenant / tenants                                             | Platform company directory / Tenant              | G platform record / its ID is the scope                                 | primary User owner, Branding, memberships           | U slug; I status, createdAt, ownerId. Retain ownerId and do not infer operational ownership from directory alone                                                                                    |
| TenantBranding / tenant_branding                             | Company visual settings / Tenant                 | T / already explicit                                                    | Tenant                                              | U tenantId. Tenant-prefixed keys exist; private writes still require authorized membership or platform role                                                                                         |
| TenantMembership / tenant_memberships                        | Explicit workspace access / Tenant               | R / explicit, new increment                                             | Tenant, global User                                 | U tenant/user, tenant/id; I user/status, tenant/status. New table needs no nullable expansion; no operational roles or automatic activation of tenant                                               |

## SQL integrity and migration order

Existing SQL-only partial indexes, sequence ownership, provider constraints and
`conversation_meta_line_scope` are part of the baseline contract. A Prisma text diff
alone is not adequate migration validation.

Migrate directory/membership/roles first, then departments and contacts, then lines
and conversations, messages/tickets/attachments, campaigns/AI/events, and finally
infrastructure. Handle conversation/ticket, attachment/message and topic/prompt
cycles in two passes. Do not backfill from a creator identity when that identity
can operate in more than one tenant.

All T/R/I changes except the membership increment remain **pending**, including
tenant-leading indexes, compound resource foreign keys and operational data backfill.

## Phase 2.6B update (campaign domain)

Migration 78 adds the physical ownership for the Marketing rows above:

- `Campaign`: nullable `tenant_id` (immutable once set), FK `RESTRICT`, unique
  `(tenant_id, id)`, tenant-leading indexes, composite FK to the line, agreement
  with the line tenant and phone snapshot. Historical rows stay `NULL`.
- `CampaignRecipient`: still **R without a tenant column**. Triggers require its
  Citizen and projected wamid to agree with the campaign scope.
- `CampaignAttachment`: explicit `tenant_id` (immutable), FK to Tenant, creator
  and line, and composite agreement with line and claiming campaign.
- `ManagedTemplate`: explicit `tenant_id` (immutable), WABA/line owner policy.
- `TemplateStatusEvent`: explicit `tenant_id` derived from the local registry or
  an unambiguous WABA line owner; payload tenant is never trusted.
- `CommunicationLine`: line tenant/provider phone id cannot change while
  campaigns reference it.

This does not change the intended classification; it implements the 2.6B slice.
The rest of the matrix remains pending as stated at the end of the document.

## Phase 2.6C update (campaign access boundary)

No table changes: 2.6C is a repository/service boundary over the 2.6B ownership.
`Campaign`, `CampaignAttachment`, `ManagedTemplate` and `TemplateStatusEvent`
keep their explicit owner columns; `CampaignRecipient` stays **R without a
tenant column** and is constrained through its campaign. Migration 79 replaces
the global campaign idempotency unique index with two partial unique indexes
(tenant rows and historical rows). See
[CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md).

## Phase 2.7B classification details

- `inbox_events`: provider/historical durable queue; owner = persisted tenant + line; executable only through the shared boundary.
- `conversation_bulk_jobs`: user/historical durable job; owner = explicit tenant (+ membership) or explicit historical.
- `conversation_bulk_items`: intent rows; owner derived from job; cross-scope references rejected by trigger.
- `export_jobs`: platform-admin durable job; `authorization_kind` explicit; legacy NULL rows unclassified/contained.
- `batch_windows` / `batch_window_claims`: coordination, not jobs.
- `rate_limit_counters`: coordination, not a job; pruning pending (P-006).
- `refresh_sessions`: session records, not jobs; used by the bounded session check.
- `webhook_event_log`: audit/historical record, not executable.

---

## Phase 2.8B implementation note

The AI rows above already declared the intended tenant classification. As of Phase 2.8B:

- `AiAgent`, `AiTopic`, `AiPrompt` and `AiTool` implement `owner_scope` + `tenant_id`
  (`platform_historical` for legacy rows, `tenant` for private configuration).
- `AiTopicTool` and `AiAgentTopic` remain relational (`R`) and are now validated by
  PostgreSQL owner triggers.
- `AiRun`/`AiToolCall` keep derived ownership and gain owner-consistency triggers; their
  execution identity remains Phase 2.8C.
- `CommunicationLine` keeps its nullable historical partition and can only bind an agent of
  the same owner.
- `platform_catalog` is restricted to inert internal tool definitions and is not populated.

## Phase 2.8C execution and batch rows

`ai_runs` and `ai_tool_calls` retain legacy audit rows; migration 90 adds a separately classified historical execution and invocation path. `inbox_events.batch_key` binds admitted memberships to their persisted message, conversation and line, checked by PostgreSQL. Existing primary keys on `batch_windows` and `batch_window_claims` store the scoped key in the widened legacy `phone` column. Unclassified phone-only rows are never grouped by a current worker.

Phase 2.8C.1 adds `ai_runs.actor_user_id` (FK to `users`, indexed) as the initiating human actor of
a `human_initiated` run. It does not store delegated permissions or capability snapshots; those are
resolved live. The run and invocation identity columns remain immutable. No workflow table was
added.

Phase 2.8D.2 adds `workflow_executions` (tenant-owned durable aggregate: pinned version id and
digest, principal `human_initiated`, initiating user, bounded input, request hash, contextual
idempotency key, correlation id, status, deadline, attempt budget, authorized result),
`workflow_step_executions` (one logical graph node per execution: type, status, dependencies,
bounded input/output and hashes, persisted branch decision, attempt/failure counters) and
`workflow_step_attempts` (physical claim: attempt number, UUID token, worker id, lease timestamps,
technical error). All three carry `tenant_id` with composite FKs. Attempt tokens and leases are
operational evidence, not PII; raw inputs remain tenant-private and are never exposed by the HTTP
DTOs.

<!-- phase-2.8d.3 -->
### New table in 2.8D.3

| Table | Classification | Notes |
| --- | --- | --- |
| `workflow_step_effects` | Tenant operational data | Effect identity, request/result hashes and bounded tool results. No secrets, tokens or lease values are exposed through DTOs. Tenant-owned by composite FK. |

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

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 tables

| Table | Class | Owner | Retention |
| --- | --- | --- | --- |
| `workflow_event_catalog` | platform configuration | platform | durable; versioned by migration |
| `workflow_event_inbox` | tenant operational evidence | tenant | durable; deletion forbidden until an approved retention policy |
| `workflow_waits` | tenant operational evidence | tenant | durable; consumed waits and events are immutable |

No row contains a credential, a secret correlation token or a cross-tenant
reference. Payloads are bounded and validated.

## Phase 2.8E.3 tables (migration 99)

| Prisma / PostgreSQL | Responsibility / family | Scope | Keys and risk |
| --- | --- | --- | --- |
| DocumentProcessingJob / document_processing_jobs | Durable document processing identity / AI documents | T / yes | U (tenant,id), U (tenant,idempotency), partial U active (tenant,attachment,profile); composite FK to attachments(tenant,id); actor FK; guard trigger |
| DocumentProcessingResult / document_processing_results | Versioned aggregate / AI documents | T / yes | U job, U (tenant,id), U (tenant,job); composite FKs to job and attachment; no text |
| DocumentProcessingPage / document_processing_pages | Per-page text and provenance / AI documents | R / yes | U (result,page); composite FK (tenant,result); char/text bounds; cascade only with the result |

`attachments` also gains a non-destructive unique key `(tenant_id,id)` as the
physical ownership anchor. Historical NULL-tenant attachments remain
unreachable by a tenant.

## Phase 2.8E.4 tables (migration 100)

| Prisma / PostgreSQL | Responsibility / family | Scope | Keys and risk |
| --- | --- | --- | --- |
| StructuredExtractionJob / structured_extraction_jobs | Durable extraction identity / AI documents | T / yes | U (tenant,id), U (tenant,idempotency), partial U active source; composite FKs to document result and attachment; admission trigger; guard trigger |
| StructuredExtractionResult / structured_extraction_results | Immutable versioned aggregate / AI documents | T / yes | U job, U (tenant,id), U (tenant,job); composite FKs to job, source result and attachment; pin trigger; no page text |
| StructuredExtractionField / structured_extraction_fields | Per-field state and human decision / AI documents | R / yes (may contain PII) | U (result,name), U (tenant,id); composite FK to result; content-immutability trigger |
| StructuredExtractionFieldEvidence / structured_extraction_field_evidence | Verified page/offset citation / AI documents | R / yes | composite FKs to result, field and page; source-page trigger; insert-only |

`document_processing_pages` gains a non-destructive unique key
`(tenant_id,id)` as the physical evidence anchor.

## Phase 2.8E.5 tables

| Table | Classification | Notes |
| --- | --- | --- |
| `quotation_cases` | tenant operational, contains personal references | citizen/conversation references, no document text |
| `quotation_case_documents` | tenant operational reference | attachment/result ids only |
| `quotation_case_fields` | tenant operational, may contain personal data | driver fields are personal; no page text |
| `quotation_requests` | tenant operational + technical | pinned snapshot, lease/fencing columns |
| `quotation_results` | tenant operational, simulated commercial data | `simulated = true` enforced |
| `quotation_case_workflows` | tenant operational link | no commercial authority |
| `quotation_case_events` | append-only audit evidence | bounded payload, no secrets |


## Phase 2.8E.6 update

No table was added or reclassified. Tables from migrations 99-101 keep their 2.8E.3-2.8E.5 classification.

## Phase 2.8F.1 tables

| Table | Classification | Notes |
| --- | --- | --- |
| `provider_credentials` | tenant/platform ownership metadata | no secret value; composite FK to the line's tenant; owner-scope CHECK |
| `provider_credential_versions` | secret reference metadata | external reference + pinned external version only; one active per credential; no value |
| `credential_lifecycle_events` | append-only security audit | actor, correlation, bounded reason; no value/header/token |

These tables must never be reclassified as secret storage. Secret values live in
the SecretStore backend (fake in tests; GCP Secret Manager unavailable).

## Phase 2.8F.2 tables

| Table | Class | Notes |
| --- | --- | --- |
| `resource_budget_policies` | Tenant operational metadata | limits and versions; no secret |
| `resource_budget_periods` | Tenant operational projection | counters rebuildable from the ledger |
| `usage_reservations` | Tenant operational evidence | identity, quantities, bounded evidence |
| `usage_ledger_events` | Tenant operational evidence, append-only | deltas and references; no prompt/document/secret |

None stores a credential, document text, prompt, header or provider response
body. Evidence is bounded and key-filtered by the service.
