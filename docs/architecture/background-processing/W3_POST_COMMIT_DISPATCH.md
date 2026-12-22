# W3_POST_COMMIT_DISPATCH.md — Despacho posterior al commit (W3.3)

**Estado:** W3.3 completado en alcance local/versionado. Sin cambios de esquema, dependencias ni despliegues.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Productores auditados

| Productor | Persistencia | Dispatch | Post-commit | Fallo de dispatch | Duplicado |
|---|---|---|---|---|---|
| `ExportController.create` | `exportJob.create` (single statement) | `dispatcher.dispatchExportJob(job.id)` | Sí (después del await create) | Log `export.task_dispatch_failed`, trabajo durable conservado | Reconciliador + polling |
| `BulkActionsController.enqueue` | `conversationBulkJob.upsert` + items | `dispatcher.dispatchBulkJob(result.job_id)` | Sí (después del await enqueue) | Log `bulk.dispatch_failed`, trabajo durable conservado | Reconciliador + polling |
| `CampaignService.create` | transacción (campaign + recipients) | `dispatcher.dispatchCampaign(id)` fuera de la transacción (`.catch`) | Sí (después del commit) | Log `[Campaign] Dispatch pendiente de reconciliación` | Reconciliador + polling |
| `OutboxProcessorService.enqueue` | `outboxEvent.create` (o findUnique existente) | `dispatcher.dispatchOutboxEvent(id)` después del create/find | Sí | Si falla, queda pendiente para reconciliador | Idempotente por `tenantId_idempotencyKey` |
| `InboxProcessorService.enqueue` | `inboxEvent` persistido por webhook | `dispatcher.dispatchInboxEvent` / `dispatchBatchEvent` | Sí (después de persistir) | Catch en webhook controller → `inbox.dispatch_recoverable` | Idempotente por wamid |
| `MessageService.sendMedia` (attachment) | `attachment.create` dentro de transacción + `outboxEvent.create` | `dispatcher.dispatchMediaAttachment(attachment.id)` después del commit, si hay dispatcher | Sí (tras commit) | Log `[MessageService] media dispatch failed, recoverable by reconciler`; trabajo durable conservado | Reconciliador `reconcile` + claim condicional |
| `MessageService.sendLegacyMedia` | Delega en `sendMedia` | Hereda el dispatch post-commit por ID | Sí (tras commit) | Igual que `sendMedia` | Reconciliador `reconcile` + claim condicional |
| `MessageService.sendTemplate` | Adjunto de plantilla ya cargado a proveedor; no crea attachment pendiente de procesamiento | Sin dispatch post-commit de procesamiento de media | N/A | N/A | Reconciliador si quedara attachment elegible; flujo de plantilla no modificado |
| Webhook controller (inbox) | `inboxEvent.upsert` | `inboxProcessor.enqueue` | Sí (después de persistir) | Catch y log | Idempotente |

## 2. Verificación de invariantes

- La fila durable existe antes de despachar: **Sí** en todos los productores con dispatch (create/upsert/create completados antes de invocar el dispatcher).
- La transacción exterior terminó correctamente antes de invocar Cloud Tasks: **Sí** (dispatch fuera de `prisma.$transaction` / después del await).
- No se despachan trabajos de transacciones revertidas: **Sí** (dispatch solo tras await exitoso).
- Los efectos externos del dispatcher no se ejecutan dentro de una transacción de PostgreSQL: **Sí** (`CloudTasksDispatcher.dispatch` invoca `client.createTask` fuera de tx).
- Un fallo de dispatch no elimina el trabajo durable: **Sí** (el registro queda `queued`/`pending`).
- Un fallo de dispatch no provoca nueva creación del trabajo: **Sí** (dispatch no crea registros; idempotencia por clave).
- Un despacho duplicado no duplica efectos externos: **Sí** (claim condicional + idempotencia de Cloud Tasks / procesador).
- Los procesos en modo polling mantienen comportamiento compatible: **Sí** (dispatcher `undefined` cuando `BACKGROUND_EXECUTION_BACKEND !== 'cloud_tasks'`; polling sigue activo).

## 3. Mecanismo post-commit

No se creó un segundo outbox ni tabla de dispatch. Se reutiliza el patrón existente: persistencia durable primero, luego invocación del `BackgroundTaskDispatcher` (Cloud Tasks) fuera de la transacción, con catch que registra el fallo sin abortar la respuesta. El reconciliador (`reconcilePendingBackgroundTasks`) y los pollers recuperan señales perdidas.

No se simula post-commit mediante timers, fire-and-forget dentro de una transacción ni promesas no esperadas antes de la persistencia.

## 4. Media — implementado en W3.4 y validado en W3.5

`MessageService.sendMedia` crea el attachment dentro de la transacción y captura su ID. Después del commit, si existe dispatcher, invoca `dispatchMediaAttachment(attachment.id)`; si falla, registra el error y deja el attachment recuperable por `MessageMediaService.reconcile`. `sendLegacyMedia` hereda este comportamiento porque delega en `sendMedia`. `persistMessageWithOutbox` conserva la estrategia reconciliador-only. W3.5-E validó commit/rollback, fallo de dispatcher recuperable, claim único frente a señales concurrentes y recuperación real del reconciliador.

## 5. Riesgos residuales

- `sendTemplate` no utiliza dispatch post-commit de procesamiento de media; su adjunto se carga al proveedor antes de persistir el mensaje y no queda en la cola de attachments pendientes.
- `BackgroundTaskOutcome` sigue siendo semántica interna; los adaptadores mantienen `BackgroundTaskResult` para el contrato HTTP.
- Los dispatches no son transaccionales con la persistencia; un crash entre commit y dispatch se recupera por reconciliador (A20).
- Un duplicado concurrente de `/tasks/process-outbox` puede responder 500 `processing_failed` aunque el efecto se haya aplicado una sola vez (documentado en W3.5-G).