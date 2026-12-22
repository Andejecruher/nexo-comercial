# W3_RECONCILIATION_DESIGN.md — Reconciliación durable (W3.4)

**Estado:** W3.4 completado en alcance local/versionado. Sin cambios de esquema, dependencias ni despliegues.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Inventario del reconciliador efectivo

Archivo: `backend/src/services/tasks/background-task-reconciler.service.ts`.

Responsabilidades descubiertas (todas por ID, con `maxPerType` y `pageSize`):

| Tipo | Estado durable elegible | Orden | Lote | Límite total | Tenant | Despacho |
|---|---|---|---|---|---|---|
| Campaign | `queued`, `running`, `needs_review` | id asc | `pageSize` (≤50) | `maxPerType` (default 250) | system (runAsSystem) + tenant persistido en handler | `dispatchCampaign` |
| InboxEvent | `pending`, `failed` (retry due), `processing` (lease vencido/null) | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchInboxEvent` |
| OutboxEvent | `pending`, `failed` (retry due), `sending` (lease vencido/null) | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchOutboxEvent` |
| RealtimeOutboxEvent | `pending`, `failed`, `publishing` | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchRealtimeEvent` |
| BatchWindow / BatchWindowClaim | ventanas vencidas + claims sin completar | ready_at asc, phone asc | pageSize | maxPerType | system + tenant persistido | `dispatchBatchEvent` |
| ExportJob | `queued` | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchExportJob` |
| ConversationBulkJob | jobs con items `pending` | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchBulkJob` |
| Attachment | `pending`, `nextAttemptAt <= now`, `attempts < 5`, `messageId != null` | id asc | pageSize | maxPerType | system + tenant persistido | `dispatchMediaAttachment` |

## 2. Límites

- `maxPerType = env.TASKS_RECONCILE_MAX_PER_TYPE` (default 250).
- `pageSize = min(options.pageSize ?? 50, maxPerType)`.
- `reconcileType`: cursor keyset por `id` asc, fetch `pageSize + 1` para detectar más; corta al alcanzar `maxPerType` (`capped: true`).
- Backlog restante queda recuperable en ejecuciones posteriores.
- No se carga todo el backlog en memoria (página a página, hasta el límite).

## 3. Paginación

- Keyset por `id` (`id > cursor`) para todos los tipos. Batch windows usan keyset por tupla `(ready_at, phone, tenant_id, generation)` y no usan `OFFSET`. Esta corrección fue validada en W3.5-F con 10 pruebas PostgreSQL reales.
- Si las filas cambian de estado durante el recorrido, el cursor por id evita omisión permanente: los registros no despachados permanecen elegibles y se redescubren en la siguiente ejecución. La duplicación de señales no equivale a duplicación de efectos (claim condicional).

## 4. Fairness multi-tenant

- Descubrimiento cross-tenant exclusivamente en contexto `runAsSystem`, con proyección mínima (`select: { id }`).
- Orden global por `id`, no por tenant. Un tenant con muchas filas de IDs bajos puede recibir más señales por ejecución, pero el límite `maxPerType` acota el trabajo total y los claims condicionales evitan efectos duplicados.
- Fairness absoluta no se declara sin evidencia; el descubrimiento no introduce tablas ni cursores durables nuevos. La garantía de progreso entre tenants se sustenta en el límite por ejecución + idempotencia + reconciliador periódico.
- No se confunde fairness de despacho con cuota WhatsApp (cuota vive en su propio subsistema, W2-B6).

## 5. Recuperación de señales

- Trabajo persistido sin dispatch → redescubierto por reconciliador (R01).
- Fallo de dispatcher tras commit → trabajo conservado y recuperable (R02).
- Lease activo → no tratado como vencido (`staleBefore = now - 5min`).
- Lease vencido → recuperable según política durable.
- Incertidumbre → sin redrive automático inseguro (excluida de criterios de elegibilidad donde aplica).

## 6. Media post-commit (W3.4-D)

- Decisión: implementar dispatch post-commit mínimo en `MessageService.sendMedia` cuando el dispatcher existe, después del commit de la transacción, capturando el `attachment.id` creado. Fallo de dispatch no elimina el trabajo (log + reconciliador).
- `persistMessageWithOutbox` (mensajes con adjunto vía `sendMessage`) conserva la estrategia reconciliador-only; documentado como camino residual, recuperable por `MessageMediaService.reconcile`.
- No se introducen migraciones ni dependencias.

## 7. BackgroundTaskOutcome (W3.4-E)

- No se expandió mecánicamente. Los adaptadores conservan `BackgroundTaskResult` para el contrato HTTP; `BackgroundTaskOutcome` permanece disponible para semántica interna. No se detectó inconsistencia bloqueante que requiera cambio de contrato.
- `toBackgroundTaskResult` sigue siendo la proyección canónica.

## 8. Hallazgos antes/después

- Antes: reconciliador ya acotado por `maxPerType`/`pageSize` y keyset por id; batch windows con OFFSET (documentado).
- Después: sin cambios funcionales en el reconciliador; se añade dispatch post-commit de media en `sendMedia`; se preservan límites y compatibilidad.
- No se modificaron consultas de descubrimiento ni frecuencias.