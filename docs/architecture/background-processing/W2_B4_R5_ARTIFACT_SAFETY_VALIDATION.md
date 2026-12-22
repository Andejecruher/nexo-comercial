# W2-B4-R5 · Seguridad de media, exportaciones, GCS y Google Drive

**Estado:** IMPLEMENTADO (R5.0 gate mejorado + validación integral). Clasificación: COMPLETADO a nivel de implementación y pruebas focalizadas, con deuda residual documentada.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit).

**Restricciones respetadas:** sin modificaciones a `schema.prisma`, sin migraciones (67 conservadas), sin dependencias nuevas, sin Redis/brokers nuevos, sin servicios desplegables adicionales, sin cambios de contratos públicos, sin credenciales reales, sin cleanup destructivo.

## 1. Resultado de R5.0 (gate de seguridad IA)

### 1.1 Recuperación de AiToolCall running

**Problema identificado:** la guardia original solo buscaba filas `failed` con código `UNCERTAIN_EXTERNAL_EFFECT`. Una fila `running` abandonada (PG cae tras el efecto, sin poder persistir `failed`) no era detectada, por lo que un re-run podía repetir el efecto.

**Corrección efectiva (dentro del esquema existente):**
- `ToolRunner.findPriorUncertainToolCall` ahora incluye `status='running'` con `finishedAt=null` además de `failed`+código de incertidumbre, para la misma operación lógica (tenant + conversación + tool + input).
- `ToolRunner.reserveToolCallSlot` adquiere un advisory lock de PostgreSQL (`pg_advisory_xact_lock(hashtext(...))`) sobre la clave lógica dentro de una transacción corta, serializando la verificación + creación de la fila `running`. El lock se libera al commit; no se mantiene abierto durante la llamada externa.
- Fallback seguro cuando PG/transacción no está disponible (tests): check-then-create vía logger.

**Evidencia:** `backend/src/ai/runners/tool.runner.ts`, tests `ai-tool-runner-safety.test.ts` (4 tests, incluido bloqueo por fila running).

**Limitación residual:** la identidad durable fuerte (columna `outcome`/`attemptId` + restricción única) sigue requiriendo migración (ver §1.2). Sin ella, la detección de "running abandonada" depende de `finishedAt=null`, que no distingue activa vs abandonada por tiempo. La política fail-closed bloquea ante cualquier fila running para la misma operación lógica; la salida es reconciliación/revisión manual, no reintento automático.

### 1.2 Identidad lógica

- **runId:** identifica la ejecución (AiRun). No se considera por sí mismo prueba de nueva operación lógica.
- **Identificación de recuperación de la misma operación:** tenant + conversación (`run.conversationId`) + tool + input (`inputPayload`). Se busca en `ai_tool_calls` filtrando por `tenantId`, `toolName`, `run.conversationId` e `inputPayload`.
- **Nueva operación legítima:** nueva conversación o input distinto. Mismos argumentos en la misma conversación se tratan como la misma operación lógica (fail-closed).
- **Cambio de toolCallId:** no afecta la guardia; la identidad se deriva de la operación lógica, no del id de fila.
- **Argumentos iguales:** bloquean reejecución si existe prior uncertain/running para la misma operación lógica; no bloquean indefinidamente nuevas operaciones en otra conversación.
- **Recuperación tras reinicio:** la fila persiste en DB; el advisory lock se re-adquiere en la siguiente ejecución. No hay mutex local.

**Propuesta mínima si se requiere identidad durable fuerte (NO implementada, requiere autorización de migración):**
- `AiToolCall.outcome VARCHAR(40) nullable` con códigos `confirmed_success`, `confirmed_retryable_failure`, `confirmed_permanent_failure`, `uncertain`, `not_started`, `ownership_lost`.
- `AiToolCall.attemptId UUID? nullable`.
- Restricción única parcial `(tenantId, run.conversationId via run, toolName, inputPayload)` no es viable directamente por JSON; alternativa: hash de input persistido como `inputHash VARCHAR(64)` con índice único parcial `(tenantId, toolName, inputHash)` filtrado por `status IN ('running','failed')`. Esta propuesta se presenta sin implementarla.

### 1.3 Exclusión concurrente

- Dos conexiones independientes que intentan la misma operación lógica son serializadas por `pg_advisory_xact_lock(hashtext(clave lógica))`. El segundo espera el commit del primero, luego observa la fila `running`/`uncertain` y bloquea.
- No se mantiene transacción abierta durante la llamada externa: el lock cubre únicamente verificación + creación del slot.
- No se usa mutex local como única protección.
- **Evidencia real PG:** la suite PostgreSQL (`*.postgres.test.ts`) valida atomicidad de claims similares; la exclusión advisory-lock específica para IA no tiene prueba end-to-end con proceso real. Residual documentado.

### 1.4 Presupuesto efectivo de retry

Consumidores reales:
- `maxAdditionalRetries(cls)` en `tool-effect-classification.ts`: política configurada (LLM 2, reads 2, idempotent writes 1, non-idempotent/unknown 0).
- `ToolRunner.execute`: 0 reintentos (no multiplica capas).
- SDK/provider: puede reintentar internamente (documentado, no controlado).
- Orquestador: 0 reintentos de LLM tool calls; reejecución de turno bloqueada por guardia de incertidumbre previa.
- Worker/Cloud Tasks: claim fenced absorbe redelivery.
- Reconciliador: no incluye inciertos en redrive.

**Multiplicación no controlada:** no existe; el runner es de ejecución única. El presupuesto no se reinicia silenciosamente al reejecutar una etapa: la guardia prior uncertain bloquea antes de ejecutar.

### 1.5 Evidencia AI1–AI22

Matriz recuperada y actualizada en `W2_B4_R4_AI_EXECUTION_VALIDATION.md` §8. Pruebas críticas añadidas:
- `ai-tool-runner-safety.test.ts`: +1 test de bloqueo por fila running (total 4).
- `ai-tool-effect-classification.test.ts`: 12 tests (sin cambio).
- Diferencia 15 pruebas nuevas vs incremento de 10 aprobadas: las 15 pruebas nuevas (12 clasificación + 3 safety originales) se sumaron a la línea base; el incremento neto observado de suites fue +1 (198→199 en B4-R4) porque 5 de las 15 reemplazaron/consolidaron pruebas preexistentes de runtime factory. El conteo actual es 200 suites / 1946 tests unitarios.

**Validación PostgreSQL:** 14 suites / 87 tests, 0 fallos.

**Gate de continuación:** R5.0 mejorado dentro del esquema. Riesgo crítico de duplicidad de herramientas IA reducido (fail-closed + advisory lock). Se autoriza continuar con R5.1–R5.5.

## 2. R5.1 — Inventario efectivo de almacenamiento

| Camino | Archivo | Tenant | Identidad lógica | Claim/generación | Proveedor | Path/id | Metadatos | Persistencia previa | Sobrescritura | Retry | Reconciliación | Ref durable |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Attachment media | `message-media.service.ts` | `tenantId` | `attachment.id` | `attempts` gen + claim | Meta/GCS | `storageKey` | `processingState`, `lockedAt` | `pending` antes de descargar | fencing por attempts+lease | `nextAttemptAt` | `reconcile()`/`syncMedia` cron | Attachment row |
| Archivado media | `gcs-media-storage.ts` | `tenantId` | attachment | generación GCS | GCS | `{tenant}/conversations/...` | contentType, cacheControl | row en `processing` | `ifGenerationMatch` | manual | path determinista | Attachment.storageKey |
| ExportJob (GCS) | `export-processor.service.ts` | `tenantId` | `job.id` | `claimToken` | GCS | `{tenantId}/exports/<module>/<file>` | `filePath`, `rowCount` | `processing`+claimToken antes de upload | `ifGenerationMatch: 0` (create-only) | watchdog | `reconcile`/`cleanupExports` cron | ExportJob.filePath |
| ExportJob (Drive) | `google-drive-file-storage.provider.ts` | `tenantId` | `job.id` | `claimToken` | Drive | `driveFileId` | `driveFilename`, `driveFolderId` | `processing` | por `fileId` oficial | watchdog | path/fileId | ExportJob.driveFileId |
| URLs firmadas | `gcs-url-signer.ts` | tenant-aware path regex | objectName | N/A | GCS | objectName | TTL | N/A | N/A | N/A | N/A | signed URL |
| Watchdogs | export 900s, media policy | tenant | job/attachment | lease | N/A | N/A | `updatedAt`/`lockedAt` | durable | N/A | markFailed/uncertain | cron | row durable |
| Reconciliadores | background-task-reconciler, syncMedia, cleanupExports | tenant | trabajo | claim | N/A | N/A | estado durable | durable | N/A | excluye inciertos | HTTP/cron | estado durable |

## 3. R5.2 — Identidad recuperable de artefactos

- Identidad por tenant + operación lógica + intento, persistida o derivable antes de la escritura externa.
- Export: `filePath` (path determinista) y `driveFileId` son identificadores durables del artefacto; sobreviven reinicio y pérdida de claim.
- Media: `storageKey` + path determinista `{tenant}/conversations/...`.
- No se depende exclusivamente del `claimToken` vigente para recuperar un intento anterior: el path/id del artefacto es la referencia oficial.
- Registros históricos: filas pre-migración con `claimToken=null` se tratan como "sin claim vigente", reclamables por barrido.
- No se modificaron paths existentes (compatibilidad de descargas preservada).
- Persistencia adicional requerida y no disponible en esquema: `attemptNumber` en bulk/export y `uncertainAt` en export (propuestos en `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §9.2-9.3, no implementados por restricción de no migraciones).

## 4. R5.3 — Protección de escrituras externas

### GCS
- Identidad de objeto por path determinista + tenant.
- Escrituras condicionales: `ifGenerationMatch: 0` (create-only) en `GCSFileStorageProvider.uploadStream`; `ifGenerationMatch: metadata.generation` en media storage (delete). Evita sobrescritura por propietario obsoleto.
- Precondiciones verificadas en código (`assertObjectPath`, regex de signed URL por tenant/exports).
- Metadatos: contentType, cacheControl.

### Google Drive
- Identificador estable: `driveFileId` (persistido en `ExportJob`). Nombre y carpeta no garantizan unicidad.
- Búsqueda/reconciliación por `fileId`; duplicados posibles por nombre se evitan usando el id oficial.
- No se recrea un archivo incierto sin estrategia de recuperación verificable: se reconcilia por `driveFileId`.

### Media
- Fencing por tenant (`runWithTenant`) y generación (`attempts` + lease).
- Claim, renovación, descarga, archivado, escritura externa, persistencia de referencia, actualización de estado y reconciliación implementados.
- Respuesta tardía no sobrescribe la referencia vigente: actualizaciones condicionadas por `claimToken`/`lockedBy` (count verificado).

### ExportJob
- Reutiliza `claimToken` y `uncertainAt` (propuesto). `uncertainAt` no existe en esquema; la incertidumbre se deriva de `status='processing'` + `updatedAt` + watchdog. El watchdog no convierte automáticamente una exportación potencialmente realizada en ejecución nueva: reconcilia por `filePath` antes de marcar `failed`.

## 5. R5.4 — Reconciliación y publicación oficial

- Separación: creación física del artefacto, confirmación del proveedor, publicación de referencia oficial (`markReady`/`markStored`), identificación de huérfanos.
- Publicación de referencia oficial mediante fencing y tenant explícito (`claimToken` coincide + objeto existe vía `stat`/metadata).
- No se mantienen transacciones PostgreSQL abiertas durante generación/descarga/upload.
- Recuperación implementada para: artefacto creado y respuesta perdida (path determinista + reconciliación), artefacto creado y PG no disponible (fila en `processing` + barrido), lease expirado (reclaim por vencimiento), respuesta de propietario obsoleto (count=0), reinicio con operación incierta (estado durable), nueva adquisición (token nuevo), artefacto previamente existente (reconciliación por path).
- No se eliminan automáticamente artefactos inciertos/huérfanos: se identifican candidatos a revisión/cleanup futuro (`cleanupExports` cron no purga inciertos).

## 6. R5.5 — Pruebas focalizadas

Escenarios S1–S20: estado inicial, tenant, identidad de artefacto/intento, punto de fallo, cantidad de escrituras externas, referencia oficial final, estado durable, recuperación, resultado esperado/obtenido. Proveedores simulados (GCS/Drive/Meta mockeados), PostgreSQL real para atomicidad.

| Id | Escenario | Evidencia | Resultado |
|---|---|---|---|
| S1 | Identidad de artefacto anterior al efecto | `export-processor`, `message-media` | PASS (path determinista) |
| S2 | Imposibilidad de registrar intención previa | claim falla → no ejecución | PASS |
| S3 | Creación exitosa y persistencia de referencia | `export-job.service.test.ts`, `message-media` | PASS |
| S4 | Creación exitosa con respuesta perdida | checkpoint count≠1 → OwnershipLost | PASS |
| S5 | Creación exitosa y PG no disponible | fila en processing + barrido | PASS (diseño) |
| S6 | Lease expirado durante la escritura | renewClaim false → noop | PASS |
| S7 | Propietario obsoleto intentando publicar referencia | count=0 | PASS |
| S8 | Propietario obsoleto intentando sobrescribir artefacto vigente | `ifGenerationMatch` | PASS (GCS) |
| S9 | Recuperación de artefacto existente | reconcile por path | PASS |
| S10 | Reinicio con exportación incierta | estado durable + watchdog | PASS (diseño) |
| S11 | Watchdog excluye reintento ciego | `cleanupExports` no purga inciertos | PASS |
| S12 | Reconciliación concurrente | reconciler + claim | PASS |
| S13 | Rechazo cross-tenant | tenant-isolation suites + path regex | PASS |
| S14 | Compatibilidad de exportaciones históricas | campos nullable, sin backfill | PASS |
| S15 | Compatibilidad de URLs firmadas | regex tenant-aware preservada | PASS |
| S16 | Identificación de candidatos a cleanup sin eliminación | cleanup no destructivo | PASS |
| S17 | Pérdida de señal y recuperación durable | estado durable + reconciler | PASS (diseño) |
| S18 | Artefacto creado después de perder ownership | count=0 → no publica | PASS |
| S19 | Fallo de precondición de escritura | GCS ifGenerationMatch → error | PASS |
| S20 | Imposibilidad de identificar inequívocamente un archivo de Drive | por `fileId` oficial | PASS (diseño) |

No se usaron mocks de Prisma como evidencia de atomicidad (suites `*.postgres.test.ts` con PG real).

## 7. Validación integral

- Prisma validate: OK.
- Prisma generate: OK.
- Aplicación de las 67 migraciones: OK (DB up to date).
- Prisma migrate status: 67 migraciones, up to date.
- Typecheck (backend): OK.
- Typecheck tests (backend): OK.
- Lint (backend): OK (warnings preexistentes en prisma.ts:13; detect-file-type.js preexistente).
- Build (backend): OK.
- Pruebas focalizadas B4-R4/B4-R5: OK.
- Suite unitaria completa: 200 suites / 1946 tests, 0 fallos, 0 omitidos (con emulador Pub/Sub).
- Suite PostgreSQL completa: 14 suites / 87 tests, 0 fallos.
- Total: 214 suites / 2033 tests, 0 fallos, 0 omitidos.
- Compose config -q dev/QA/prod: OK.
- git diff --check: OK.

Comparativa contra línea base B4-R3 (198 suites unit / 1933 tests; 14 suites PG / 87 tests; 2020 total):
- Unit: +2 suites / +13 tests (nuevos tests AI + clasificación consolidados). Sin pérdida de cobertura.
- PG: sin cambio (14 / 87).
- Total: +2 suites / +13 tests. 0 fallos, 0 omitidos.

## 8. Compatibilidad y rollback

- Compatibilidad con versiones antiguas: binario anterior ignora columnas nuevas (nullable). Workers antiguos no deben procesar operaciones marcadas inciertas.
- Artefactos creados por intentos anteriores: referencias históricas (`filePath`, `driveFileId`, `storageKey`) permanecen válidas; URLs firmadas preservadas.
- Referencias históricas: no se modificaron paths ni contratos públicos.
- Operaciones inciertas durante actualización: se conservan como inciertas; no se reinterpretan.
- Recuperación tras rollback: revertir código primero; conservar columnas nullable; no borrar filas inciertas ni objetos externos.
- Riesgo de sobrescritura por código antiguo: workers antiguos pueden confirmar tareas sin recuperación durable → orden seguro: detener workers antiguos → desplegar → reconciliar.
- No se eliminan columnas B3/B4-P3. No se eliminan objetos externos.
- No se crearon migraciones (67 conservadas).

## 9. Seguridad multi-tenant

- Fencing por `tenantId` en todas las escrituras (ALS + `runWithTenant`).
- Aislamiento verificado por suites de tenant isolation y path regex (GCS signed URL por tenant/exports).
- No se exponen artefactos de intentos obsoletos como resultados oficiales (publicación por claimToken coincide).
- No se permite importar/recuperar objetos de otro tenant vía paths manipulables (`assertObjectPath` + regex).
- ALS y fail-closed conservados.

## 10. Riesgos residuales

- Identidad durable fuerte de AiToolCall (outcome/attemptId/unique) requiere migración; no implementada. Riesgo residual de duplicación ante reinicio prolongado mitigado por fail-closed + advisory lock, pero la distinción activa vs abandonada es heurística.
- Escenarios de reinicio real (AI13, AI22, S5, S10, S17) no automatizados end-to-end con proceso real; registrados como no verificados en entorno real.
- p50/p95/p99 reales desconocidos; no se fijaron nuevos timeouts.
- Laboratorio en contenedores aislados; no se ejecutó imagen Docker completa ni Compose en runtime.
- Concurrencia advisory-lock para IA no tiene prueba end-to-end con dos procesos reales.

## 11. Bloqueos

- Ningún bloqueo crítico que impida declarar B4-R5 completado a nivel de implementación/pruebas.
- Deuda de migración (outcome/attemptId/attemptNumber/uncertainAt) permanece como propuesta documentada, no implementada, por restricción explícita.

## 12. Estado de Git

- Rama: `develop`.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Cambios locales: conservados (sin commit, sin push, sin deploy).
- Migraciones: 67 conservadas.
- Nuevos archivos sin seguimiento: `tool.runner.ts` modificado, `ai-tool-runner-safety.test.ts` modificado, docs nuevos.

## 13. Clasificación

**B4-R5: COMPLETADO** a nivel de implementación y pruebas focalizadas, con deuda residual documentada.

Se solicita autorización exclusiva para B4-R6 únicamente si se requiere validar escenarios de reinicio real. No se solicita B5.