# W5.0-C/D — Matriz de autorización de trabajos diferidos y fronteras de confianza

**Estado:** W5.0 (solo lectura, sin cambios de política).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Autorización de trabajos diferidos

| Trabajo | Actor original | Tenant propietario | Permiso requerido | Capability requerida | Validación permisos | Validación ownership | Persistencia identidad | Contexto ejecución | Revocación permisos | Suspensión tenant | Cambio de línea | Reinicio |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Inbox | Webhook Meta / sistema | `communication_lines.tenantId` | Ninguno humano (sistema) | Ninguna comercial | No aplica (sistema) | Antes del primer efecto, por fila | `InboxEvent.id`, `wamid` | `runAsSystem` discovery → `runWithTenant` | No aplica | No verificado completamente | Línea activa validada | Redescubre por reconciliador |
| Outbox | Respuesta IA/dashboard/bulk | `OutboxEvent.tenantId` | Según actor original (permisos de envío) | Ninguna comercial | Al encolar; revalidación en bulk | Al claim y antes del efecto | `OutboxEvent.id`, `idempotencyKey` | `runAsSystem` discovery → `runWithTenant` | Access token vigente conserva permisos | No verificado | Línea resuelta al enviar | Redescubre por reconciliador |
| Campañas | Usuario con permiso de campaña | `Campaign.tenantId` | `campanas_whatsapp.*` | Ninguna comercial | Al crear/ejecutar | Por fila y línea | `Campaign.id`, `CampaignRecipient.id`, `attempts` | `runAsSystem` discovery → `runWithTenant` | No inmediata | No verificado | `phoneNumberId` esperado validado | `sending>120s` → uncertain |
| Bulk | Usuario con `BULK_PERMISSIONS` | `ConversationBulkItem.tenantId` + actor | `BULK_PERMISSIONS` (revalidado en ejecución) | Ninguna comercial | Revalidado por item (AuthorizationService) | Por item y tenant | `ConversationBulkJob.id`, item id, claimToken | `runAsSystem` claim → `runWithTenant` | Revalidado por item; revocado ⇒ item failed | No verificado | N/A (conversaciones) | Claims vencidos → uncertain |
| Export | Usuario con permiso de export | `ExportJob.tenantId` | Permiso de export | Ninguna comercial | Al crear job | Snapshot de alcance persistido | `ExportJob.id`, filtros/scope | `runAsSystem` discovery → `runWithTenant` | Scope persistido vs permisos vigentes (pendiente) | No verificado | N/A | Watchdog 15 min |
| Media | Sistema (webhook/adjunto) | `Attachment.tenantId` | Ninguno humano | Ninguna comercial | No aplica | Por adjunto y línea | `Attachment.id`, path determinista | `runAsSystem` discovery → `runWithTenant` | No aplica | No verificado | Línea de mensaje | Reconciliador recupera |
| Realtime | Evento de dominio | `RealtimeOutboxEvent.tenantId` | Ninguno humano | Ninguna comercial | No aplica | Por fila y envelope | `eventId`, `lockedBy` | `runAsSystem` discovery → `runWithTenant` | No aplica | No verificado | N/A | Barrido Tasks 5 min |
| IA (turno) | Mensaje inbound/dashboard | Conversación.tenantId | Según actor/permisos de canal | Ninguna comercial | Al invocar tools | Por conversación | `AiRun`, `AiToolCall`, clave por turno | Hereda tenant del inbox | Access token vigente | No verificado | Línea de conversación | Lease 120 s |
| Reconciliación | Sistema (cron/Tasks) | Todos (discovery) | Ninguno humano | Ninguna comercial | No aplica | Por ID persistido | IDs de trabajo | `runAsSystem` discovery | No aplica | No verificado | N/A | Continuo |

## 2. Diferenciación de gates

- **Operaciones comerciales de actores humanos** (campañas, bulk, export, IA tools de escritura) requieren permisos y se revalidan al ejecutar (bulk ya lo hace; campañas/export deben verificarse en W5.1).
- **Recepción inbound y mantenimiento** (inbox, media, realtime, reconciliación) son operaciones legítimas del sistema y no deben pasar por gates de permisos humanos.
- **Efectos outbound** (outbox, campañas) deben pasar por cuota WhatsApp y validación de línea.

## 3. Trabajo durable que puede producir efecto no autorizado tras cambio de permisos/suspensión

| Riesgo | Descripción | Estado |
| --- | --- | --- |
| Campañas en `sending` | Una campaña ya iniciada puede seguir enviando aunque se revoquen permisos del creador | Riesgo potencial; requiere verificación |
| Exportaciones `processing` | Scope persistido puede exceder permisos vigentes | Riesgo potencial; requiere verificación |
| IA tools | Un turno en curso puede ejecutar tools con efectos externos | Guardia de incertidumbre existe; no reejecución automática |
| Cuota | Reservas `uncertain` no se liberan automáticamente | Por diseño (conservador) |

## 4. Matriz de fronteras de confianza (tenant A vs B)

| Frontera | Valor de entrada | Derivación esperada | Validación | Riesgo |
| --- | --- | --- | --- | --- |
| Payload HTTP interno | `tenantId` en body/query | Ignorado; se usa registro persistido | Schemas estrictos por ID | Bajo si se valida |
| Cloud Tasks ID | `id` de trabajo | Fila persistida → `tenantId` | Claim condicional | Bajo |
| CommunicationLine | `channel`/`externalIdentifier` | `communication_lines.tenantId` | Índice único global | Medio (raw SQL) |
| Conversación/mensaje | `conversationId`/`messageId` | Fila persistida → tenant | Extensión Prisma | Bajo |
| Destinatario | `phone`/`recipient` | Por conversación/linea | Debe validarse | Medio |
| Attachment | `attachmentId`/path | Fila + prefijo de path | Export verifica prefijo | Medio |
| Storage path | `path`/`fileId` | Derivado por tenant/línea | Verificar antes de borrar | Medio |
| Identidad IA | `conversationId`/`runId` | Conversación.tenantId | Herencia de contexto | Medio |
| Reserva WhatsApp | `operationId`/`attemptKey` | Tenant de operación | UNIQUE por tenant+operación+intento | Bajo |
| Batch window | `phone`/`generation` | `tenant_id` persistido | Claim correlacionado por tenant/phone/generation | Bajo (verificado en código) |

## 5. Rutas donde raw SQL/relaciones inconsistentes podrían ampliar scope

- `inbox-processor.service.ts`: raw claims; filtros por tenant en SQL. Revisar cada query.
- `outbox-processor.service.ts`: raw claims y carga de línea; verificar `tenantId` en todos los paths.
- `realtime-outbox-relay.service.ts`: raw claim; comparar tenant de fila con envelope.
- `bulk-action-worker.service.ts`: advisory lock global; items filtrados por tenant en ejecución.
- `message-media.service.ts`: raw claim; path por tenant/línea.
- `campaign-worker.service.ts`: fetch directo a Meta; validación de línea.
- `whatsapp-quota.service.ts`: transacciones por dimensión; verificar orden de locks.

## 6. Conclusión W5.0-C/D

No se encontró evidencia de vulnerabilidad confirmada. Existen riesgos potenciales en raw SQL, suspension de tenant, revocación de permisos y export scope que requieren verificación caso por caso en W5.1. No se modificó política durante W5.0.

**W5.1-A:** validación documentada en `W5_DEFERRED_AUTHORIZATION_VALIDATION.md` y `W5_SECURITY_VALIDATION.md`. No se corrigieron defectos por falta de política inequívoca en suspensión/revocación de campañas y exportaciones.

**W5.1-B2-A:** autorización diferida validada. Campañas revalidan `campanas_whatsapp.create`; exportaciones revalidan scope admin; bulk revalida `BULK_PERMISSIONS`; outbox bloqueado por suspensión; IA bloquea tools de escritura si tenant suspendido. Ver `W5_SECURITY_ACCEPTANCE_RESULTS.md`.
