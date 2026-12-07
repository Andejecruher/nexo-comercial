# Matriz de consolidación de tablas: catálogo auditable de las 110 tablas de aplicación

> Inventario congelado del baseline. El informe incorpora los modelos y tablas de la cola aditiva del candidato. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: auditoría estática, sin ejecución.** Evidencia en `main@3eea6266d5aa22b8cfbfdd1e860e09e2967941a4`. Cada tabla de aplicación debe tener: migración que la crea, `@@map` de Prisma, ciclo de vida, y un consumidor real o “ninguno encontrado”. Conteos verificados estáticamente: **58 tablas legacy** (`public`, 60 SQL, [`backend/prisma/migrations/`](../../backend/prisma/migrations/)) y **52 tablas SaaS** (`saas`, 21 SQL, [`backend/prisma/saas/migrations/`](../../backend/prisma/saas/migrations/)). Las tablas de metadatos (`_prisma_migrations`) y objetos no-tabla (ENUM, funciones, triggers, políticas, vistas-como-funciones) se listan por separado al final.

## Clasificación (una por tabla + nota)

| Código | Clase | Criterio |
|---|---|---|
| **NS** | Necesaria para SaaS | Forma parte del schema `saas` autoritativo. |
| **CT** | Compatibilidad temporal | Se preserva durante la transición hasta tener reemplazo SaaS validado. |
| **RE** | Reemplazada por estructura SaaS | Existe equivalente SaaS ya versionado; la legacy no se despliega as-is. |
| **DU** | Duplicada funcionalmente | Misma función existe en ambos lados (la SaaS manda). |
| **MT** | Requiere adaptación multi-tenant | Entrará a `saas` solo con `tenant_id` + RLS + grants rediseñados. |
| **EL** | Candidata a eliminación | Sin consumidor vigente o no se reintroduce (p. ej. campaña electoral). |
| **PI** | Pendiente de investigación | Decisión de producto/port pendiente; no se elimina ni se despliega. |

“Consumidor real” = referencia en código (`backend/src/**`, seeders o scripts versionados). Rutas base: repositorios [`backend/src/repositories/`](../../backend/src/repositories/), servicios [`backend/src/services/`](../../backend/src/services/), rutas [`backend/src/routes/`](../../backend/src/routes/), SaaS [`backend/src/saas/`](../../backend/src/saas/).

## 1. Tablas legacy (schema `public`, 58)

| Tabla | Migración | Modelo Prisma `@@map` | Ciclo de vida | Consumidor real | Clas. |
|---|---|---|---|---|---|
| `ai_agents` | `001` | `AiAgent` | creada 001 | `ai-agent.repository.ts`, `ai-agents.service.ts`, `admin-ai.*` | **PI** — sin tabla SaaS; catálogo lista `ai_agents` sin backend |
| `ai_prompts` | `002` | `AiPrompt` | creada 002; FK `topic_id` en `059` | `admin-ai.repository.ts` | **PI** — IA |
| `ai_topics` | `003` | `AiTopic` | creada 003 | `ai-agents.service.ts` | **PI** — IA |
| `ai_tools` | `004` | `AiTool` | creada 004 | `ai-agents.service.ts` | **PI** — IA |
| `batch_window_claims` | `005` | `BatchWindowClaim` | creada 005 | `services/bulk`, `campaign-worker.service.ts` | **RE** — reemplazada por `saas.whatsapp_batches`/leases |
| `batch_windows` | `006` | `BatchWindow` | creada 006 | `services/bulk` | **RE** — reemplazada por `saas.whatsapp_batches` |
| `conversation_bulk_jobs` | `007` | `ConversationBulkJob` | creada 007 | `bulk-actions.controller.ts`, `services/bulk` | **RE** — bulk de conversación → batches SaaS |
| `departments` | `008` | `Department` | creada 008 | `department.repository.ts`, `departments.service.ts` | **PI** — sin equivalente SaaS; depende de ruteo |
| `export_jobs` | `009` | `ExportJob` | creada 009 | `export.controller.ts`, `services/exports` | **PI** — sin equivalente SaaS |
| `identity_lockouts` | `010` | `IdentityLockout` | creada 010 | `lockout.service.ts` | **RE** — SaaS usa `authz_version` + revoke; confirmar anti-abuso |
| `inbox_events` | `011` | `InboxEvent` | creada 011 | `services/ingress`, `inbox` | **RE** — `saas.whatsapp_inbox` |
| `managed_templates` | `012` | `ManagedTemplate` | creada 012 | `services/templates`, `templates.routes.ts` | **CT** — templates WhatsApp de campañas |
| `neighborhoods` | `013` | `Neighborhood` | creada 013 | `neighborhood.repository.ts`, `neighborhoods.service.ts` | **PI** — sin equivalente SaaS en `citizens` |
| `newsletter_subscribers` | `014` | `NewsletterSubscriber` | creada 014 | `newsletter.service.ts`, `public-newsletter.controller.ts` | **EL** — comunidad/electoral, no reintroducir |
| `notifications` | `015` | `Notification` | creada 015 | `services/notifications`, `notifications.routes.ts` | **PI** — sin equivalente SaaS |
| `outbox_events` | `016` | `OutboxEvent` | creada 016 | `services/outbox`, `orchestrator` | **RE** — dispatch SaaS vía funciones/`whatsapp_sends` |
| `permissions` | `017` | `Permission` | creada 017 | `roles-permissions.service.ts` | **RE** — `saas.permissions` |
| `rate_limit_counters` | `018` | `RateLimitCounter` | creada 018 | `postgres-rate-limiter.service.ts` | **PI** — sin equivalente SaaS directo |
| `realtime_outbox_events` | `019` | `RealtimeOutboxEvent` | creada 019 | `services/realtime` | **RE** — `saas.whatsapp_realtime_events` |
| `roles` | `020` | `Role` | creada 020 | `roles-permissions.service.ts` | **RE** — `saas.roles` (con `tenant_id`) |
| `tags` | `021` | `Tag` | creada 021 | `tag.repository.ts`, `tags.service.ts` | **RE** — `saas.tags` |
| `template_status_events` | `022` | `TemplateStatusEvent` | creada 022 | `services/templates` | **CT** — estados de templates de campañas |
| `users` | `023` | `User` | creada 023 | `user.repository.ts`, `auth.service.ts`, `authorization.service.ts` | **RE** — `saas.users` |
| `webhook_event_logs` | `024` | `WebhookEventLog` | creada 024 | `webhook.controller.ts`, `services/whatsapp` | **RE** — `saas.whatsapp_inbox` + audit SaaS |
| `ai_agent_topics` | `025` | `AiAgentTopic` | creada 025 | `ai-agents.service.ts` | **PI** — IA |
| `ai_topic_tools` | `026` | `AiTopicTool` | creada 026 | `ai-agents.service.ts` | **PI** — IA |
| `audit_logs` | `027` | `AuditLog` | creada 027 | `audit.repository.ts`, `audit.service.ts` | **RE** — `saas.tenant_audit_events`/`platform_audit_events` |
| `citizens` | `028` | `Citizen` | creada 028 | `citizen.repository.ts`, `citizens.service.ts` | **RE** — `saas.citizens` |
| `communication_lines` | `029` | `CommunicationLine` | creada 029 | `communication-line-cache.service.ts`, `whatsapp-line-config.resolver.ts` | **RE** — `saas.whatsapp_lines` + integraciones |
| `conversation_bulk_items` | `030` | `ConversationBulkItem` | creada 030 | `services/bulk` | **RE** — `saas.whatsapp_batch_items` |
| `department_schedule_exceptions` | `031` | `DepartmentScheduleException` | creada 031 | `department.repository.ts` | **PI** — horarios/ruteo |
| `department_schedules` | `032` | `DepartmentSchedule` | creada 032 | `department.repository.ts` | **PI** — horarios/ruteo |
| `events` | `033` | `Event` | creada 033 | `event.repository.ts`, `public-eventos.controller.ts` | **EL** — electoral/comunidad (`event_type` incluye `campaign`/`rally`) |
| `password_resets` | `034` | `PasswordReset` | creada 034 | `password-reset.service.ts` | **RE** — `saas.password_resets` |
| `refresh_sessions` | `035` | `RefreshSession` | creada 035 | `auth.service.ts` | **RE** — `saas.refresh_sessions` |
| `role_permissions` | `036` | `RolePermission` | creada 036 | `roles-permissions.service.ts` | **RE** — `saas.role_permissions` |
| `user_invitations` | `037` | `UserInvitation` | creada 037 | `services/invitations` | **RE** — `saas.tenant_invitations` |
| `user_notification_preferences` | `038` | `UserNotificationPreference` | creada 038 | `user-notification-preferences.*` | **PI** — sin equivalente SaaS |
| `user_roles` | `039` | `UserRole` | creada 039 | `authorization.repository.ts` | **RE** — `saas.tenant_member_roles` |
| `campaigns` | `040` | `Campaign` | creada 040 | `campaigns.routes.ts`, `services/campaigns/` | **CT** — campañas WhatsApp a preservar |
| `citizen_tags` | `041` | `CitizenTag` | creada 041 | `tagging.repository.ts` | **RE** — `saas.citizen_tags` |
| `conversations` | `042` | `Conversation` | creada 042; FK `active_ticket_id` en `059` | `conversation.repository.ts`, `conversations.service.ts` | **RE** — `saas.conversations` |
| `tickets` | `043` | `Ticket` | creada 043 | `ticket.repository.ts`, `services/tickets`, `tickets.routes.ts` | **RE** — `saas.tickets` |
| `department_exception_intervals` | `044` | `DepartmentExceptionInterval` | creada 044 | `department.repository.ts` | **PI** — horarios/ruteo |
| `department_schedule_intervals` | `045` | `DepartmentScheduleInterval` | creada 045 | `department.repository.ts` | **PI** — horarios/ruteo |
| `event_registrations` | `046` | `EventRegistration` | creada 046 | `event.repository.ts`, `public-registro.controller.ts` | **EL** — electoral/comunidad |
| `ai_runs` | `047` | `AiRun` | creada 047 | `services/ai`, `ai` | **PI** — IA |
| `assignments` | `048` | `Assignment` | creada 048 | `conversation.repository.ts`, `handover.*` | **RE** — `saas.conversation_assignments` |
| `attachments` | `049` | `Attachment` | creada 049; FK `message_id` en `059` | `services/media`, `message.service.ts` | **RE** — `saas.conversation_attachments` |
| `messages` | `050` | `Message` | creada 050 | `message.repository.ts`, `message.service.ts` | **RE** — `saas.messages` |
| `campaign_attachments` | `051` | `CampaignAttachment` | creada 051 | `services/campaigns/campaign-media.service.ts` | **CT** — campañas WhatsApp |
| `campaign_recipients` | `052` | `CampaignRecipient` | creada 052 | `services/campaigns/*` | **CT** — campañas WhatsApp |
| `conversation_meta` | `053` | `ConversationMeta` | creada 053; trigger `conversation_meta_line_scope` en `059` | `conversation.repository.ts` | **RE** — `saas.conversation_meta` |
| `conversation_reads` | `054` | `ConversationRead` | creada 054 | `conversation.repository.ts` | **RE** — `saas.conversation_reads` |
| `event_checkins` | `055` | `EventCheckin` | creada 055 | `attendance.service.ts`, `event.*` | **EL** — electoral/comunidad |
| `ai_tool_calls` | `056` | `AiToolCall` | creada 056 | `services/ai` | **PI** — IA |
| `message_statuses` | `057` | `MessageStatus` | creada 057 | `message.service.ts`, `delivery-status.service.ts` | **RE** — `saas.message_statuses` |
| `ticket_messages` | `058` | `TicketMessage` | creada 058 | `ticket.repository.ts` | **RE** — `saas.ticket_messages` |

Notas legacy: `000` no crea tablas (solo 3 extensiones + 38 `ENUM`); `059` solo añade 3 FKs, 1 función y 1 trigger. Ninguna tabla legacy tiene RLS ni políticas.

## 2. Tablas SaaS (schema `saas`, 52) — todas **NS** (autoritativas)

| Tabla | Migración | Modelo Prisma `@@map` | Ciclo de vida | Consumidor real |
|---|---|---|---|---|
| `users` | `000` | `User` | creada 000 | `identity.ts`, `server.ts`, `seed-dev.sql` |
| `refresh_sessions` | `000` | `RefreshSession` | creada 000 | `identity.ts` (`open_session`/`close_session`/`rotate_session`) |
| `password_resets` | `000` | `PasswordReset` | creada 000 | `identity.ts` |
| `platform_admins` | `000` | `PlatformAdmin` | creada 000 | `provision_tenant` (función 000) |
| `tenants` | `000` | `Tenant` | creada 000; `FORCE RLS` | `context.ts`, `identity.ts`, `branding.ts`, `list_tenants` |
| `tenant_settings` | `000` | `TenantSettings` | creada 000; `FORCE RLS` | `branding.ts` (`update_settings`) |
| `tenant_memberships` | `000` | `TenantMembership` | creada 000; `FORCE RLS` | `identity.ts` (`change_membership`), `context.ts` |
| `tenant_branding` | `000` | `TenantBranding` | creada 000; `FORCE RLS` | `branding.ts` (`update_branding`) |
| `modules` | `000` | `Module` | creada 000; poblada por `seed-catalog.sql` | `seed-catalog.sql`, `entitlements` |
| `permissions` | `000` | `Permission` | creada 000; poblada por `seed-catalog.sql` | `effective_permissions`, `seed-catalog.sql` |
| `roles` | `000` | `Role` | creada 000; `FORCE RLS` | `identity.ts` (`change_member_role`), `seed` |
| `role_permissions` | `000` | `RolePermission` | creada 000; `FORCE RLS` | `provision_tenant`, `seed-catalog.sql` |
| `tenant_member_roles` | `000` | `TenantMemberRole` | creada 000; `FORCE RLS` | `identity.ts`, `provision_tenant` |
| `tenant_invitations` | `000` | `TenantInvitation` | creada 000; `FORCE RLS` | `identity.ts` (`invite_member`/`accept_invitation`) |
| `plans` | `000` | `Plan` | creada 000; poblada por `seed-catalog.sql` | `provision_tenant`, `seed-catalog.sql` |
| `plan_modules` | `000` | `PlanModule` | creada 000; poblada por `seed-catalog.sql` | `seed-catalog.sql` |
| `plan_limits` | `000` | `PlanLimit` | creada 000; poblada por `seed-catalog.sql` | `lock_quota`, `seed-catalog.sql` |
| `subscriptions` | `000` | `Subscription` | creada 000; `FORCE RLS` | `provision_tenant` |
| `platform_audit_events` | `000` | `PlatformAuditEvent` | creada 000 | `provision_tenant`, auditoría plataforma |
| `tenant_audit_events` | `000` | `TenantAuditEvent` | creada 000; `FORCE RLS` | `record_tenant_event`, auditoría tenant |
| `tenant_branding_assets` | `002` | `TenantBrandingAsset` | creada 002; `FORCE RLS` | `branding.ts` (`store_branding_asset`) |
| `citizens` | `003` | `Citizen` | creada 003; `FORCE RLS` | `crm.ts` |
| `tags` | `003` | `Tag` | creada 003; `FORCE RLS` | `crm.ts` |
| `citizen_tags` | `003` | `CitizenTag` | creada 003; `FORCE RLS` | `crm.ts` |
| `whatsapp_asset_claims` | `005` | `WhatsappAssetClaim` | creada 005 | `whatsapp-admin.ts`, `seed-simulation.sql` |
| `whatsapp_integrations` | `005` | `WhatsappIntegration` | creada 005 | `whatsapp-admin.ts`, `whatsapp-credentials.ts` |
| `whatsapp_business_accounts` | `005` | `WhatsappBusinessAccount` | creada 005 | `whatsapp-admin.ts`, `seed-simulation.sql` |
| `whatsapp_lines` | `005` | `WhatsappLine` | creada 005 | `whatsapp-admin.ts`, `whatsapp-events/*` |
| `whatsapp_credentials` | `005` | `WhatsappCredential` | creada 005 | `whatsapp-credentials.ts` |
| `conversations` | `006` | `Conversation` | creada 006; `FORCE RLS` | `conversation-history.ts`, `whatsapp-events/*` |
| `messages` | `006` | `Message` | creada 006; `FORCE RLS` | `conversation-history.ts`, `whatsapp-events/*` |
| `conversation_meta` | `006` | `ConversationMeta` | creada 006; `FORCE RLS` | `conversation-history.ts` |
| `conversation_reads` | `006` | `ConversationRead` | creada 006; `FORCE RLS` | `conversation-history.ts` |
| `message_statuses` | `006` | `MessageStatus` | creada 006; `FORCE RLS` | `whatsapp-events/receipts.ts` |
| `tickets` | `006` | `Ticket` | creada 006; `FORCE RLS` | `crm.ts` (referencia `saas.tickets`) |
| `ticket_messages` | `006` | `TicketMessage` | creada 006; `FORCE RLS` | `crm.ts` (referencia `saas.ticket_messages`) |
| `conversation_assignments` | `006` | `Assignment` | creada 006; `FORCE RLS` | `whatsapp-events/attention.ts` |
| `conversation_attachments` | `006` | `Attachment` | creada 006; `FORCE RLS` | `whatsapp-events/media.ts` |
| `communication_line_memberships` | `006` | `CommunicationLineMembership` | creada 006; `FORCE RLS` | `whatsapp-admin.ts`, `seed-simulation.sql` |
| `whatsapp_inbox` | `007` | `WhatsappInboxEvent` | creada 007; `FORCE RLS` | `whatsapp-events/inbox.ts` |
| `whatsapp_simulation_gates` | `007` | `WhatsappSimulationGate` | creada 007; `FORCE RLS` | `whatsapp-events/simulation.ts`, `seed-simulation.sql` |
| `whatsapp_batches` | `008` | `WhatsappBatch` | creada 008; `FORCE RLS` | `whatsapp-events/batches.ts` |
| `whatsapp_batch_items` | `008` | `WhatsappBatchItem` | creada 008; `FORCE RLS` | `whatsapp-events/batches.ts` |
| `whatsapp_contact_creations` | `009` | `WhatsappContactCreation` | creada 009; `FORCE RLS` | `whatsapp-events/send.ts` |
| `whatsapp_line_realtime_versions` | `016` | `WhatsappLineRealtimeVersion` | creada 016; `FORCE RLS` | `whatsapp-events/realtime.ts` |
| `whatsapp_sends` | `010` | `WhatsappSend` | creada 010; `FORCE RLS` | `whatsapp-events/send.ts` |
| `whatsapp_media_jobs` | `011` | `WhatsappMediaJob` | creada 011; `FORCE RLS` | `whatsapp-events/media.ts` |
| `whatsapp_media_download_grants` | `011` | `WhatsappMediaDownloadGrant` | creada 011; `FORCE RLS` | `whatsapp-events/media.ts` |
| `whatsapp_realtime_events` | `009` | `WhatsappRealtimeEvent` | creada 009; `FORCE RLS` | `whatsapp-events/realtime.ts` |
| `whatsapp_pilot_controls` | `017` | `WhatsappPilotControl` | creada 017; `FORCE RLS` | `whatsapp-events/pilot-operator.ts` |
| `whatsapp_pilot_attempts` | `017` | `WhatsappPilotAttempt` | creada 017; `FORCE RLS` | `whatsapp-events/pilot-operator.ts` |
| `whatsapp_pilot_audit` | `017` | `WhatsappPilotAudit` | creada 017; `FORCE RLS` | `whatsapp-events/pilot-telemetry.ts` |

Nota SaaS: varias tablas solo se acceden a través de funciones `SECURITY DEFINER`/`set-returning` (p. ej. `saas.tenant_members`, `saas.history_contacts`, `saas.history_lines`, `saas.entitlements`, `saas.effective_permissions`, `saas.public_branding`, `saas.active_session`); no son tablas, son funciones SQL calificadas. El catálogo de módulos (`modules`, `plan_modules`, `plan_limits`) se puebla por `seed-catalog.sql` y es de solo lectura para el runtime.

## 3. Tablas de metadatos (fuera del conteo de aplicación)

| Objeto | Schema | Dueño | Nota |
|---|---|---|---|
| `_prisma_migrations` | `public` (legacy) | migrador legacy | Historial de las 60 migraciones; no se fusiona. |
| `_prisma_migrations` | `saas` | `nexo_migrator` | Historial de las 21 migraciones + cola aditiva futura. |
| `migration_lock.toml` ×2 | — | — | `provider = "postgresql"` en ambos; sin fusión. |

## 4. Objetos no-tabla (inventario para no perderlos en la consolidación)

| Categoría | Legacy (`public`) | SaaS (`saas`) |
|---|---|---|
| Extensiones | `pg_trgm`, `pgcrypto`, `unaccent` ([`000:2,6,10`](../../backend/prisma/migrations/00000000000000_init_shared_objects/migration.sql#L2)) | `pgcrypto` ([`000:19`](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L19)) — ver colisión en [DATABASE_CONSOLIDATION_PLAN.md](DATABASE_CONSOLIDATION_PLAN.md) |
| Tipos ENUM | 38 (`public.*`) | 0 (usa `varchar` + `CHECK`) |
| Funciones | 1 (`sync_conversation_line_scope`) | 130 (varias `SECURITY DEFINER`) |
| Triggers | 1 (`conversation_meta_line_scope`) | 28 |
| Políticas RLS | 0 | 29 apariciones `CREATE POLICY` (19 directas, 10 expresiones dinámicas, no total efectivo); `FORCE RLS` en tablas tenant/WhatsApp |
| Índices | 196 | 46 |
| Roles | (sin `roles.sql`; usa DSN de aplicación) | `nexo_migrator`/`nexo_runtime`/`nexo_worker`/`nexo_platform`/`nexo_receive` ([`roles.sql`](../../backend/prisma/saas/roles.sql)) |

## 5. Verificación de cobertura

- [x] 58 tablas legacy: migración ✓ (58 `CREATE TABLE` en `001`–`058`), `@@map` ✓, ciclo de vida ✓, consumidor o “ninguno” ✓.
- [x] 52 tablas SaaS: migración ✓ (52 `CREATE TABLE` en `000`–`017`), `@@map` ✓, ciclo de vida ✓, consumidor o “vía función/seed” ✓.
- [x] Meta tablas y objetos no-tabla inventariados por separado.
- [ ] **Pendiente de ejecución** (no de documentación): medir `migrate status`, catálogo real y drift en un destino sintético aislado (compuerta V02 de [VALIDATION_PLAN.md](VALIDATION_PLAN.md)); la clasificación por producto de las filas **PI/EL** requiere confirmación humana (ver [LEGACY_DEPENDENCY_MATRIX.md](LEGACY_DEPENDENCY_MATRIX.md)).

## 6. Índice de revisión de las 81 migraciones

Todos los archivos se recorrieron de punta a punta para inventariar DDL estático. Columnas de ocurrencias: **T** tablas, **FK** cláusulas `REFERENCES`, **C** cláusulas `CHECK` (incluye `WITH CHECK` de RLS), **I** índices `CREATE INDEX` incluso únicos, **F** declaraciones de función incluso reemplazos, **TR** triggers, **P** expresiones `CREATE POLICY` (incluye SQL dinámico) y **G** sentencias `GRANT`. No es el número efectivo final del catálogo: PK/UNIQUE inline también crean índices y los loops expanden políticas. Los enlaces dan acceso a relaciones, acciones FK, expresiones de CHECK e índices, cuerpos, ACL y orden exactos.

En legacy, `000` declara extensiones y tipos; `001–058` crean tablas y asociaciones; `059` valida restricciones y mantiene el ámbito de línea de `conversation_meta`. En SaaS, el núcleo `000–001` establece ownership, perfiles y contexto; `002–005` amplían branding/CRM y WhatsApp; `006` ancla comunicaciones a tenant/línea/membresía; `007–015` añaden admisión, leases, envío simulado, medios, historial y defensa; `016–020` completan inbox/realtime, piloto y recepción condicionada. Medir ACL/RLS efectivo tras cada salto importante, no inferirlo del número de `GRANT`.

### Legacy

| Archivo | T | FK | C | I | F | TR | P | G |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [000 · init_shared_objects](../../backend/prisma/migrations/00000000000000_init_shared_objects/migration.sql) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| [001 · create_ai_agents](../../backend/prisma/migrations/00000000000001_create_ai_agents/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [002 · create_ai_prompts](../../backend/prisma/migrations/00000000000002_create_ai_prompts/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [003 · create_ai_topics](../../backend/prisma/migrations/00000000000003_create_ai_topics/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [004 · create_ai_tools](../../backend/prisma/migrations/00000000000004_create_ai_tools/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [005 · create_batch_window_claims](../../backend/prisma/migrations/00000000000005_create_batch_window_claims/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [006 · create_batch_windows](../../backend/prisma/migrations/00000000000006_create_batch_windows/migration.sql) | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| [007 · create_conversation_bulk_jobs](../../backend/prisma/migrations/00000000000007_create_conversation_bulk_jobs/migration.sql) | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| [008 · create_departments](../../backend/prisma/migrations/00000000000008_create_departments/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [009 · create_export_jobs](../../backend/prisma/migrations/00000000000009_create_export_jobs/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [010 · create_identity_lockouts](../../backend/prisma/migrations/00000000000010_create_identity_lockouts/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [011 · create_inbox_events](../../backend/prisma/migrations/00000000000011_create_inbox_events/migration.sql) | 1 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
| [012 · create_managed_templates](../../backend/prisma/migrations/00000000000012_create_managed_templates/migration.sql) | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| [013 · create_neighborhoods](../../backend/prisma/migrations/00000000000013_create_neighborhoods/migration.sql) | 1 | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| [014 · create_newsletter_subscribers](../../backend/prisma/migrations/00000000000014_create_newsletter_subscribers/migration.sql) | 1 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| [015 · create_notifications](../../backend/prisma/migrations/00000000000015_create_notifications/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [016 · create_outbox_events](../../backend/prisma/migrations/00000000000016_create_outbox_events/migration.sql) | 1 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| [017 · create_permissions](../../backend/prisma/migrations/00000000000017_create_permissions/migration.sql) | 1 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| [018 · create_rate_limit_counters](../../backend/prisma/migrations/00000000000018_create_rate_limit_counters/migration.sql) | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| [019 · create_realtime_outbox_events](../../backend/prisma/migrations/00000000000019_create_realtime_outbox_events/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [020 · create_roles](../../backend/prisma/migrations/00000000000020_create_roles/migration.sql) | 1 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| [021 · create_tags](../../backend/prisma/migrations/00000000000021_create_tags/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [022 · create_template_status_events](../../backend/prisma/migrations/00000000000022_create_template_status_events/migration.sql) | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| [023 · create_users](../../backend/prisma/migrations/00000000000023_create_users/migration.sql) | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| [024 · create_webhook_event_logs](../../backend/prisma/migrations/00000000000024_create_webhook_event_logs/migration.sql) | 1 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| [025 · create_ai_agent_topics](../../backend/prisma/migrations/00000000000025_create_ai_agent_topics/migration.sql) | 1 | 3 | 0 | 4 | 0 | 0 | 0 | 0 |
| [026 · create_ai_topic_tools](../../backend/prisma/migrations/00000000000026_create_ai_topic_tools/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [027 · create_audit_logs](../../backend/prisma/migrations/00000000000027_create_audit_logs/migration.sql) | 1 | 1 | 0 | 4 | 0 | 0 | 0 | 0 |
| [028 · create_citizens](../../backend/prisma/migrations/00000000000028_create_citizens/migration.sql) | 1 | 1 | 0 | 7 | 0 | 0 | 0 | 0 |
| [029 · create_communication_lines](../../backend/prisma/migrations/00000000000029_create_communication_lines/migration.sql) | 1 | 2 | 0 | 5 | 0 | 0 | 0 | 0 |
| [030 · create_conversation_bulk_items](../../backend/prisma/migrations/00000000000030_create_conversation_bulk_items/migration.sql) | 1 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| [031 · create_department_schedule_exceptions](../../backend/prisma/migrations/00000000000031_create_department_schedule_exceptions/migration.sql) | 1 | 1 | 1 | 5 | 0 | 0 | 0 | 0 |
| [032 · create_department_schedules](../../backend/prisma/migrations/00000000000032_create_department_schedules/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [033 · create_events](../../backend/prisma/migrations/00000000000033_create_events/migration.sql) | 1 | 1 | 0 | 6 | 0 | 0 | 0 | 0 |
| [034 · create_password_resets](../../backend/prisma/migrations/00000000000034_create_password_resets/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [035 · create_refresh_sessions](../../backend/prisma/migrations/00000000000035_create_refresh_sessions/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [036 · create_role_permissions](../../backend/prisma/migrations/00000000000036_create_role_permissions/migration.sql) | 1 | 2 | 0 | 2 | 0 | 0 | 0 | 0 |
| [037 · create_user_invitations](../../backend/prisma/migrations/00000000000037_create_user_invitations/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [038 · create_user_notification_preferences](../../backend/prisma/migrations/00000000000038_create_user_notification_preferences/migration.sql) | 1 | 1 | 0 | 2 | 0 | 0 | 0 | 0 |
| [039 · create_user_roles](../../backend/prisma/migrations/00000000000039_create_user_roles/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [040 · create_campaigns](../../backend/prisma/migrations/00000000000040_create_campaigns/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [041 · create_citizen_tags](../../backend/prisma/migrations/00000000000041_create_citizen_tags/migration.sql) | 1 | 3 | 0 | 3 | 0 | 0 | 0 | 0 |
| [042 · create_conversations](../../backend/prisma/migrations/00000000000042_create_conversations/migration.sql) | 1 | 2 | 0 | 7 | 0 | 0 | 0 | 0 |
| [043 · create_tickets](../../backend/prisma/migrations/00000000000043_create_tickets/migration.sql) | 1 | 3 | 0 | 10 | 0 | 0 | 0 | 0 |
| [044 · create_department_exception_intervals](../../backend/prisma/migrations/00000000000044_create_department_exception_intervals/migration.sql) | 1 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| [045 · create_department_schedule_intervals](../../backend/prisma/migrations/00000000000045_create_department_schedule_intervals/migration.sql) | 1 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| [046 · create_event_registrations](../../backend/prisma/migrations/00000000000046_create_event_registrations/migration.sql) | 1 | 2 | 0 | 4 | 0 | 0 | 0 | 0 |
| [047 · create_ai_runs](../../backend/prisma/migrations/00000000000047_create_ai_runs/migration.sql) | 1 | 6 | 0 | 3 | 0 | 0 | 0 | 0 |
| [048 · create_assignments](../../backend/prisma/migrations/00000000000048_create_assignments/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [049 · create_attachments](../../backend/prisma/migrations/00000000000049_create_attachments/migration.sql) | 1 | 2 | 0 | 5 | 0 | 0 | 0 | 0 |
| [050 · create_messages](../../backend/prisma/migrations/00000000000050_create_messages/migration.sql) | 1 | 4 | 0 | 7 | 0 | 0 | 0 | 0 |
| [051 · create_campaign_attachments](../../backend/prisma/migrations/00000000000051_create_campaign_attachments/migration.sql) | 1 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| [052 · create_campaign_recipients](../../backend/prisma/migrations/00000000000052_create_campaign_recipients/migration.sql) | 1 | 2 | 0 | 4 | 0 | 0 | 0 | 0 |
| [053 · create_conversation_meta](../../backend/prisma/migrations/00000000000053_create_conversation_meta/migration.sql) | 1 | 2 | 0 | 5 | 0 | 0 | 0 | 0 |
| [054 · create_conversation_reads](../../backend/prisma/migrations/00000000000054_create_conversation_reads/migration.sql) | 1 | 2 | 0 | 1 | 0 | 0 | 0 | 0 |
| [055 · create_event_checkins](../../backend/prisma/migrations/00000000000055_create_event_checkins/migration.sql) | 1 | 3 | 0 | 2 | 0 | 0 | 0 | 0 |
| [056 · create_ai_tool_calls](../../backend/prisma/migrations/00000000000056_create_ai_tool_calls/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [057 · create_message_statuses](../../backend/prisma/migrations/00000000000057_create_message_statuses/migration.sql) | 1 | 1 | 0 | 2 | 0 | 0 | 0 | 0 |
| [058 · create_ticket_messages](../../backend/prisma/migrations/00000000000058_create_ticket_messages/migration.sql) | 1 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| [059 · add_shared_constraints](../../backend/prisma/migrations/00000000000059_add_shared_constraints/migration.sql) | 0 | 3 | 0 | 0 | 1 | 1 | 0 | 0 |

### SaaS

| Archivo | T | FK | C | I | F | TR | P | G |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [000 · saas_core](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql) | 20 | 27 | 27 | 12 | 3 | 5 | 1 | 2 |
| [001 · tenant_authorization](../../backend/prisma/saas/migrations/00000000000001_tenant_authorization/migration.sql) | 0 | 0 | 0 | 0 | 21 | 0 | 5 | 3 |
| [002 · tenant_branding](../../backend/prisma/saas/migrations/00000000000002_tenant_branding/migration.sql) | 1 | 2 | 8 | 0 | 8 | 0 | 1 | 1 |
| [003 · contacts_and_tags](../../backend/prisma/saas/migrations/00000000000003_contacts_and_tags/migration.sql) | 3 | 5 | 7 | 1 | 3 | 4 | 6 | 5 |
| [004 · invitation_and_session_security](../../backend/prisma/saas/migrations/00000000000004_invitation_and_session_security/migration.sql) | 0 | 0 | 1 | 0 | 2 | 0 | 0 | 1 |
| [005 · whatsapp_foundation](../../backend/prisma/saas/migrations/00000000000005_whatsapp_foundation/migration.sql) | 5 | 9 | 16 | 6 | 9 | 0 | 2 | 3 |
| [006 · conversation_isolation](../../backend/prisma/saas/migrations/00000000000006_conversation_isolation/migration.sql) | 10 | 18 | 23 | 17 | 9 | 12 | 3 | 5 |
| [007 · whatsapp_simulated_inbox](../../backend/prisma/saas/migrations/00000000000007_whatsapp_simulated_inbox/migration.sql) | 2 | 3 | 7 | 0 | 2 | 0 | 2 | 2 |
| [008 · whatsapp_batch_leases](../../backend/prisma/saas/migrations/00000000000008_whatsapp_batch_leases/migration.sql) | 2 | 3 | 9 | 3 | 5 | 2 | 2 | 1 |
| [009 · whatsapp_fenced_conversations](../../backend/prisma/saas/migrations/00000000000009_whatsapp_fenced_conversations/migration.sql) | 2 | 3 | 4 | 0 | 7 | 0 | 2 | 1 |
| [010 · whatsapp_simulated_send](../../backend/prisma/saas/migrations/00000000000010_whatsapp_simulated_send/migration.sql) | 1 | 5 | 6 | 1 | 7 | 1 | 1 | 2 |
| [011 · whatsapp_receipts_media](../../backend/prisma/saas/migrations/00000000000011_whatsapp_receipts_media/migration.sql) | 2 | 4 | 11 | 2 | 9 | 1 | 2 | 2 |
| [012 · whatsapp_simulated_realtime](../../backend/prisma/saas/migrations/00000000000012_whatsapp_simulated_realtime/migration.sql) | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 |
| [013 · whatsapp_human_attention](../../backend/prisma/saas/migrations/00000000000013_whatsapp_human_attention/migration.sql) | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 1 |
| [014 · whatsapp_dispatch_recovery](../../backend/prisma/saas/migrations/00000000000014_whatsapp_dispatch_recovery/migration.sql) | 0 | 0 | 1 | 0 | 2 | 0 | 0 | 0 |
| [015 · whatsapp_batch_history](../../backend/prisma/saas/migrations/00000000000015_whatsapp_batch_history/migration.sql) | 0 | 0 | 8 | 1 | 5 | 1 | 0 | 2 |
| [016 · whatsapp_live_inbox](../../backend/prisma/saas/migrations/00000000000016_whatsapp_live_inbox/migration.sql) | 1 | 1 | 2 | 0 | 4 | 1 | 1 | 1 |
| [017 · whatsapp_pilot_safety](../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql) | 3 | 7 | 11 | 3 | 8 | 1 | 1 | 1 |
| [018 · whatsapp_pilot_telemetry](../../backend/prisma/saas/migrations/00000000000018_whatsapp_pilot_telemetry/migration.sql) | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 |
| [019 · whatsapp_pilot_concurrency](../../backend/prisma/saas/migrations/00000000000019_whatsapp_pilot_concurrency/migration.sql) | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 1 |
| [020 · whatsapp_receive_only](../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) | 0 | 0 | 5 | 0 | 12 | 1 | 0 | 4 |
