# Matriz de persistencia durable de efectos externos · W2-B4-P

**Estado:** B4-P0/P1/P2 completados en diseño; sin cambios funcionales ni de esquema.
**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales existentes (sin commit).
**Migraciones verificadas:** 66 sobre PostgreSQL 16 aislado (laboratorio desechable).
**Fuentes de verdad:** `backend/prisma/schema.prisma`, migraciones versionadas 00000000000001..065, código efectivo, docs W2-A/B2/B3/B4.

## 1. Convenciones de lectura

- **Identidad de operación**: PK/UK que identifica la operación de negocio durable.
- **Tenant**: columna `tenantId` (FK `Tenant.id`, `onDelete: Cascade`) + contexto ALS `runWithTenant`.
- **Estado de procesamiento**: estado de la fila en la cola/worker.
- **Estado de negocio**: estado observable del recurso (mensaje, campaña, job).
- **Identidad de claim**: token/generación que distingue al dueño vigente del trabajo.
- **Contador de intentos**: número monotónico de intentos de procesamiento.
- **Identidad durable del intento histórico**: valor que sobrevive reinicio y permite identificar el intento que pudo ejecutar el efecto externo.
- **Identidad del efecto lógico**: clave que identifica el efecto de negocio (no el intento).
- Las columnas `claimToken` añadidas por la migración 65 (`conversation_bulk_items`, `export_jobs`) son **nullable, sin default ni backfill**; filas históricas quedan `NULL` y se tratan como "sin claim vigente" (reclamables por barrido de vencidos).

## 2. InboxEvent

Fuente: `backend/prisma/schema.prisma` `model InboxEvent` (migración 00000000000023/59/62/63).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `inbox_events` |
| Identidad de operación | `id` UUID (PK); `wamid` VARCHAR(255) UNIQUE (dedupe key de entrada) |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | `status InboxEventStatus`: `pending`, `processing`, `processed`, `failed`, `dead_lettered` |
| Estado de negocio | implícito en `status`/`messageId`; `message_id` UUID nullable → `messages.id` |
| Identidad de claim | `lockedBy` VARCHAR(255) nullable (debe guardar UUID único por claim, no `worker-<pid>`); lease comparado con reloj DB |
| Contador de intentos | `retryCount` Int default 0 |
| Identidad durable del intento histórico | **No existe columna dedicada**. Se reutiliza `lockedBy` (token UUID por claim) + `retryCount`. La fila en `processing` con `lockedBy=NULL`/vencido es reclamable. |
| Identidad del efecto lógico | `wamid` (entrada); no hay efecto saliente propio (inbox es entrada) |
| Campos de error | `lastError` Text nullable; `lastErrorAt` Timestamptz nullable |
| Metadatos persistidos | `payload` JsonB NOT NULL; `correlationId` VARCHAR(255); `idempotencyKey` VARCHAR(255); `batchGeneration` Int nullable; `ingestedAt` Timestamptz |
| Identificadores externos | `wamid` (Meta); `messageId` (interno) |
| Timestamps | `createdAt`, `processedAt`, `lockedAt`, `lastErrorAt`, `ingestedAt` |
| Índices | `phone`; `createdAt`; `(status, createdAt)`; `messageId`; `(phone, batchGeneration, status)`; `tenantId` |
| Restricciones | `wamid` UNIQUE; FK tenant Cascade |
| Reconciliadores | `background-task-reconciler` (inbox failed due / processing stale); `processEventById` |
| Retry | `retryCount` + `QUEUE_CONFIG.RETRY_DELAYS_SECONDS`; Cloud Tasks dispatch |
| Redrive | reconciliador HTTP `/tasks/reconcile`; dispatch por id |

**Evaluación B4-P:** Inbox **no** tiene estado durable de incertidumbre propio (solo `failed`/`dead_lettered`). La alternativa sin migración (`dead_lettered` + `lastError` con código `UNCERTAIN_OUTCOME` y no reintentar) es viable solo si se demuestra que el redrive no repite efectos inciertos y existe identidad durable de intento. Hoy la identidad durable del intento es **parcial** (`lockedBy` reutilizado, sin columna dedicada). Ver §5.1.

## 3. OutboxEvent

Fuente: `model OutboxEvent` (migración 00000000000004/59/62/63).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `outbox_events` |
| Identidad de operación | `id` UUID PK; UK `(tenantId, idempotencyKey)` `uq_outbox_events_tenant_idempotency_key` |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | `status OutboxEventStatus`: `pending`, `sending`, `sent`, `failed`, `dead_lettered` |
| Estado de negocio | `sentAt` Timestamptz nullable; `wamid` VARCHAR(255) nullable (id externo Meta) |
| Identidad de claim | `lockedBy` VARCHAR(255) nullable (UUID por claim tras B2); lease con reloj DB |
| Contador de intentos | `retryCount` Int default 0 |
| Identidad durable del intento histórico | `lockedBy` (token UUID por claim) + `retryCount`. La fila en `sending` con token vencido es reclamable. No hay columna `attemptCount` separada; `retryCount` actúa como generación. |
| Identidad del efecto lógico | `(tenantId, idempotencyKey)` (clave lógica del mensaje); `wamid` es el id externo una vez confirmado |
| Campos de error | `lastError` Text nullable |
| Metadatos persistidos | `payload` JsonB NOT NULL; `phone` VARCHAR(30); `conversationId` UUID nullable |
| Identificadores externos | `wamid` (Meta WhatsApp) |
| Timestamps | `createdAt`, `sentAt`, `nextRetryAt`, `lockedAt` |
| Índices | `phone`; `(status, nextRetryAt)`; `conversationId`; `tenantId` |
| Restricciones | UK `(tenantId, idempotencyKey)`; FK tenant Cascade |
| Reconciliadores | `background-task-reconciler` (pending/failed due/sending stale); outbox processor `processEventById`, `sendAndCheckpoint` |
| Retry | backoff `QUEUE_CONFIG.RETRY_DELAYS_SECONDS` hasta `MAX_RETRIES`; `failed` reintentable, `dead_lettered` terminal |
| Redrive | reconciliador HTTP; Cloud Tasks dispatch por id |

**Evaluación B4-P:** Outbox satisface incertidumbre durable mediante `dead_lettered` + `Message.meta.deliveryState='uncertain'` (raw `UPDATE messages`). La incertidumbre se persiste en la misma transacción que detecta el fallo de transporte. Reconciliación por `wamid`/webhook. Requiere fencing por token (implementado B2). **Aceptable con deuda**: no hay identidad durable de intento separada del claim (reutiliza `retryCount`); si PostgreSQL cae a la vez que el proveedor acepta, la fila queda en `sending` y el barrido la reclama (posible duplicado solo si el request sigue vivo, mitigado por fencing). No se requiere migración.

## 4. Message

Fuente: `model Message` (migración 00000000000050/59/62/63).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `messages` |
| Identidad de operación | `id` UUID PK |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | N/A (dominio); el estado de entrega vive en `MessageStatus` y en `meta.deliveryState` |
| Estado de negocio | `meta` JsonB default `{}`; `meta.deliveryState` ∈ {`pending`,`sending`,`sent`,`failed`,`uncertain`}; `meta.deliveryErrorCode` |
| Identidad de claim | indirecta vía `OutboxEvent.lockedBy` |
| Contador de intentos | indirecto vía `OutboxEvent.retryCount` |
| Identidad durable del intento histórico | `externalMessageId` VARCHAR(255) nullable (wamid) y `idempotencyKey` VARCHAR(255) nullable |
| Identidad del efecto lógico | `idempotencyKey` (UK por tenant); `externalMessageId` (wamid) |
| Campos de error | `meta.deliveryErrorCode`, `meta.deliveryState` |
| Metadatos persistidos | `meta` JsonB; `messageType`; `attachmentId`; `sendByUserId`; `ticketId` |
| Identificadores externos | `externalMessageId` (wamid Meta); `idempotencyKey` |
| Timestamps | `createdAt` |
| Índices | `(conversationId, createdAt, id)`; `(conversationId, direction, createdAt)`; `(ticketId, createdAt, id)`; `externalMessageId`; `sendByUserId`; `ticketId`; `tenantId` |
| Restricciones | UK `(tenantId, idempotencyKey)` `uq_messages_tenant_idempotency_key`; FK tenant Cascade |
| Reconciliadores | outbox checkpoint enlaza `wamid` a `Message.externalMessageId` vía `bindProviderMessageId` |
| Retry | vía OutboxEvent |
| Redrive | vía outbox |

**Evaluación B4-P:** `Message` no requiere migración; la incertidumbre se proyecta en `meta` (JsonB) sin cambio de esquema. Compatibilidad histórica: filas viejas con `meta={}` se tratan como `pending`/desconocido.

## 5. ConversationBulkItem

Fuente: `model ConversationBulkItem` (migración 00000000000030 + 065).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `conversation_bulk_items` |
| Identidad de operación | `id` UUID PK; UK `(jobId, conversationId)` |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | `status` String default `pending` (valores observados: `pending`, `running`, `processed`, `failed`, `uncertain`) |
| Estado de negocio | `error` Text nullable |
| Identidad de claim | `claimToken` VARCHAR(64) nullable (migración 65, sin default/backfill) + `claimedAt` Timestamptz nullable |
| Contador de intentos | **No existe** `attemptCount`. Solo `claimedAt` + `claimToken`. |
| Identidad durable del intento histórico | `claimToken` (nullable) es el token del claim vigente. Filas históricas (pre-65) tienen `NULL` → sin claim vigente, reclamables por barrido. |
| Identidad del efecto lógico | `(jobId, conversationId)` (UK) identifica el trabajo individual; el efecto `send_message` delega en outbox con clave `bulk-<itemId>` |
| Campos de error | `error` Text nullable |
| Metadatos persistidos | ninguno adicional; el padre `ConversationBulkJob` guarda `payload`, `payloadHash`, `requestKey` |
| Identificadores externos | N/A (el envío delega en OutboxEvent con `bulk-<itemId>`) |
| Timestamps | `claimedAt` |
| Índices | `(status, claimedAt)`; `tenantId` |
| Restricciones | UK `(jobId, conversationId)`; FK `jobId` → `conversation_bulk_jobs.id` (Cascade); FK tenant Cascade |
| Reconciliadores | `background-task-reconciler` (jobs con items `pending`); bulk worker `processBulkJob` |
| Retry | sin replay automático tras `uncertain`; item `failed`/`uncertain` visible |
| Redrive | dispatch por job id; claim por item con token |

**Evaluación B4-P:** Bulk **requiere atención**: no hay `attemptCount` ni identidad durable de intento histórico separada del claim. `claimToken` (migración 65) es la identidad del claim vigente pero se **elimina** (set NULL) al finalizar/liberar (ver §7). La incertidumbre se persiste como `status='uncertain'` string. El reporte B4-R afirmó "carece de identidad de intento" porque:

1. Antes de la migración 65 no existía `claimToken` en `conversation_bulk_items` ni en `export_jobs`.
2. El reporte B4-R se redactó cuando la migración 65 estaba **pendiente** (no aplicada) en el esquema efectivo de la base de desarrollo (65/66).
3. `claimToken` es identidad de **claim vigente**, no identidad **durable del intento histórico**: se limpia en finalización/fallo/expiración y se reemplaza en nueva adquisición. No es un contador monotónico (`attempts`) ni sobrevive como historial del intento que pudo haber ejecutado el efecto.
4. No hay `attemptCount` ni generación monotónica; `claimedAt` es timestamp (reloj de app/DB) y puede colisionar o perderse.

**Conclusión:** `claimToken` se **conserva** como identidad del claim vigente (fencing), pero **no** sustituye identidad durable del intento histórico ni contador de intentos. Para satisfacer el invariante 2 (identidad del intento que puede ejecutar el efecto) se requiere persistencia adicional mínima (ver §9 propuesta B/P2). Un índice parcial `(status, claimedAt)` **no** es sustituto de identidad de intento.

## 6. ExportJob

Fuente: `model ExportJob` (migración 00000000000009 + 065).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `export_jobs` |
| Identidad de operación | `id` UUID PK |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | `status ExportJobStatus`: `queued`, `processing`, `ready`, `failed`, `expired` |
| Estado de negocio | `completedAt`, `expiresAt`, `rowCount`, `filePath` (GCS object name), `driveFileId`, `driveFilename`, `driveFolderId` |
| Identidad de claim | `claimToken` VARCHAR(64) nullable (migración 65) |
| Contador de intentos | **No existe** `attemptCount` |
| Identidad durable del intento histórico | `claimToken` (nullable) del claim vigente; filas históricas `NULL`. `updatedAt` se usa como proxy de actividad por el watchdog. |
| Identidad del efecto lógico | `id` (job) + tenant; el artefacto se identifica por `filePath` (path determinista) y/o `driveFileId` |
| Campos de error | `errorCode` VARCHAR(80) nullable; `lastError` Text nullable |
| Metadatos persistidos | `filtersJson` JsonB; `scopeSnapshot` JsonB; `module` ExportModule; `downloadTokenHash` VARCHAR(64); `downloadTokenExpiresAt`; `downloadTokenConsumedAt`; `requestedByUserId`; `requestedAt` |
| Identificadores externos | `filePath` (GCS object name `{tenantId}/exports/<module>/<file>`); `driveFileId`; `driveFolderId` |
| Timestamps | `requestedAt`, `expiresAt`, `completedAt`, `createdAt`, `updatedAt`, `downloadTokenExpiresAt`, `downloadTokenConsumedAt` |
| Índices | `(requestedByUserId, createdAt)`; `(status, expiresAt)`; `(status, completedAt)`; `tenantId` |
| Restricciones | FK tenant Cascade; FK `requestedByUserId` → users |
| Reconciliadores | `ExportProcessorService.processJobById`, `reconcile`, `markReady`, `markFailed`, watchdog 900 s |
| Retry | sin replay automático de `processing`; watchdog marca `failed`/expira |
| Redrive | reconciliador HTTP `/tasks/reconcile` (solo `queued`) |

**Evaluación B4-P:** Export **requiere atención**: no hay `attemptCount` ni `uncertainAt`. La incertidumbre se deriva de `status='processing'` + `updatedAt` + watchdog. El watchdog **no** debe convertir una operación externa incierta en reintento ciego: debe reconciliar el objeto GCS por path determinista antes de marcar `failed` o borrar. La identidad del artefacto (`filePath`) ya es durable y permite recuperación; el claim (`claimToken`) se conserva como fencing. Ver §9 propuesta.

## 7. Claim token: ciclo de vida (bulk/export)

Decisión explícita sobre `claimToken` (migración 65) para bulk y export:

| Evento | Comportamiento del claimToken | Justificación |
|---|---|---|
| Finalización exitosa | Se establece `NULL` (liberación condicional por token) | El trabajo ya no está reclamado; el token no debe permitir escrituras tardías. |
| Fallo terminal | Se establece `NULL` | Evita que un dueño viejo reabra el registro. |
| Expiración (watchdog/barrido) | Se establece `NULL` de forma condicional por token | Solo el dueño vigente o el barrido de vencidos libera. |
| Nueva adquisición | Se reemplaza por un UUID nuevo | Distingue el nuevo dueño del viejo. |
| Reconciliación | Se lee para verificar ownership; si vencido, se reclama con token nuevo | No se reutiliza el token viejo. |
| Reinicio | Persiste en DB (no en memoria); sobrevive reinicio | Permite detectar escrituras tardías post-reinicio. |

**Distinciones que no deben confundirse:**

- **Identidad de ownership vigente** = `claimToken` actual (nullable, reemplazable).
- **Identidad durable del intento histórico** = valor que identifica el intento que pudo ejecutar el efecto externo y sobrevive finalización (hoy **ausente** en bulk/export; se propone añadirlo solo donde sea indispensable).
- **Identidad del efecto lógico** = clave de negocio (`(jobId, conversationId)`, `id` de job, `idempotencyKey`, `filePath`).
- **Contador de intentos** = número monotónico de claims (hoy **ausente** en bulk/export).

## 8. AiToolCall

Fuente: `model AiToolCall` (migración 00000000000056).

| Dimensión | Valor efectivo |
|---|---|
| Tabla | `ai_tool_calls` |
| Identidad de operación | `id` UUID PK |
| Tenant | `tenant_id` UUID NOT NULL FK Tenant |
| Estado de procesamiento | `status AIToolCallStatus`: `running`, `completed`, `failed`, `blocked` |
| Estado de negocio | `outputPayload` JsonB nullable; `errorMessage` Text nullable; `durationMs` Int nullable |
| Identidad de claim | **No existe**. Hereda turno FSM (`ConversationMeta.fsmLockToken`/`version`). |
| Contador de intentos | **No existe**. |
| Identidad durable del intento histórico | **No existe**. Solo `runId` + `createdAt`. |
| Identidad del efecto lógico | `runId` + `toolId` + `toolName`; no hay clave de idempotencia del proveedor. |
| Campos de error | `errorMessage` Text nullable |
| Metadatos persistidos | `inputPayload` JsonB default `{}`; `outputPayload` JsonB nullable |
| Identificadores externos | N/A (la herramienta externa puede tener su propio id, no persistido) |
| Timestamps | `createdAt`, `finishedAt` |
| Índices | `(runId, createdAt)`; `toolId`; `status`; `tenantId` |
| Restricciones | FK `runId` → `ai_runs.id` Cascade; FK `toolId` → `ai_tools.id` Cascade; FK tenant Cascade |
| Reconciliadores | ninguno dedicado |
| Retry | `AiRuntimeFactory` reintenta fallos transitorios al llamar al LLM; no hay retry de tool externa POST |
| Redrive | reejecución del turno (riesgo de duplicación de efecto) |

**Evaluación B4-P:** AiToolCall **no** satisface los invariantes para herramientas de escritura externa: no hay estado `uncertain`, no hay identidad de intento, no hay reconciliador. La alternativa sin migración (`status='failed'` + `errorMessage` con código `UNCERTAIN_EXTERNAL_EFFECT`) es viable solo si el retry distingue ese código de un fallo recuperable y el orquestador no reejecuta la herramienta de escritura incierta. Hoy el orquestador **no** distingue ese código y la reejecución del turno puede repetir la tool. Se requiere propuesta mínima (ver §9).

## 9. Propuesta de persistencia adicional (Migration Gate)

### 9.1 InboxEvent — alternativa sin migración (preferida)

- Reutilizar `status='dead_lettered'` + `lastError` con código `UNCERTAIN_OUTCOME`.
- No reintentar automáticamente filas `dead_lettered` con ese código (el reconciliador debe filtrarlas).
- Agregar identidad durable de intento reutilizando `lockedBy` (ya UUID por claim) y `retryCount`; **no** añadir columna.
- Condición de aprobación: demostrar que el redrive no repite efectos inciertos y que existe próxima acción de reconciliación/revisión. Si no se demuestra, migración mínima: añadir `outcome VARCHAR(40) nullable` con código (`UNCERTAIN_OUTCOME`) e índice parcial `(status, outcome)` donde `outcome IS NOT NULL`. Justificación individual en §10.

### 9.2 ConversationBulkItem — migración mínima propuesta (condicional)

**No se aprueba automáticamente `attemptCount`.** Justificación individual:

- El invariante no satisfecho es la **identidad del intento que puede ejecutar el efecto** (invariante 2) y el **registro durable de intención antes del efecto externo** (invariante 4) para acciones bulk no mensajeras.
- `claimToken` ya cubre fencing de ownership (invariante 5) y sobrevive reinicio (invariante 7).
- La incertidumbre ya se persiste como `status='uncertain'` (invariante 6) y sobrevive reinicio (invariante 8).
- Lo que falta: distinguir **qué intento** ejecutó (o pudo ejecutar) el efecto, para reconciliación y revisión humana (invariante 11) y compatibilidad histórica (invariante 12).
- `attemptCount` (Int, default 0) sería la generación monotónica análoga a `CampaignRecipient.attempts` y `Attachment.attempts`, permitiendo condicionar escrituras tardías por generación, no solo por token.

**Alternativa sin migración:** reutilizar `claimedAt` + `claimToken` como identidad del claim vigente y aceptar que la identidad del intento histórico se deriva del token + timestamp. Esto es suficiente si se demuestra que el token se conserva (no se limpia) tras finalización/incertidumbre. **Hoy el token se limpia en finalización**, por lo que la identidad del intento histórico se pierde → se requiere migración o cambio de política (conservar el token del intento que ejecutó el efecto en una columna separada).

**Propuesta mínima si se autoriza:** añadir `attemptNumber Int?` (nullable, sin default) que se setea una sola vez al primer claim y **no se limpia** (a diferencia de `claimToken` que se limpia en finalización). Índice parcial `(status, claimedAt)` solo si el barrido lo requiere con evidencia `EXPLAIN`. Ver §10.

### 9.3 ExportJob — migración mínima propuesta (condicional)

**No se aprueba automáticamente `attemptCount` + `uncertainAt`.**

- `claimToken` ya cubre fencing (invariante 5) y sobrevive reinicio (invariante 7).
- La incertidumbre se deriva de `status='processing'` + `updatedAt` + watchdog (invariante 6 parcial).
- Lo que falta: (a) identidad durable del intento histórico (el token se limpia en finalización); (b) timestamp explícito de cuándo se detectó incertidumbre (`uncertainAt`) para que el watchdog no convierta en reintento ciego.
- El watchdog **no** debe reintentar ciegamente: debe reconciliar el objeto GCS por `filePath` (path determinista) antes de marcar `failed` o borrar. `filePath` ya es identidad durable del artefacto (invariante 1).
- `uncertainAt` (Timestamptz nullable) permitiría al watchdog distinguir "processing reciente" de "processing incierto por timeout" y evitar reintentos ciegos.

**Propuesta mínima si se autoriza:** añadir `uncertainAt Timestamptz?` nullable (sin default). `attemptCount` solo si se demuestra que el contador monotónico es indispensable para fencing de escrituras tardías del upload/watchdog; hoy el fencing se hace por `claimToken`, por lo que `attemptCount` es **diferible**. Ver §10.

### 9.4 AiToolCall — propuesta mínima (condicional)

- Alternativa sin migración: reutilizar `status='failed'` + `errorMessage` con código `UNCERTAIN_EXTERNAL_EFFECT` y asegurar que el retry distingue ese código.
- Condición de aprobación: demostrar que (a) el retry distingue el código de un fallo recuperable; (b) el orquestador no reejecuta la herramienta de escritura incierta; (c) la reejecución de conversaciones/etapas no duplica el efecto lógico; (d) existe identidad durable de la llamada (hoy `runId`+`createdAt`, insuficiente); (e) la evidencia sobrevive reinicio; (f) existe política de reconciliación/revisión.
- Si no se demuestra, migración mínima: añadir `outcome VARCHAR(40) nullable` (códigos `confirmed_success`, `confirmed_retryable_failure`, `confirmed_permanent_failure`, `uncertain`, `not_started`, `ownership_lost`) y `attemptId UUID?` nullable que identifique el intento durable. Índice `(status, outcome)` parcial donde `outcome IS NOT NULL`. Ver §10.

### 9.5 GCS y Google Drive — sin migración (aprobado evaluar)

- Identidad por tenant + operación + intento mediante **convenciones de path** y metadatos del objeto, no por tabla.
- GCS: path determinista `{tenantId}/exports/<module>/<file>` (export) y `{tenantId}/conversations/<line>/<conversation>/<filename>` (media). Generaciones de objetos GCS (`generation`/`metageneration`) como precondición de escritura (`If-Generation-Match`) para prevenir sobrescrituras tardías.
- Drive: no asumir unicidad por nombre de archivo; usar `fileId` (ya persistido en `ExportJob.driveFileId`) como identidad oficial; `folderId` + `filename` no son suficientes.
- Reconciliación por path determinista + tenant; no ejecutar cleanup destructivo sin demostrar tenant + intento + claim.
- Publicación de referencias mediante fencing: `markReady` solo si `claimToken` coincide y el objeto existe (verificación por `stat`/`getMetadata`).

### 9.6 Outbox, campañas y media — verificación de invariantes

| Modelo | Identidad operación | Tenant | Identidad intento | Evidencia de inicio | Incierto durable | Id externo | Motivo | Próxima acción | Reconciliación | Veredicto |
|---|---|---|---|---|---|---|---|---|---|---|
| OutboxEvent | Sí (id + UK tenant/idempotencyKey) | Sí | Parcial (retryCount) | Parcial (wamid post-send) | Sí (dead_lettered + deliveryState) | Sí (wamid) | Sí (lastError) | Terminal | Parcial (wamid/webhook) | Aceptable con deuda |
| CampaignRecipient | Sí (id) | Sí (heredado campaña) | Sí (attempts) | No | Sí (dispatchState='uncertain') | Sí (messageId) | Sí (errorCode) | needs_review | Sí (webhook) | Aceptable |
| Attachment (media) | Sí (id) | Sí | Sí (attempts) | Parcial (storageKey) | Parcial (recover) | Sí (storageKey/providerMediaId) | Sí (lastErrorCode) | recover/reconcile | Sí (path determinista) | Aceptable con deuda |
| RealtimeOutboxEvent | Sí (id) | Sí | Parcial (attempts) | No | Parcial (failed/dead_lettered) | No (eventId en payload) | Sí (lastError) | dispatch | Parcial (eventId) | Aceptable con deuda |
| InboxEvent | Sí (id + wamid) | Sí | Parcial (lockedBy/retryCount) | No | No (solo failed/dead_lettered) | No (wamid entrada) | Sí (lastError) | retry | No | Requiere migración o alternativa sin migración |
| ConversationBulkItem | Sí (id + UK jobId/conversationId) | Sí | No (solo claimToken) | No | Sí (status='uncertain') | N/A (delega outbox) | Sí (error) | manual | No | Requiere migración o cambio de política |
| ExportJob | Sí (id) | Sí | No (solo claimToken) | Parcial (processing) | Parcial (processing+watchdog) | Sí (filePath/driveFileId) | Sí (errorCode/lastError) | watchdog/markFailed | Sí (path determinista) | Requiere migración o cambio de política |
| AiToolCall | Sí (id) | Sí (heredado) | No | No | No | No | Parcial (errorMessage) | ninguna | No | Requiere migración o alternativa sin migración |
| GCS/Drive artefactos | Parcial (path/id) | Sí | No | No | No | Sí (path/fileId) | No | manual | Parcial | Sin migración; reconciliación por path |

## 10. Justificación individual de campos/índices propuestos

### InboxEvent (alternativa sin migración preferida; migración solo si falla la alternativa)

| Campo | Tipo Prisma | Tipo PG | Nullable | Default | Índice | Justificación | Invariante |
|---|---|---|---|---|---|---|---|
| `outcome` (solo si se autoriza migración) | `String?` | `VARCHAR(40)` | Sí | null | parcial `(status, outcome) WHERE outcome IS NOT NULL` | Código de resultado (`UNCERTAIN_OUTCOME`) distinguible de fallo recuperable/permanente; permite reconciliación filtrada | 6, 11 |
| Alternativa sin migración: `lastError` con código `UNCERTAIN_OUTCOME` + `status='dead_lettered'` | — | — | — | — | existente `(status, createdAt)` | Reutiliza estructura existente; el reconciliador filtra por código en `lastError` | 6, 11 |

### ConversationBulkItem

| Campo | Tipo Prisma | Tipo PG | Nullable | Default | Índice | Justificación | Invariante |
|---|---|---|---|---|---|---|---|
| `attemptNumber` (propuesto, condicional) | `Int?` | `INTEGER` | Sí | null | ninguno obligatorio; parcial `(status, claimedAt)` solo con evidencia EXPLAIN | Identidad durable del intento histórico que **no** se limpia (a diferencia de `claimToken`); permite fencing por generación y reconciliación post-reinicio | 2, 4, 11, 12 |
| Alternativa sin migración: conservar `claimToken` tras finalización (cambio de política) | — | — | — | — | existente `(status, claimedAt)` | Reutiliza columna existente; cambia semántica de limpieza. Riesgo: el token queda reutilizable como handle de escritura tardía. | 2, 11 |

### ExportJob

| Campo | Tipo Prisma | Tipo PG | Nullable | Default | Índice | Justificación | Invariante |
|---|---|---|---|---|---|---|---|
| `uncertainAt` (propuesto, condicional) | `DateTime?` | `TIMESTAMPTZ(6)` | Sí | null | ninguno obligatorio; existente `(status, updatedAt)` | Timestamp explícito de detección de incertidumbre; permite al watchdog distinguir processing reciente vs incierto y evitar reintento ciego | 6, 7, 11 |
| `attemptNumber` (diferible) | `Int?` | `INTEGER` | Sí | null | ninguno | Solo si se demuestra indispensable para fencing de escrituras tardías del upload/watchdog; hoy fencing por `claimToken` | 2, 5 |

### AiToolCall

| Campo | Tipo Prisma | Tipo PG | Nullable | Default | Índice | Justificación | Invariante |
|---|---|---|---|---|---|---|---|
| `outcome` (propuesto, condicional) | `String?` | `VARCHAR(40)` | Sí | null | parcial `(status, outcome) WHERE outcome IS NOT NULL` | Código de resultado distinguible de fallo recuperable; permite reconciliación filtrada y evita reejecución ciega | 6, 11 |
| `attemptId` (propuesto, condicional) | `Uuid?` | `UUID` | Sí | null | ninguno | Identidad durable del intento (turno+tool) que sobrevive reinicio; hoy ausente | 1, 2, 7 |

### GCS/Drive (sin migración)

| Elemento | Convención | Justificación | Invariante |
|---|---|---|---|
| Path de objeto GCS | `{tenantId}/exports/<module>/<file>.<ext>` (export); `{tenantId}/conversations/<line>/<conversation>/<filename>` (media) | Identidad estable por tenant+operación; permite reconciliación y prevención de sobrescrituras | 1, 4, 8 |
| Precondición de escritura GCS | `If-Generation-Match` (generación 0 para crear, generación actual para actualizar) | Previene sobrescrituras tardías por dueño obsoleto | 5, 10 |
| Drive `fileId` | persistido en `ExportJob.driveFileId` | Identidad oficial del proveedor; el nombre de archivo no garantiza unicidad | 1, 11 |
| Sin cleanup destructivo | no borrar sin demostrar tenant + intento + claim | Evita pérdida de artefactos por dueño obsoleto | 8, 11 |

## 11. Restricciones de diseño (invariantes B4-P1)

1. Identidad durable del efecto lógico.
2. Identidad del intento que puede ejecutar el efecto.
3. Tenant propietario verificable.
4. Registro durable de intención antes del efecto externo.
5. Ownership vigente al iniciar la ejecución.
6. Diferenciación entre resultado confirmado e incierto.
7. Recuperación tras reinicio.
8. Recuperación tras pérdida de PostgreSQL.
9. Prevención de reenvíos automáticos inseguros.
10. Reconciliación compatible con fencing.
11. Evidencia suficiente para revisión humana.
12. Compatibilidad con datos históricos.

**Reglas de diseño obligatorias:**

- No mantener transacciones PostgreSQL abiertas durante llamadas externas.
- No declarar exactly-once sin garantías demostrables del proveedor.
- No depender de poder escribir incertidumbre después de ejecutar el efecto: la incertidumbre debe poder identificarse con información persistida **antes** del efecto (fila en `sending`/`processing` + claim + timestamp).
- PostgreSQL puede caer inmediatamente después de que el proveedor reciba la solicitud: la recuperación identifica la operación potencialmente ejecutada con la fila persistida antes del efecto.
- La incertidumbre se persiste **dentro** de la misma transacción que detecta el fallo de transporte cuando la base sigue disponible; si la base cae a la vez, la fila queda en `sending`/`processing` y el barrido de vencidos la reclama según política.

## 12. Estrategias evaluadas (A/B/C + híbrida)

### A. Reutilización completa de estructuras existentes

- **Garantías alcanzables:** fencing por token (bulk/export ya tienen claimToken), incertidumbre durable en outbox/campaña/bulk/media/export, recuperación por barrido de vencidos, compatibilidad histórica total.
- **Garantías no alcanzables:** identidad durable del intento histórico en bulk/export/inbox/AI tools; timestamp explícito de incertidumbre en export; estado `uncertain` distinguible en InboxEvent/AiToolCall; reconciliación automática de artefactos GCS por dueño obsoleto.
- **Modelos afectados:** ninguno (sin cambios).
- **Complejidad:** baja.
- **Impacto sobre servicios:** ninguno.
- **Riesgo de duplicidad:** medio (escrituras tardías por dueño obsoleto posibles en bulk/export por pérdida de token en finalización).
- **Impacto multi-tenant:** ninguno (sin cambios).
- **Rendimiento:** sin impacto.
- **Compatibilidad:** total.
- **Recuperación:** parcial (barrido por vencimiento).
- **Rollback:** trivial.

### B. Persistencia específica mediante migraciones aditivas por modelo

- **Garantías alcanzables:** todas las de A + identidad durable del intento histórico + timestamp de incertidumbre + estado distinguible + reconciliación automática.
- **Garantías no alcanzables:** exactly-once (no demostrable sin garantías del proveedor); reconciliación total de GCS/Drive (requiere verificación de objeto).
- **Modelos afectados:** InboxEvent (opcional), ConversationBulkItem, ExportJob, AiToolCall.
- **Complejidad:** media.
- **Impacto sobre servicios:** medio (condiciones de escritura adicionales).
- **Riesgo de duplicidad:** bajo (fencing por generación).
- **Impacto multi-tenant:** bajo (columnas aditivas nullable).
- **Rendimiento:** bajo (índices parciales opcionales).
- **Compatibilidad:** alta (expand/contract, sin backfill).
- **Recuperación:** alta.
- **Rollback:** revertir código primero, conservar columnas.

### C. Registro central de efectos externos

- **Garantías alcanzables:** uniformidad de nombres/interfaces.
- **Garantías no alcanzables:** no aporta garantías adicionales sobre A/B; introduce una segunda fuente de verdad y riesgo de inconsistencia con las tablas de dominio.
- **Modelos afectados:** todos.
- **Complejidad:** alta.
- **Impacto sobre servicios:** alto.
- **Riesgo de duplicidad:** medio-alto (dos fuentes de verdad).
- **Impacto multi-tenant:** alto (nueva tabla con tenant).
- **Rendimiento:** impacto en hot path.
- **Compatibilidad:** baja (requiere backfill y sincronización).
- **Recuperación:** compleja.
- **Rollback:** complejo.

**Estrategia recomendada: híbrida (A donde baste, B donde sea indispensable).** No se propone tabla central (C) únicamente para uniformar nombres o interfaces. Priorizar reutilización de estructuras existentes (outbox/campaña/media ya satisfacen los invariantes con deuda aceptable) y añadir persistencia específica solo donde el gate lo exija (bulk identidad de intento, export timestamp de incertidumbre, inbox/AI estado distinguible).

## 13. Máquina de estados y recuperación (conceptual)

Estados conceptuales (no implican enums adicionales):

- `pending` (operación pendiente)
- `claimed` (claim adquirido)
- `intent_recorded` (intención durable registrada)
- `effect_possibly_started` (efecto posiblemente iniciado)
- `confirmed_success`
- `confirmed_retryable_failure`
- `confirmed_permanent_failure`
- `uncertain` (resultado incierto)
- `ownership_lost`
- `reconciling`
- `resolved_authorized`

Transiciones por integración:

| Integración | pending→claimed | claimed→intent_recorded | intent→effect_started | effect→confirmed_success | effect→confirmed_retryable_failure | effect→confirmed_permanent_failure | effect→uncertain | claimed→ownership_lost | uncertain→reconciling | reconciling→resolved |
|---|---|---|---|---|---|---|---|---|---|---|
| Outbox | claimOutboxEvent | update status='sending' | POST Meta | status='sent'+wamid | status='failed'+backoff | status='dead_lettered' | status='dead_lettered'+deliveryState='uncertain' | OwnershipLostError | wamid/webhook | manual/reconciliador |
| Campaña | claim recipient | dispatchState='sending' | POST Meta | dispatchState='accepted' | dispatchState='queued'+backoff | dispatchState='failed' | dispatchState='uncertain' | claim expirado | webhook/estado | needs_review |
| Bulk | claim item | status='running' | servicio dominio/outbox | status='processed' | status='failed' | status='failed' | status='uncertain' | claim expirado | manual/inspección | manual |
| Media | claim attachment | processingState='processing' | descarga/upload | processingState='ready' | reintentar | processingState='failed' | recover path | claim expirado | reconcile path | recover |
| Export | claim job | status='processing' | upload GCS | status='ready' | status='failed' | status='failed'/'expired' | processing+watchdog | claim expirado | path determinista | markFailed/markReady |
| Inbox | claim event | status='processing' | orquestador/IA | status='processed' | status='failed' | status='dead_lettered' | dead_lettered+UNCERTAIN_OUTCOME | claim expirado | manual/reconciliador | manual |
| AiToolCall | (heredado FSM) | status='running' | tool externa | status='completed' | status='failed' (recuperable) | status='failed' (permanente) | status='failed'+UNCERTAIN_EXTERNAL_EFFECT | lease vencido | manual/reconciliador | manual |

**Transiciones atómicas:** claim + incremento de generación (una sola sentencia); cierre por token (UPDATE condicional con `count` verificado); renovación de lease.

**Transiciones que exigen fencing:** toda escritura de cierre (éxito/fallo/incierto) y renovación de lease. El efecto externo **nunca** ocurre dentro de una transacción con locks de fila retenidos.

**Transición que precede a la llamada externa:** `intent_recorded` (fila en `sending`/`processing` + claim persistido) debe existir antes del POST/PUT/upload.

**Estados que permiten retry:** `pending`, `failed` (recuperable), `queued`.

**Estados que impiden retry:** `sent`/`ready`/`processed`/`completed` (éxito), `dead_lettered`/`uncertain`/`failed` permanente (terminal), `ownership_lost`.

**Tras reinicio:** filas en `sending`/`processing`/`claimed` se recuperan por barrido de vencidos; inciertas no se reenvían; claims vencidos se reclaman.

**Tras fallo de PostgreSQL:** si la base cae antes del efecto, no se ejecuta; si cae después, la fila queda en `sending`/`processing` y el barrido la reclama; la incertidumbre se identifica por la fila persistida antes del efecto.

## 14. Fault injection (escenarios 5, 13, 18, 21)

### Escenario 5 — PostgreSQL no disponible después de ejecutar un efecto

- **Escenario exacto:** el proveedor acepta la operación (Meta devuelve wamid / GCS acepta upload / export sube objeto) y PostgreSQL deja de estar disponible antes de persistir el vínculo local (`wamid`, `storageKey`, `ready`).
- **Garantía que debe demostrar:** la operación no se reintenta ciegamente; la fila queda en `sending`/`processing` con claim vencido; al recuperar PostgreSQL se reconcilia por id externo/path determinista; no se duplica el efecto.
- **Estado inicial:** fila en `sending`/`processing` con claim vigente y payload persistido.
- **Punto de fallo:** entre la respuesta del proveedor y el `UPDATE` de cierre (commit local).
- **Evidencia durable requerida:** fila `sending`/`processing` + claim + timestamp + payload + idempotencyKey; id externo si se alcanzó a persistir.
- **Cantidad de efectos externos permitidos:** 1 (el ya ejecutado); 0 adicionales hasta reconciliación.
- **Comportamiento tras reinicio:** la fila queda reclamable por barrido de vencidos; el nuevo dueño verifica evidencia (wamid/webhook/path) antes de reemitir; si no hay evidencia, queda en revisión.
- **Método de verificación:** prueba de integración con proxy que corta PostgreSQL tras respuesta del proveedor simulado; aserción de estado final y número de llamadas al proveedor (≤1).

### Escenario 13 — Reinicio con resultado incierto

- **Escenario exacto:** el worker muere (SIGKILL/OOM) mientras una operación está en `sending`/`processing` con claim vigente; al reiniciar, la operación puede haberse ejecutado en el proveedor.
- **Garantía que debe demostrar:** no se reenvía automáticamente; la fila sobrevive con estado incierto o reclamable; el barrido no reemite sin reconciliación; la evidencia (payload, claim, timestamp, id externo si existe) persiste.
- **Estado inicial:** fila en `sending`/`processing` con claim vigente.
- **Punto de fallo:** muerte del proceso entre inicio del efecto y cierre.
- **Evidencia durable requerida:** fila + claim + timestamp + payload + (wamid/path si se persistió).
- **Cantidad de efectos externos permitidos:** 0 adicionales hasta reconciliación; el efecto original cuenta como 1.
- **Comportamiento tras reinicio:** el nuevo proceso reclama la fila solo cuando el lease vence; verifica evidencia antes de reemitir; si no hay evidencia, queda en revisión (no reintento ciego).
- **Método de verificación:** matar proceso con trabajos activos, reiniciar, aserción de estado final y número de llamadas al proveedor simulado.

### Escenario 18 — Herramienta IA de escritura con respuesta perdida

- **Escenario exacto:** una herramienta IA de escritura (POST externo o mutación de dominio) ejecuta el efecto y la respuesta se pierde (timeout del runner, red caída); el turno IA se reejecuta o se reanuda.
- **Garantía que debe demostrar:** el orquestador no reejecuta la herramienta de escritura incierta automáticamente; `AiToolCall` registra el resultado; la reejecución del turno no duplica el efecto lógico.
- **Estado inicial:** `AiToolCall` en `running` con `runId`/`toolId`/`inputPayload`/`createdAt`.
- **Punto de fallo:** respuesta perdida del proveedor o timeout del runner (15 s clamp).
- **Evidencia durable requerida:** `AiToolCall` con estado + `errorMessage` con código `UNCERTAIN_EXTERNAL_EFFECT` (o migración `outcome`) + `runId` + tenant.
- **Cantidad de efectos externos permitidos:** 1 (el ya ejecutado); 0 adicionales.
- **Comportamiento tras reinicio:** el turno no se reanuda sobre un lease vencido; la tool queda en revisión; reejecución manual requiere verificación del efecto.
- **Método de verificación:** prueba con proveedor simulado que acepta y cierra conexión; aserción de que no se reinvoca la tool y que `AiToolCall` queda con código de incertidumbre.

### Escenario 21 — Presupuesto de retry y recuperación tras pérdida de señal

- **Escenario exacto:** una operación incierta agota el presupuesto de retry o pierde la señal (SIGTERM) durante la ejecución; el sistema debe recuperar sin duplicar ni perder trazabilidad.
- **Garantía que debe demostrar:** el presupuesto de retry se respeta (no se reintenta incierto a ciegas); tras pérdida de señal el trabajo queda recuperable; la trazabilidad (tenant, clave, intento, timestamp, error) persiste.
- **Estado inicial:** fila en `sending`/`processing` con claim vigente y presupuesto de retry parcialmente consumido.
- **Punto de fallo:** pérdida de señal (SIGTERM) o agotamiento de retry (`retryCount >= MAX_RETRIES`).
- **Evidencia durable requerida:** fila con `retryCount`/`attempts`, `lastError`, timestamp, claim; estado terminal `dead_lettered`/`uncertain` si se agotó.
- **Cantidad de efectos externos permitidos:** 0 adicionales si incierto; reintentos solo si fallo recuperable confirmado.
- **Comportamiento tras reinicio:** el trabajo se recupera según estado (reintentable si fallo recuperable; revisión si incierto); no se reenvía incierto.
- **Método de verificación:** prueba de proceso real con SIGTERM durante operación + aserción de estado final y número de llamadas al proveedor.

## 15. Pruebas planificadas adicionales

- PostgreSQL no disponible después de ejecutar un efecto (escenario 5).
- Reinicio con resultado incierto (escenario 13).
- Herramienta IA de escritura con respuesta perdida (escenario 18).
- Presupuesto de retry y recuperación tras pérdida de señal (escenario 21).
- Reconciliación concurrente (dos workers reconciliando la misma fila incierta).
- Aislamiento cross-tenant (token/ID de tenant A no afecta filas de tenant B).
- Rollback con operaciones inciertas existentes (revertir código no borra ni reinterpreta inciertos).

## 16. Compatibilidad y rollback

- Migraciones propuestas (si se autorizan) son **aditivas**: columnas nullable, sin default, sin backfill, sin nuevas tablas/enums.
- El binario anterior ignora las columnas nuevas (nullable) → coexistencia gradual **no segura** para outbox/inbox/campaña/media si se mezclan binarios viejos/nuevos (ver FENCING_DESIGN §4); requiere drenado del proceso viejo antes de activar el nuevo.
- Rollback: revertir código primero; conservar columnas nullable sin uso; no `DROP COLUMN` en caliente; no borrar filas inciertas.
- Estados nuevos (`uncertain` como string en bulk ya existe; `UNCERTAIN_OUTCOME` como código en `lastError`) no requieren enum nuevo.
- Compatibilidad histórica: filas pre-migración con columnas NULL se tratan como "sin claim vigente"/"sin intento histórico" y son reclamables por barrido de vencidos.

## 17. Resultados de validación de línea base

Ver §18 y `W2_B4_PERSISTENCE_GATE.md` §"Validación de línea base".

## B4-R4

`AiToolCall` conserva tenant, runId (ejecución), toolCall id (intento), clasificación derivada, fila `running` antes del efecto, resultado confirmado/incierto con código `UNCERTAIN_EXTERNAL_EFFECT` y motivo. Identidad lógica de operación derivada en runtime (no persistida como columna) — deuda documentada. Ver `W2_B4_R4_AI_EXECUTION_VALIDATION.md`.

## B4-R5

Guardia de reejecución mejorada: incluye filas `running` (activas/abandonadas) y serialización atómica vía `pg_advisory_xact_lock`. Inventario/protección/reconciliación de media, exportaciones, GCS y Drive documentados. Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md`. Migraciones: 67 conservadas.

## 18. Referencias

- `W2_B4_CORRECTIVE_VALIDATION.md`, `W2_B4_IMPLEMENTATION_VALIDATION.md`, `W2_B4_DESIGN_GATE.md`
- `EXTERNAL_EFFECT_OUTCOME_POLICY.md`, `EXTERNAL_EFFECT_RECONCILIATION.md`, `EXTERNAL_EFFECT_FAULT_INJECTION_PLAN.md`
- `CLOUD_TASKS_OUTCOME_MATRIX.md`, `FENCING_DESIGN.md`, `IDEMPOTENCY_AND_RECOVERY.md`
- `EXTERNAL_EFFECTS_MATRIX.md`, `IMPLEMENTATION_PLAN.md`, `TESTING.md`, `ROLLBACK_PLAN.md`
- `backend/prisma/schema.prisma`, migraciones 00000000000001..065
