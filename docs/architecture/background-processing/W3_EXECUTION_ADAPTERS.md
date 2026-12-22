# W3_EXECUTION_ADAPTERS.md — Adaptadores por ID y despacho post-commit (W3.3)

**Estado:** W3.3 completado en alcance local/versionado. Sin cambios de esquema, dependencias ni despliegues.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Inventario de caminos efectivos

| Trabajo | Productor | Persistencia durable | ID durable | Tenant propietario | Dispatcher | Endpoint HTTP interno | Adaptador de polling | Procesador de dominio | Claim / fencing | Resultado interno | Proyección HTTP | Recuperación si se pierde la señal |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Exportación XLSX | `ExportController.create` → `ExportJobService.createJob` | `exportJob.create` (transacción implícita de Prisma single statement) | `ExportJob.id` | `exportJob.tenantId` (de `requireTenantId()`) | `CloudTasksDispatcher.dispatchExportJob` | `/tasks/export` | `ExportProcessorService.processBatch` (claim global + `processJobById`) | `ExportProcessorService.processJobById` | `exportJob.claim` (status `queued`→`processing` + `claimToken`) | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + polling `processBatch` |
| Bulk job / items | `BulkActionsController.enqueue` → `BulkActionQueue.enqueue` | `conversationBulkJob.upsert` + items | `ConversationBulkJob.id` (+ items) | `conversationBulkJob.tenantId` | `CloudTasksDispatcher.dispatchBulkJob` | `/tasks/process-bulk-job` | `BulkActionWorker.tick` (global, opcional `jobId`) | `BulkActionWorker.processJobById` | `conversationBulkItem` claim (`status pending`→`running`, `claim_token`, `attempt_number`) + advisory lock | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + polling `tick` |
| Media / attachment | `MessageService.sendMedia` (transacción) y `sendLegacyMedia` por delegación | `attachment.create` (processingState `pending`) | `Attachment.id` | `attachment.tenantId` | `CloudTasksDispatcher.dispatchMediaAttachment` opcional, después del commit | `/tasks/process-media` | `MessageMediaService.reconcile` | `MessageMediaService.processAttachment` | `processingState pending`→`processing` + `locked_at` + `attempts` (generación) | `'processed' \| 'noop' \| 'not_found'` | `BackgroundTaskResult` | Dispatch post-commit + reconciliador `reconcile` (batch) |
| Inbox event | Webhook controller → `InboundIngestionService.ingest` / `inboxEvent.upsert` | `inboxEvent` persistido | `InboxEvent.id` | `inboxEvent.tenantId` | `CloudTasksDispatcher.dispatchInboxEvent` / `dispatchBatchEvent` | `/tasks/process-inbox` | `InboxProcessorService.processNextBatch` | `InboxProcessorService.processEventById` | claim por `lockedBy`/`lockedAt` + fencing | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + polling |
| Outbox event | `MessageService` → `OutboxProcessorService.enqueue` | `outboxEvent.create` | `OutboxEvent.id` | `outboxEvent.tenantId` | `CloudTasksDispatcher.dispatchOutboxEvent` | `/tasks/process-outbox` | `OutboxProcessorService.processNextBatch` | `OutboxProcessorService.processEventById` | claim por `lockedBy`/`lockedAt` | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + polling |
| Campaña WhatsApp | `CampaignService.create` | `campaign` + recipients en transacción | `Campaign.id` | `campaign.tenantId` | `CloudTasksDispatcher.dispatchCampaign` | `/tasks/process-campaign` | `CampaignWorker` (polling) | `CampaignWorker.processBatch` | claim por campaña | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + polling |
| Realtime outbox | `RealtimeNotifier.notifyCritical` (en tx) | `realtimeOutboxEvent` | `RealtimeOutboxEvent.id` | tenant del evento | `CloudTasksDispatcher.dispatchRealtimeEvent` | `/tasks/notifications` | `RealtimeOutboxRelay` (polling) | `RealtimeOutboxRelay.processEventById` | claim por evento | `BackgroundTaskResult` | `BackgroundTaskResult` | Reconciliador + relay |

## 2. Métodos existentes y adecuación a W3.3

| Método | ¿Satisface W3.3? | Observación |
|---|---|---|
| `ExportProcessorService.processJobById` | Sí | Carga por ID vía `runAsSystem`, resuelve tenant persistido, claim condicional, reutiliza `process`. Devuelve `'processed' \| 'noop' \| 'not_found'`. |
| `BulkActionWorker.processJobById` | Sí | Carga job por ID, resuelve tenant persistido, ejecuta `tick(..., jobId)` acotado al job. Distingue ejecución por ID del scan global (`tick()` sin `jobId`). |
| `MessageMediaService.processAttachment` | Sí | Carga attachment por ID, verifica `processingState === 'pending'`, resuelve tenant persistido, claim por generación. |
| `InboxProcessorService.processEventById` | Sí | Carga por ID, respeta estados terminales, claim + fencing. |
| `OutboxProcessorService.processEventById` | Sí | Idem. |
| `RealtimeOutboxRelay.processEventById` | Sí | Idem. |
| `CampaignWorker.processBatch(id)` | Sí | Adaptador por ID para campaña. |
| `tick` (bulk) | Referencia | Scan global acotado; `jobId` opcional lo convierte en adaptador por ID. |
| `reconcile` | Referencia | Recuperación; no se modifica en W3.3. |

## 3. Duplicidades reales eliminadas / consolidadas

- No se eliminó lógica existente; los adaptadores por ID ya reutilizan los procesadores de dominio (`process`, `tick`, `processRow`).
- La única duplicidad histórica documentada es el doble escáner realtime (worker embebido + relay dedicado), resuelta en W2-B1 para Docker; no es scope de W3.3.
- `processJobById` de export/bulk y `processAttachment` no duplican la lógica de procesamiento: delegan en `process`/`tick`/`processRow`.

## 4. Adaptadores por ID — contrato

Cada adaptador:

1. Valida el identificador (UUID vía `taskBodySchema` en `worker-app.ts`; `processJobById` asume UUID válido del caller).
2. Resuelve el registro durable por ID (sin scan global por señal).
3. Resuelve el tenant desde datos persistidos (`job.tenantId`, `attachment.tenantId`, `event.tenantId`) y ejecuta dentro de `runWithTenant`.
4. Valida ownership y relaciones relevantes (ej. media verifica `processingState === 'pending'` y generación; bulk verifica job existente).
5. Obtiene claim condicional (status/lockedBy/generación).
6. Reutiliza el procesador existente.
7. Respeta fencing, leases y generaciones.
8. Comunica resultado según categorías existentes (`BackgroundTaskResult` + `BackgroundTaskOutcome` interno).

El adaptador no ejecuta trabajo correspondiente a otro ID. No se introducen escaneos globales por señal.

## 5. Riesgos residuales actualizados en W3.4/W3.5

- `sendMedia` y `sendLegacyMedia` tienen dispatch post-commit por productor cuando existe dispatcher; `sendTemplate` y `persistMessageWithOutbox` siguen dependiendo del reconciliador.
- `BackgroundTaskOutcome` sigue siendo semántica interna; los adaptadores mantienen `BackgroundTaskResult` para el contrato HTTP.
- El reconciliador usa keyset real por `id` y keyset por tupla en batch windows (corregido en W3.5-F); sigue acotado por `maxPerType`/`pageSize`.
- No se modificaron frecuencias globales de polling ni contratos HTTP.
- La recuperación de señales perdidas fue validada con procesos reales y PostgreSQL aislado en W3.5-E/G.