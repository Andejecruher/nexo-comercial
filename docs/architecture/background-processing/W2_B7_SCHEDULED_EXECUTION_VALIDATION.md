# W2-B7 · Scheduled Execution & Durable Reconciliation — Validación

Fecha: 2026-12-21 (laboratorio local). Rama `develop`, HEAD `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales W0–B7 (sin commits).

## 1. Gate focalizado B5/B6

### 1.1 Bypass de cuota WhatsApp

Caminos efectivos de envío identificados:

| # | Camino | Archivo | Reserva de cuota |
|---|---|---|---|
| 1 | Outbox persistido | `backend/src/services/events/outbox-processor.service.ts` | Sí, `reserve({ operationType: 'outbox', operationId: outboxEventId, attemptKey: claimToken })` antes de `provider.send`. |
| 2 | Campañas | `backend/src/services/campaigns/campaign-worker.service.ts` | Sí, `reserve({ operationType: 'campaign', operationId: recipientId, attemptKey: attempts+1 })`. |
| 3 | Métodos tipados | `backend/src/services/whatsapp/whatsapp.provider.ts` | Sí, `checkRateLimit` reserva `operationType: 'typed'` cuando hay tenant en ALS. |
| 4 | `send()` transporte | `whatsapp.provider.ts` | No propio: solo se invoca desde outbox después de reservar. |
| 5 | `sendTypingIndicator` | `whatsapp.provider.ts` | No aplica: no es mensaje outbound sujeto a cuota. |
| 6 | `uploadMedia` | `whatsapp.provider.ts` | No aplica: subida de medio. |
| 7 | Bulk | `bulk-action-worker.service.ts` | No envía WhatsApp directamente. |
| 8 | Media recovery | `message-media.service.ts` | No envía WhatsApp directamente. |
| 9 | Realtime relay | `realtime-outbox-relay.service.ts` | No envía WhatsApp. |

Conclusiones: todo envío sujeto a cuota obtiene reserva válida; no hay doble descuento; la reserva se identifica por tenant, línea/número, operación, ID e `attemptKey`; un mensaje incierto se marca `uncertain` y no se reenvía reutilizando la reserva.

### 1.2 `releasePreEffect`

- Solo devuelve capacidad cuando la reserva sigue en `reserved` (flip condicional).
- Actualiza buckets con `LEAST(capacity, tokens + 1)` y `last_updated = clock_timestamp()`.
- No devuelve capacidad automáticamente ante resultados inciertos (network/5xx → `markUncertain`).
- Ante HTTP 4xx no throttled en campañas se libera capacidad; 429/errores Meta throttled se reencolan sin liberar.
- No corrompe GCRA.

### 1.3 Fairness y límites compartidos

- Dimensiones implementadas: `line`, `tenant_line`, `recipient`.
- No existe bucket a nivel cuenta/proveedor compartido entre varios números: **no implementado ni verificado**.
- `tenant_line` evita monopolización de un tenant sobre una línea compartida.
- Límites por destinatario se aplican cuando `recipient` está presente.
- Conversaciones y campañas reservan en las mismas dimensiones con distinto `operationType`.

### 1.4 Evidencia Q1–Q24

Matriz completa en `W2_B6_WHATSAPP_QUOTA_VALIDATION.md`. Se reejecutaron suites PostgreSQL (15/95) incluyendo 8 pruebas de cuota WhatsApp, sin fallos. SQL de migración 67 validado. No se amplió el esquema.

### 1.5 Cierre B5

Evidencia SIGTERM y `/ready` draining en `W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md`. Shutdown usa `Date.now()`; sustitución por reloj monotónico queda como mejora no bloqueante. Validación en laboratorio aislado.

### 1.6 Benchmark B6

Unit 200/1956 (2 omitidos sin emulador); con emulador 201/1958. Postgres 15/94 (1 omitido); con datos 15/95. No se considera probado el impacto solo con reposo.

## 2. Inventario de responsabilidades programadas (B7.1)

| Ruta | Handler | Trabajo durable | Disparador | Frecuencia | Concurrencia | Idempotencia/Fencing |
|---|---|---|---|---|---|---|
| `/tasks/reconcile` | `reconcilePendingBackgroundTasks` | Reconciliación transversal | Scheduler / arranque | 5 min | Páginas 50, tope 250/tipo | Dispatch por ID |
| `/tasks/process-inbox` | `InboxProcessorService.processEventById` | Inbox | Cloud Tasks / reconciler | por evento | Claim condicional | `InboxEvent` |
| `/tasks/process-outbox` | `OutboxProcessorService.processEventById` | Outbox | Cloud Tasks / reconciler | por evento | Claim condicional, 5 min | `OutboxEvent` + `wamid` |
| `/tasks/process-batch` | `InboxProcessorService.processBatch` | Ventanas | Cloud Tasks / reconciler | por ventana | Advisory lock, lease 5 min | `BatchWindowClaim` |
| `/tasks/notifications` | `RealtimeOutboxRelay.processEventById` | Realtime | Cloud Tasks / reconciler | por evento | Claim condicional, 30 s | `RealtimeOutboxEvent` |
| `/tasks/export` | `ExportProcessorService.processJobById` | Exportaciones | Cloud Tasks / reconciler | por job | Claim condicional | `ExportJob` |
| `/tasks/process-bulk-job` | `BulkActionWorker.processJobById` | Bulk | Cloud Tasks / reconciler | por job | Advisory lock + cooldown | `ConversationBulkJob` |
| `/tasks/process-media` | `MessageMediaService.processAttachment` | Media | Cloud Tasks / reconciler | por adjunto | Claim condicional, intentos | `Attachment` |
| `/tasks/process-campaign` | `CampaignWorkerService.processBatch` | Campañas | Cloud Tasks / reconciler | por campaña | Claim `queued→sending` | `CampaignRecipient` |
| `/tasks/cron/sync-media` | `MessageMediaService.reconcile` | Media recovery | Scheduler (nuevo) | 5 min | Secuencial, 30 filas | `processingState` + intentos |
| `/tasks/cron/sync-delivery-status` | `DeliveryStatusService.reconcile` | Recibos | Scheduler (nuevo) | 5 min | Secuencial, 200 filas | wamid/status |
| `/tasks/cron/process-bulk-actions` | `BulkActionWorker.tick` | Bulk recovery | Scheduler (nuevo) | 2 min | 100 ítems | job/item |
| `/tasks/cron/cleanup-exports` | `ExportProcessorService.reconcile` | Limpieza exports | Scheduler (nuevo) | 1 h | 100 filas | `expiresAt` |
| `/tasks/cron/reconcile-care-mode` | `reconcileCareMode` | Care mode | Scheduler (nuevo) | 1 h | 100 handoffs/tenant | por tenant ALS |

## 3. Matriz de cobertura por entorno (B7.2)

| Entorno | Polling interno | Cloud Tasks | Scheduler | Relay dedicado | Recuperación tras reinicio |
|---|---|---|---|---|---|
| Docker dev | API inbox off, worker inbox+outbox on | no | no | sí, único escáner | polling + reconciler al arranque |
| Docker QA | igual dev | no | no | sí | igual |
| Docker prod | igual dev | no | no | sí | igual |
| Worker autónomo | todos on (default) | no | no | embebido por defecto | polling + reconciler |
| GCP Cloud Run worker | `DISABLE_INTERNAL_POLLING=true` | sí | jobs versionados | dedicado, min 0 + throttling (bloqueo) | Tasks + reconciler cada 5 min |
| GCP realtime relay | n/a | por ID | no | dedicado | reconciler + Tasks por evento |

Responsabilidades sin invocador previo ahora tienen job versionado. No se reintrodujo doble escáner realtime.

## 4. Cron versionados (B7.3)

Script: `deploy-infrastructure.sh`. Función idempotente `ensure_scheduler_job` crea o actualiza por nombre estable. Jobs y rutas documentados en §2. Autenticación OIDC con invoker SA; audience = URL del worker. Retry/backoff según variables existentes. No se ejecutó contra GCP real.

## 5. Autenticación de tareas internas (B7.4)

- Cloud Tasks/Scheduler invocan worker con OIDC.
- Worker Cloud Run no es anónimo.
- Compose/Caddy dependen de red privada; la app no añade una segunda frontera.
- `/healthz` y `/ready` no requieren auth a nivel app; Cloud Run IAM protege el servicio.
- Draining: `/tasks/*` devuelve 503 con `Retry-After` cuando admisión cerrada.
- No se modificó IAM real ni se crearon grants amplios.

## 6. Reconciliación durable (B7.5)

Cobertura en `background-task-reconciler.service.ts`: inbox, outbox, realtime outbox, batch windows, campaigns, bulk, media, exports. Redescubrimiento de señales perdidas, recuperación de leases vencidos, exclusión de inciertos, reprogramación por cuota agotada. Correlación tenant-aware. Fencing mediante claims. Admisión cerrada durante draining.

## 7. Realtime relay en GCP (B7.6)

Incompatibilidad: relay dedicado con escaneo continuo de 250 ms, `min-instances=0` y `--cpu-throttling`. Opciones:

- A. Relay dedicado con `min-instances=1` y CPU always-on: continuidad, costo recurrente; requiere aprobación.
- B. Activación por señales: menor costo, latencia variable.
- C. Recuperación acotada + reconciliación: compatible con min 0; ya existe reconciler.

Decisión: no se modificó la configuración de capacidad. Bloqueo explícito; se solicita aprobación para opción A si se requiere continuidad estricta. Docker conserva relay dedicado como propietario único.

## 8. Pruebas C1–C22

| ID | Descripción | Evidencia | Estado |
|---|---|---|---|
| C1 | Inventario completo de rutas programables | `worker-app.ts`, §2 | OK |
| C2 | Correspondencia jobs versionados ↔ handlers | `deploy-infrastructure.sh`, worker-app tests | OK |
| C3 | Reaplicación sin jobs duplicados | `ensure_scheduler_job` create/update | OK (estático) |
| C4 | Validación config autenticación | Compose + deploy scripts | OK (estático) |
| C5 | Solicitud no autorizada | Cloud Run IAM (no ejecutado real) | Bloqueante de verificación real |
| C6 | Ejecución cron duplicada | Claims/idempotencia | OK |
| C7 | Dos reconciliadores concurrentes | reconciler + claims | OK |
| C8 | Pérdida de señal y redescubrimiento | reconciler tests | OK |
| C9 | Reinicio con trabajos pendientes | reconciler tests | OK |
| C10 | Lease vencido y recuperación segura | postgres/unit tests | OK |
| C11 | Operación incierta excluida de reenvío | outbox/campaign tests | OK |
| C12 | Cuota agotada y reprogramación durable | whatsapp-quota postgres tests | OK |
| C13 | Aislamiento cross-tenant | tenant tests + reconciler | OK |
| C14 | Cron invocado durante draining | worker-app AdmissionClosedError | OK |
| C15 | Fallo PostgreSQL durante reconciliación | unit tests (mocks) | OK |
| C16 | Recuperación de exportaciones | reconciler + export tests | OK |
| C17 | Recuperación de media | reconciler + media tests | OK |
| C18 | Recuperación bulk | reconciler + bulk tests | OK |
| C19 | ReconcileCareMode dentro del tenant correcto | worker code + tenant tests | OK |
| C20 | Relay dedicado propietario único en Docker | deployment-config tests | OK |
| C21 | Compatibilidad modo autónomo | worker code | OK |
| C22 | Ausencia de superposición innecesaria cron/reconciler | env intervals + cron | OK |

## 9. Validación integral

- Prisma validate: OK.
- Prisma generate: OK.
- Migraciones: 68.
- Typecheck backend: OK.
- Typecheck tests: OK.
- Lint backend: 0 errores, 1 warning preexistente.
- Unit: 200 suites / 1956 tests (2 omitidos sin emulador); con emulador 201 / 1958.
- Postgres: 15 suites / 94 tests (1 omitido); con datos 15 / 95.
- Frontend: 111 suites / 675 tests; typecheck OK.
- Compose dev/QA/prod: config válido con env.
- `git diff --check`: OK.
- Bash syntax deploy-infrastructure.sh: OK.

## 10. Benchmark

- Reconciliación sin pendientes y con backlog: cubierto por reconciler tests y B4.
- Cron concurrentes: no medidos en esta pasada.
- Reprogramación por cuota agotada: cubierto por pruebas de cuota.
- Realtime relay: latency 250 ms en Docker; GCP bloqueado.
- Recuperación tras pérdida de señal: cubierto por B4.

## 11. Compatibilidad y rollback

- Docker y GCP compatibles: no se cambiaron contratos de runtime.
- Activación segura de cron: prepare-only por defecto (pausados).
- Prevención de invocaciones duplicadas: claims/idempotencia.
- Rollback: revertir script/docs; jobs existentes se pausan manualmente; no hay migraciones nuevas.

## 12. Bloqueantes

- Verificación real de IAM/Scheduler en GCP no realizada.
- Decisión de capacidad del relay dedicado pendiente de aprobación.
- Sustitución de `Date.now()` por reloj monotónico en shutdown no realizada.

## 13. Elementos no verificados

- Ejecución real de jobs en GCP.
- Latencias p95/p99 de cron en producción.

## 14. Estado de Git

- Rama `develop`, sin commits ni push.
- Cambios locales preservados; migraciones 65–67 sin modificar.
- Nuevos cambios B7: `deploy-infrastructure.sh`, `docs/deploy/deploy-gcp.yml`, documentación.

## 15. Clasificación

B7: **COMPLETADO** en alcance local y versionado. Se solicita autorización para W2-B8. No se inicia B8 automáticamente.
