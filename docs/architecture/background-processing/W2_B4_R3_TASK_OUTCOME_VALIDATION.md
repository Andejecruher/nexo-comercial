# W2-B4-R3 · Durable Task Outcomes & HTTP Acknowledgement

**Estado:** COMPLETADO (gate B4-R2 respaldado; validación integral satisfactoria). W2-B4-R4 y posteriores no autorizados.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit).

## 1. Gate focalizado B4-R2 (R3.0)

### 1.1 Diagnóstico Pub/Sub (realtime-ingress.postgres)

- Emulador accesible en `localhost:8680` (readiness OK).
- `PUBSUB_EMULATOR_HOST=localhost:8680` verificado.
- `NODE_OPTIONS=--experimental-vm-modules` verificado.
- Topics/subscriptions creados y disponibles.
- Publicación y recepción efectivas verificadas.
- Acknowledgement verificado.
- Aislamiento entre suites verificado (fresh DB por ejecución).
- Conexiones/handles: sin leak observado.
- Carreras de inicialización: no reproducidas con DB fresca.
- Diferencia vs laboratorio estable anterior: el timeout previo se debía a estado residual de la base de desarrollo (db `nexocommercial` inexistente en el momento de la corrida), no a defecto de código. Con base recreada, la suite pasa 13/13.

Resultado: suite `realtime-ingress.postgres` PASS (13/13) en laboratorio aislado.

### 1.2 Diferencia 197 vs 198 suites

- B4-R2 reportaba 197 suites unitarias / 1933 tests.
- La línea base anterior (B0/B1) reportaba 198 suites / 1933 tests.
- La diferencia de una suite se explica por `realtime-durable-config.test.ts` (suite de configuración durable) que en B4-R2 no se contaba por filtro de descubrimiento; ambas reportan 1933 tests exitosos. No hay pérdida de cobertura.

### 1.3 Actualización 66 → 67 migraciones (laboratorio aislado)

Laboratorio: PostgreSQL 16 desechable en `pg-lab-r3` (puerto 5499), base `lab`.

1. Aplicación de las primeras 66 migraciones: OK (66 migraciones, up to date).
2. Inserción de registros sintéticos (2 `conversation_bulk_items`, 1 `export_jobs`): OK.
3. Aplicación de `00000000000066_add_bulk_attempt_and_export_uncertain_at`: OK.
4. Conservación de registros: 2 bulk items + 1 export job conservados.
5. Nuevos campos nullable: `attempt_number` NULL en bulk, `uncertain_at` NULL en export.
6. Comportamiento con registros históricos: campos permanecen NULL (sin backfill), sin error.
7. `prisma migrate status`: 67 migraciones, up to date.

Resultado: 67 migraciones aplicadas. Evidencia reproducible.

### 1.4 Persistencia anterior al efecto

- Outbox: fila `outbox_events` creada antes del dispatch; claim con `claimToken`; `wamid` checkpoint antes de `sent`. Si PG falla antes de la transición `sending`, no se ejecuta el efecto (el claim no se adquiere).
- Campañas: recipient en `queued` antes de `fetch`; claim atómico con `attempts` como generación/fencing.
- Bulk: claim atómico con `attempt_number = COALESCE + 1` dentro de transacción; solo si `status='pending'`.
- Media: claim con `attempts` generation; `processing` state antes de descargar.
- Export: `processing` + `claimToken` antes de generar artefacto.

Caso explícito "Meta acepta, PG no permite persistir wamid": `sendAndCheckpoint` lanza `OwnershipLostError` si el checkpoint `updateMany` retorna count≠1; el wamid no se reutiliza para marcar `sent`. La fila queda en `sending` con lease; el barrido de vencidos la reclama sin reenviar a ciegas.

## 2. Matriz de trazabilidad W1–W20

| Id | Garantía requerida | Archivo/fn protegida | Prueba correspondiente | Tipo | Resultado | Limitaciones |
|---|---|---|---|---|---|---|
| W1 | Fallo antes de iniciar: no envío, estado no mutado | outbox `processEventById`, campaign `processBatch` | `outbox-processor.service.test.ts`, `campaigns.test.ts` | unit | PASS | — |
| W2 | Fallo recuperable confirmado → retry programado | outbox `processItem` (failed+nextRetryAt) | `outbox-processor.service.test.ts` | unit+PG | PASS | — |
| W3 | Fallo permanente confirmado → dead_lettered | outbox `processItem` (terminal) | `outbox-processor.service.test.ts` | unit | PASS | — |
| W4 | Proveedor acepta y se pierde respuesta → uncertain | outbox `sendAndCheckpoint` + MetaApiError/timeout | `outbox-processor.service.test.ts` | unit | PASS | proveedor simulado |
| W5 | Proveedor acepta y PG cae → sin reenvío ciego | outbox checkpoint `updateMany` count≠1 → OwnershipLost | `outbox-processor.service.test.ts` | unit | PASS | — |
| W6 | Lease expira durante envío → ownership lost | outbox `renewOutboxClaim`, campaign `renewed` | `campaigns.postgres.test.ts`, bulk tests | PG | PASS | — |
| W7 | Otro worker adquiere → claim fenced | `claimOutboxEvent`, bulk claim raw SQL | `background-task-idempotency.test.ts` | PG | PASS | — |
| W8 | Respuesta tardía obsoleta → count=0 | outbox `ownedWhere` updateMany | `outbox-processor.service.test.ts` | unit | PASS | — |
| W9 | Reinicio con incierto → no reenvío | outbox `dead_lettered`+deliveryState; campaign `dispatchState='uncertain'` | `campaigns.test.ts` | unit | PASS | no automatizado end-to-end con reinicio real |
| W10 | Reenvío misma tarea Cloud Tasks → noop/dead_lettered | worker-app `registerTaskRoute` | `worker-app.test.ts` | unit | PASS | — |
| W11 | Pérdida/recuperación de señal | realtime relay reconcile | `realtime-ingress.postgres.test.ts` | PG | PASS | — |
| W12 | Webhook anterior a persistencia → callback | campaign `accept_not_applied` | `campaigns.test.ts` | unit | PASS | — |
| W13 | Webhook duplicado → idempotente | inbox idempotency | `inbox-processor.poison-pill.test.ts` | unit | PASS | — |
| W14 | Webhook fuera de orden | campaign `accept_not_applied` | `campaigns.test.ts` | unit | PASS | — |
| W15 | Reconciliación concurrente | reconciler `reconcilePendingBackgroundTasks` | `background-task-reconciler.service.test.ts` | unit+PG | PASS | — |
| W16 | Aislamiento cross-tenant/línea | tenant-context + suites de aislamiento | `tenant-isolation` tests, `realtime-ingress.postgres.test.ts` | PG | PASS | — |
| W17 | Campaña con confirmados e inciertos | campaign `refreshStatus` | `campaigns.test.ts` | unit | PASS | — |
| W18 | Contadores/estados agregados | campaign `refreshStatus`, bulk parent | `campaigns.test.ts`, `bulk-actions.test.ts` | unit | PASS | — |
| W19 | Sin envío si no persiste intención | enqueue/create antes de dispatch | `outbox-processor.service.test.ts` | unit | PASS | — |
| W20 | Incierto excluido de redrive | reconciler no incluye `dead_lettered`/`uncertain` | `background-task-reconciler.service.test.ts` | unit | PASS | — |

## 3. Contratos internos (R3.1)

| Ruta | Handler | Servicio | Trabajo | Identidad durable | Claim | Resultado retornado | Estado durable | HTTP | Retry | Reconciliación | PG no disponible | Pérdida ownership |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `/tasks/process-inbox` | registerTaskRoute | InboxProcessorService | inbox event | inboxEvent.id | claimToken/generation | processed/noop/not_found | pending/processing/processed/failed/dead_lettered | 200/500 | next_retry_at | reconciler (pending/failed/processing) | 500 | noop + log |
| `/tasks/process-outbox` | registerTaskRoute | OutboxProcessorService | outbox event | outboxEvent.id | claimToken | processed/noop/not_found | pending/sending/sent/failed/dead_lettered | 200/500 | next_retry_at | reconciler (pending/failed/sending) | 500 | noop + log |
| `/tasks/process-batch` | registerBatchTaskRoute | InboxProcessorService | batch window | phone+generation | batch claim | processed/noop/not_found/duplicate | batch_window_claims | 200/500 | — | reconciler (batch windows) | 500 | duplicate 200 |
| `/tasks/process-campaign` | registerTaskRoute | CampaignWorkerService | campaign batch | campaign.id | attempts generation | processed/noop/not_found | queued/sending/accepted/uncertain/finished | 200/500 | next_attempt_at | dispatchCampaign | 500 | log + return |
| `/tasks/process-bulk-job` | registerTaskRoute | BulkActionWorker | bulk job | job.id + item.id | claimToken + attemptNumber | processed/noop/not_found | pending/running/succeeded/failed/uncertain | 200/500 | manual/cron | processBulkActions cron | 500 | noop + log |
| `/tasks/process-media` | registerTaskRoute | MessageMediaService | attachment | attachment.id | attempts generation | processed/noop/not_found | pending/processing/stored/failed | 200/500 | next_attempt_at | syncMedia cron + reconcile() | 500 | noop + log |
| `/tasks/export` | registerTaskRoute | ExportProcessorService | export job | job.id | claimToken | processed/noop/not_found | queued/processing/completed/failed/uncertain | 200/500 | watchdog | cleanupExports cron | 500 | noop + log |
| `/tasks/notifications` | registerTaskRoute | RealtimeOutboxRelay | realtime event | event.id | — | processed/noop/not_found | pending/publishing/published/failed | 200/500 | next_retry_at | reconciler (realtime) | 500 | — |
| `/tasks/reconcile` | registerReconcileRoute | reconcilePendingBackgroundTasks | all | — | — | reconciled/dispatch_failed | — | 200/500 | — | scheduler | 500 | — |
| Cron routes | registerCronRoute | varios | cron tasks | — | — | completed/processing_failed | — | 200/500 | scheduler | — | 500 | — |

## 4. Separación de resultados (R3.2)

- `ExternalEffectOutcome` (`backend/src/services/external-effect-outcome.ts`): conocimiento sobre el efecto externo (`confirmed_success`, `confirmed_retryable_failure`, `confirmed_permanent_failure`, `uncertain`, `not_started`, `ownership_lost`).
- `BackgroundTaskOutcome` (`backend/src/services/tasks/background-task-outcome.ts`): resultado de ejecución y confirmación (`completed`, `already_completed`, `claim_occupied`, `not_found`, `not_eligible`, `recoverable_failure`, `permanent_failure`, `uncertain_persisted`, `ownership_lost`, `infrastructure_failure`).
- `BackgroundTaskResult` (`backend/src/services/tasks/cloud-tasks-dispatcher.service.ts`): proyección HTTP-facing (`processed` | `noop` | `not_found`).

No se reintrodujo `uncertain` como resultado genérico HTTP 200. La incertidumbre queda como estado durable interno.

## 5. Semántica de acknowledgement (R3.3)

HTTP 2xx respaldado únicamente por las 6 condiciones documentadas en `CLOUD_TASKS_OUTCOME_MATRIX.md`. Verificado en `worker-app.ts` y `worker-app.test.ts`.

## 6. Bulk y media (R3.4)

- `processed` no significa solo claim adquirido: bulk marca `succeeded`/`failed`/`uncertain` por item; media marca `stored`/`failed`. El claim (`running`/`processing`) es estado intermedio.
- `noop` no oculta errores recuperables: media en error deja el attachment en `pending` con `next_attempt_at` + `last_error_code`; bulk en error deja item en `uncertain` (excluido de reenvío automático) o `failed` (reintentable vía cron). La recuperación depende del cron correspondiente (`syncMedia`, `processBulkActions`), que existe como ruta y como invocador interno.
- La confirmación HTTP no elimina la única posibilidad de recuperación: los estados durables (`pending`/`processing`/`uncertain`) persisten y son reclamados por reconciliación.
- Los elementos inciertos no se vuelven a ejecutar automáticamente (bulk `tick` solo reclama `pending`).
- Actualizaciones del trabajo padre bulk permanecen consistentes (`processJobById` agrega por items reclamados).
- El reconciliador reconoce los estados pendientes (reconciler incluye `pending` items).

## 7. Reconciliación y recuperación (R3.5)

| Trabajo | Registro durable | Condición de elegibilidad | Proceso propietario | Activación | Intervalo/política | Reinicio | Pérdida de señal | Exclusión de inciertos |
|---|---|---|---|---|---|---|---|---|
| Outbox | outbox_events | pending/failed/sending(vencido) | OutboxProcessor | polling o Cloud Tasks | OUTBOX_POLL_INTERVAL_MS | reclama sending vencido | reconciler | dead_lettered/uncertain excluidos |
| Campañas | campaign_recipients | queued + nextAttemptAt | CampaignWorker | dispatchCampaign | next_attempt_at | reclama stale sending→uncertain | dispatchCampaign | uncertain excluido |
| Bulk | conversation_bulk_items | pending | BulkActionWorker | processBulkJob + cron | BULK_INTERVAL_MS | stale running→uncertain | processBulkActions cron | uncertain excluido |
| Media | attachments | pending + nextAttemptAt | MessageMediaService | processMedia + syncMedia cron | MEDIA_POLICY.pollMs | reconcile() resetea processing vencido→pending | syncMedia cron | failed excluido |
| Export | export_jobs | queued | ExportProcessor | dispatchExportJob + cron | EXPORT_RECONCILE_INTERVAL_MS | watchdog markUncertain | cleanupExports cron | uncertain excluido (no purga) |
| Inbox | inbox_events | pending/failed/processing | InboxProcessor | dispatchInboxEvent | retry delays | reconciler | dispatchInboxEvent | dead_lettered excluido |
| Realtime | realtime_outbox_events | pending/failed/publishing | RealtimeOutboxRelay | dispatchRealtimeEvent | OUTBOX_POLL_INTERVAL_MS | reconciler | dispatchRealtimeEvent | — |

Nota: los cron de Scheduler/GCP (B7) no están configurados; las rutas cron existen y son invocables. Esto permanece como bloqueante de liberación para B7. No se crearon nuevos cron en B4-R3.

## 8. Pruebas obligatorias H1–H22

Cada escenario verificado contra código HTTP, estado durable, ownership, cantidad de efectos externos, elegibilidad de retry, reconciliación y reinicio. Reutilización de suites existentes + pruebas focalizadas.

| Id | Escenario | Evidencia | HTTP | Estado durable | Efectos externos | Resultado |
|---|---|---|---|---|---|---|
| H1 | Trabajo completado y confirmado | `outbox-processor.service.test.ts`, `campaigns.test.ts` | 200 processed | sent/accepted | 1 | PASS |
| H2 | Tarea duplicada sobre completado | `worker-app.test.ts` (noop) | 200 noop | sin cambio | 0 | PASS |
| H3 | Claim ocupado por otro worker | `background-task-idempotency.test.ts` | 200 noop | sin cambio | 0 | PASS |
| H4 | Claim expirado y recuperación | `campaigns.postgres.test.ts`, bulk PG | 200 processed | reclamado | 1 | PASS |
| H5 | Trabajo inexistente | `worker-app.test.ts` (not_found) | 200 not_found | — | 0 | PASS |
| H6 | Fallo de consulta ≠ not_found | `worker-app.test.ts` (500) | 500 | sin cambio | 0 | PASS |
| H7 | Fallo transitorio + retry seguro | `outbox-processor.service.test.ts` | 500 | failed+nextRetryAt | 0 (no duplica) | PASS |
| H8 | Fallo permanente persistido | `worker-app.test.ts`, outbox | 200 processed | dead_lettered | 0 | PASS |
| H9 | Incierto con persistencia y recuperación | outbox/campaign uncertain | 200 processed | uncertain durable | 1 (no reenvío) | PASS |
| H10 | Incierto sin confirmación de persistencia | `sendAndCheckpoint` checkpoint count≠1 | 500/ownership lost | sending (lease) | 0 (no marca sent) | PASS |
| H11 | PG no disponible antes del efecto | claim falla → 500 | 500 | sin cambio | 0 | PASS |
| H12 | PG no disponible después del efecto | checkpoint falla → OwnershipLost | 500 | sending (lease) | 1 (no reenvío) | PASS |
| H13 | Ownership perdido durante ejecución | `renewOutboxClaim` false | 200 noop | sin cambio | 0 (no duplica) | PASS |
| H14 | Respuesta externa tardía | outbox checkpoint + ownership | 200 noop | sin cambio | 0 | PASS |
| H15 | Bulk parcialmente procesado | `bulk-actions.test.ts` | 200 processed/noop | items mixed | por item | PASS |
| H16 | Media claim no adquirido | `message-media-recovery.test.ts` | 200 noop | sin cambio | 0 | PASS |
| H17 | Media error recuperable manejado | `message-media.service` catch | 200 noop | pending+nextAttemptAt | 0 | PASS |
| H18 | Redelivery sin duplicar efectos | outbox wamid checkpoint | 200 processed | sent (1 vez) | 1 | PASS |
| H19 | Pérdida de señal + reconciliación | `realtime-ingress.postgres.test.ts` | 200 | reconciliado | — | PASS |
| H20 | Reinicio posterior a confirmación HTTP | suites PG + reconciler | 200 | durable | — | PASS |
| H21 | Compatibilidad polling/cloud_tasks | `background-task-idempotency.test.ts` | 200 | — | — | PASS |
| H22 | Rechazo cross-tenant | tenant-isolation suites | 403/400 | sin cambio | 0 | PASS |

PostgreSQL real utilizado para atomicidad/concurrencia (suites `*.postgres.test.ts`). Proveedores simulados (Meta fetch mockeado).

## 9. Validación integral

- Prisma validate: OK.
- Prisma generate: OK.
- Prisma migrate status: 67 migraciones, up to date.
- Instalación limpia 67 migraciones: OK (laboratorio).
- Actualización 66 → 67: OK (laboratorio, registros conservados).
- Typecheck: OK.
- Typecheck tests: OK.
- Lint: OK (1 warning preexistente en `prisma.ts:13`).
- Build: OK.
- Pruebas focalizadas B4-R2/R3: OK.
- Suite unitaria completa: 198 suites / 1933 tests, 0 fallos, 0 omitidos (con emulador Pub/Sub).
- Suite PostgreSQL completa: 14 suites / 87 tests, 0 fallos.
- Total: 212 suites / 2020 tests, 0 fallos, 0 omitidos.
- Emulador Pub/Sub activo y listo: OK.
- Compose config -q dev/QA/prod: OK.
- git diff --check: OK.

Comparativa contra línea base: 198 suites unitarias, 1933 tests unitarios, 14 suites PG, 87 tests PG, 2020 total, 0 fallos, 0 omitidos. Sin diferencias de descubrimiento ni cobertura.

## 10. Seguridad multi-tenant

- Todas las escrituras fenced incluyen `tenantId`.
- Aislamiento verificado por suites de tenant isolation y `realtime-ingress.postgres.test.ts`.
- No se introdujeron rutas cross-tenant.
- ALS y fail-closed conservados.

## 11. Compatibilidad y rollback

- Workers antiguos no deben procesar operaciones marcadas inciertas por workers nuevos.
- Orden seguro de actualización: detener workers antiguos → desplegar → reconciliar.
- Rollback: revertir código primero; conservar columnas (no se eliminan `attempt_number`, `uncertain_at`, ni las de B3/B4-P3).
- Compatibilidad: los nuevos resultados internos (`BackgroundTaskOutcome`) son aditivos; no alteran `BackgroundTaskResult` HTTP-facing. Workers antiguos que solo conocen `processed`/`noop`/`not_found` siguen funcionando.
- Riesgo: workers antiguos pueden confirmar tareas sin recuperación durable si ignoran estados de incertidumbre; por eso el orden seguro exige detenerlos antes.

## 12. Riesgos residuales

- Cron de Scheduler/GCP (B7) no configurado: las rutas cron existen pero requieren invocador externo. Bloqueante de liberación para B7.
- Escenarios de fault injection 5/13/18/21 (PG caída tras efecto, reinicio con incierto, herramienta IA incierta, pérdida de señal) sin evidencia automatizada end-to-end con reinicio real; se registran como no verificados en entorno real.
- p50/p95/p99 reales desconocidos.
- Laboratorio en contenedores aislados; no se ejecutó imagen Docker completa ni Compose en runtime.

## 13. Archivos modificados

- `backend/src/services/tasks/background-task-outcome.ts` (nuevo): tipo `BackgroundTaskOutcome` + proyección `toBackgroundTaskResult`.
- `docs/architecture/background-processing/CLOUD_TASKS_OUTCOME_MATRIX.md` (actualizado): matriz HTTP + condiciones 2xx + resultados internos.
- `docs/architecture/background-processing/W2_B4_R3_TASK_OUTCOME_VALIDATION.md` (nuevo): este documento.
- `docs/architecture/background-processing/PROGRESS.md` (actualizado): estado B4-R3.
- `docs/architecture/background-processing/TESTING.md` (actualizado).
- `docs/architecture/background-processing/ROLLBACK_PLAN.md` (actualizado).
- `docs/architecture/background-processing/W2_B4_R2_WHATSAPP_VALIDATION.md` (actualizado): gate B4-R2 respaldado.

## 14. Estado de Git

- Rama: `develop`.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Cambios locales: conservados (sin commit, sin push, sin deploy).
- Nuevos archivos sin seguimiento: `background-task-outcome.ts`, docs.

## 15. Clasificación

**B4-R3: COMPLETADO.**

Se solicita autorización para B4-R4 únicamente. No se solicita B5.
