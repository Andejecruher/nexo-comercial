# Presupuesto de ejecución y apagado ordenado · W2-A

**Decisión:** el presupuesto de apagado debe ser menor que la gracia efectiva del entorno y debe declararse explícitamente por entorno. W2-B1 alineó solo la gracia Docker: `stop_grace_period: 20s` en API, worker y relay > `SHUTDOWN_TIMEOUT_MS=15s`. Sigue sin cumplirse en Cloud Run (sin gracia de terminación declarada en la referencia YAML) y el worker todavía detiene pollers sin esperar la mayoría de las promesas activas; el drenado ordenado es W2-B5 y no se implementó.

Etiquetas usadas: **Medido** (observado en ejecución), **Configurado** (valor en código/config), **Documentado por proveedor** (referencia oficial no verificada en este repo), **Inferido** (deducción razonada), **Desconocido** (sin evidencia).

**B4-R:** sin cambios de presupuesto; se contuvo el camino HTTP 200 para `uncertain` (ver `W2_B4_CORRECTIVE_VALIDATION.md`).

**B5/B8:** presupuesto global implementado en `ProcessLifecycle` (`SHUTDOWN_TIMEOUT_MS`, default 15000). Deadline único; tiempo restante medido con reloj monotónico (`performance.now()` desde B8) para evitar saltos del reloj del sistema. Los leases temporales durables siguen usando el reloj PostgreSQL (`clock_timestamp()`). Docker gracia 20s > timeout 15s. Cloud Run gracia no declarada (no asumida).

## 1. Inventario de timeouts y leases

### 1.1 Proveedores HTTP y SDK

| Operación | Valor | Etiqueta | Evidencia / límite |
|---|---:|---|---|
| Meta WhatsApp HTTP (`post`) | `runtimeConfig.httpTimeoutMs`; W1 documenta 10 s | Configurado | `whatsapp.provider.ts:102-103`; el valor por línea viene del resolver, default W1 = 10 s; no se verificó cada línea real. |
| Campaña Meta `fetch` | 20 s fijo | Configurado | `campaign-worker.service.ts:143-151` (`AbortSignal.timeout(20_000)`). |
| Media Meta descarga / upload | 30 s | Configurado | `MEDIA_POLICY.timeoutMs` (`media-policy.ts:7`); `WhatsAppProvider` upload/download en líneas 525,572,584. |
| GCS media upload | 120 s | Configurado | `gcs-media-storage.ts:124` (`AbortSignal.timeout(120_000)`). |
| GCS export upload | 120 s | Configurado | `gcs-file-storage.provider.ts:56`. |
| Google Drive delete (legacy) | 30 s (según W1) | Configurado no re-verificado en W2-A | Referencia W1; no se inspeccionó línea exacta en este bloque. |
| IA chat | `AI_TIMEOUT_MS=30.000` | Configurado | `env.config.ts`; proveedores reciben `abortSignal`; tiempo efectivo por SDK **desconocido**. |
| Multimodal general | `NVIDIA_MULTIMODAL_TIMEOUT_MS=30.000` | Configurado | `multimodal.service.ts:44-71`; usa `AbortController` + `Promise.race`. |
| NVIDIA Riva transcripción | `NVIDIA_RIVA_TIMEOUT_MS=20.000`, max retries 1 | Configurado | `nvidia-riva.service.ts`/`env.config.ts`. |
| Herramienta externa | `tool.timeoutMs` con clamp 250–15.000 ms en fetch; `ToolRunner` timeout por defecto 30 s | Configurado | `external-tool.runner.ts:28-37`, `tool.runner.ts:47,85-111`. El `Promise.race` del runner no cancela el fetch si gana su timeout. |
| Mailtrap | `MAIL_SEND_TIMEOUT_MS=10.000` | Configurado | `mailtrap-email.provider.ts:39-40`. |
| Plantilla Meta Graph | 10 s por defecto; binario 60 s | Configurado | `template-management.service.ts:114-121,296-307`. |
| Cloud Tasks `createTask` | 1.000 ms, `retry:null` | Configurado | `cloud-tasks-dispatcher.service.ts:119-120`. Es timeout de creación de tarea, no del handler. |
| Pub/Sub publish | Sin timeout explícito en repo | Desconocido | Cliente `@google-cloud/pubsub`; valor efectivo no verificado. |
| p50/p95/p99 de proveedores | Sin medición | Desconocido | W1 declaró desconocidos; no hay percentiles reales en repo. |

### 1.2 Leases, renovaciones y barridos

| Trabajo | Lease / vigencia | Renovación | Reloj usado | Etiqueta | Evidencia |
|---|---|---|---|---|---|
| Inbox individual | 300 s | No hay renovación dedicada | `Date.now()` en `processEventById`; SQL `now()` en claim | Configurado / Inferido | `inbox-processor.service.ts:37,105-111,260-322` |
| Batch window / claim | 300 s (`BATCH_WINDOW_LEASE_MS`) | No; recuperación por vencimiento | `clock_timestamp()` DB | Configurado | `inbox-processor.service.ts:34,358,546+` |
| Outbox | 300 s | No | SQL `now()` en claim; `Date.now()` en chequeo JS | Configurado | `outbox-processor.service.ts:37,136-140,393-416` |
| Outbox event individual | 300 s | No | `Date.now()`/SQL | Configurado | `outbox-processor.service.ts:136-140,447-463` |
| Campaña `sending` | 120 s | No | `Date.now()` en JS | Configurado / Inferido | `campaign-worker.service.ts:65-70` |
| Bulk item `running` | 300 s | Sí: refresh de todo el lote por ítem (`claimedAt`) | `Date.now()` JS | Configurado | `bulk-action-worker.service.ts:72-78,103-107` |
| Media Attachment | 300 s | No | `Date.now()` JS | Configurado | `media-policy.ts:9`, `message-media.service.ts:39-107` |
| Realtime relay | 30 s stale | No | Mezcla `Date.now()` y SQL `now()` | Configurado | `realtime-outbox-relay.service.ts:88-91,136-164` |
| FSM conversation lease | 120 s default, 300 s máx | No explícita; cálculo por timeout IA + buffer | DB `fsm_locked_at` (probable `now()`) | Configurado | `fsm-lock.service.ts:13-14`; `fsm-router-v2.ts` |
| Export watchdog | 900 s (`EXPORT_WATCHDOG_TIMEOUT_MS`) | No | `Date.now()`/DB en reconcile | Configurado | `env.config.ts:131`, `export-job.service.ts:160-180` |
| Export limpieza automática | 1 h (`EXPORT_RECONCILE_INTERVAL_MS`) | N/A | Timer JS/worker | Configurado | `env.config.ts:128`, `worker.ts:127-135` |
| Atención reconcile | 1 h (`ATTENDANCE_RECONCILE_INTERVAL_MS`) | N/A | Timer JS | Configurado | `env.config.ts:136`, `worker.ts:210-219` |

### 1.3 Entornos de ejecución y terminación

| Entorno / parámetro | Valor | Etiqueta | Evidencia |
|---|---|---|---|
| Cloud Run worker | timeout 300 s, concurrency 50, min 0, max 5, 1 CPU, 1 GiB | Configurado en referencia | `docs/deploy/deploy-gcp.yml` |
| Cloud Run relay | timeout 300 s, concurrency 1, min 0, max 2; comentario del código pide min ≥1 y CPU always allocated | Configurado en referencia; contradicción | `deploy-gcp.yml`; `realtime-relay.ts:9` |
| Cloud Run API | timeout 3.600 s, concurrency 80, min 0, max 5 | Configurado en referencia | `deploy-gcp.yml` |
| Cloud Run termination grace | Sin campo explícito en YAML/script | Desconocido | No verificado en proyecto real |
| Cloud Tasks dispatch deadline | Dispatcher no fija `dispatchDeadline` | Desconocido / no configurado | `cloud-tasks-dispatcher.service.ts:91-120` |
| Cloud Tasks cola (referencia) | 20/s, 10 simultáneas, 8 intentos, 10–600 s, 5 doblajes, 3.600 s reintentos | Configurado en `deploy-infrastructure.sh` (según `EXECUTION_MODES.md`) | Referencia no verificada en GCP real |
| Cloud Scheduler reconcile | cada 5 min, deadline 300 s, 5 reintentos, backoff 30–300 s, 600 s duración | Configurado en referencia | `deploy-infrastructure.sh:335-349` (según W1) |
| Docker worker/API/relay | `stop_grace_period: 20s` declarado en dev/QA/prod; sin `stop_signal` explícito ni `init` | Configurado (W2-B1) | `docker-compose.dev.yml`, `.qa.yml`, `.prod.yml` |
| Docker default stop grace | 10 s | Documentado por proveedor (Docker) | Default de Compose/Docker; sobrescrito a 20 s en los tres servicios relevantes |
| `SHUTDOWN_TIMEOUT_MS` | 1000–60000 ms, default 15000 | Configurado | `env.config.ts:37`; 15 s < 20 s de gracia Docker tras B1 |
| Worker health port | `process.env.PORT ? env.PORT : env.WORKER_HEALTH_PORT`; defaults `PORT=8000`, `WORKER_HEALTH_PORT=8010`; Compose fija `PORT=8000`; Cloud Run inyecta `PORT=8080` y declara `WORKER_HEALTH_PORT=8080` | Configurado / medido en laboratorio | `worker.ts:259`, `env.config.ts:35-36`, Compose W2-B1. Laboratorio B1: `/healthz` respondió 200 en 8000 y ECONNREFUSED en 8010; `worker.started` registró `workerHealthPort: 8000`. |
| Relay health | `app.listen(env.PORT)`; Compose fija `PORT=8000`; healthcheck QA/prod `127.0.0.1:8000/ready`; laboratorio B1 verificó `/ready` en 8000 | Configurado / medido en laboratorio | `realtime-relay.ts`, Compose W2-B1. |
| p50/p95/p99 de duración de lote, proveedor, apagado | Sin medición | Desconocido | No hay percentiles medidos; W0 midió SQL/CPU, no latencias. |

## 2. Comportamiento actual de SIGTERM/SIGINT y trabajo activo

### `worker.ts`

- Los handlers `SIGTERM`/`SIGINT` se registran al final (`worker.ts:311-312`), después de conectar Prisma, iniciar pollers, reconciliación inicial y `app.listen`. Una señal durante el arranque no tiene handler propio.
- `shutdown` (`worker.ts:263-312`): marca `isShuttingDown`, llama `stop()` de inbox/outbox (limpia timers), limpia timers de relay/export/atención, llama `stopExportWorker`, `stopCampaignWorker`, `stopMessageMedia`, `stopDeliveryStatuses` (todos `void` sin await), crea timer de salida forzosa `SHUTDOWN_TIMEOUT_MS` y cierra `healthServer`.
- Dentro de `healthServer.close()` espera secuencialmente solo `bulkWorker.stop()` (que sí espera su `tick` en curso), `realtimeTransport?.dispose()`, `prisma.disconnect()` y sale. No hay await de promesas en vuelo de inbox, outbox, campaña, export, media, delivery, reconcile de export/atención, ni de handlers HTTP de tareas ya aceptados. `server.close` espera conexiones, pero no garantiza que la lógica desacoplada termine antes que el timer forzado.
- `unhandledRejection`/`uncaughtException` salen con `process.exit(1)` inmediato (`worker.ts:315-331`).

### `realtime-relay.ts`

- `shutdown` limpia el intervalo, arma deadline `SHUTDOWN_TIMEOUT_MS` y dentro de `server.close` espera `inFlight` antes de `transport.dispose()` y `prisma.disconnect()`. Es más ordenado que el worker, pero no pausa readiness (`/ready` sigue 200 hasta cerrar) y no fija gracia del entorno. Si la señal llega durante arranque antes de registrar handlers (`realtime-relay.ts:51-52`), no se captura.

### Trabajo activo identificado al apagar

- Pollers: inbox, outbox, media, delivery, campaigns, export worker, bulk worker; timers de reconciliación de export y atención; relay embebido; reconciliación inicial de tareas (`worker.ts:220-225`).
- Handlers HTTP: `/tasks/process-*`, `/tasks/cron/*`, `/tasks/reconcile`, `/healthz`, `/ready` (`worker-app.ts`).

## 3. Diseño de apagado ordenado para W2-B

Objetivo: al recibir SIGTERM/SIGINT, dejar de admitir trabajo nuevo, conservar ownership mientras haya efectos sin resolver, preservar estados inciertos y cerrar recursos en orden dentro de un presupuesto menor que la terminación del entorno.

### Fases

1. **Instalar handlers al principio** de `startWorker`/relay, antes de `prisma.connect()` y antes de cualquier poller/`listen`. Antes de terminar la inicialización: si hay señal, abortar inicio ordenadamente sin claims nuevos.
2. **Marcar `draining`** en memoria y exponerlo: `/ready` debe responder `503` (no listo para nuevo tráfico) y las rutas de tarea deben rechazar nuevas admisiones con respuesta reintentable (`503` o `Retry-After`) para que Cloud Tasks reintente en otra instancia; `/healthz` puede mantenerse hasta el cierre final o reflejar estado según probe configurado. No confundir `draining` con `noop`: no se debe aceptar y devolver 200 un trabajo que no se procesó.
3. **Cortar admisión de claims**: detener timers/pollers y dejar de reclamar filas de inbox/outbox/media/campaña/bulk relaya/export. Registrar `draining_started` con timestamp y deadline calculado.
4. **Presupuesto de apagado**: `B_efectivo = min(SHUTDOWN_TIMEOUT_MS, gracia_entorno - margen_seguridad)`. Mientras la gracia real sea desconocida, usar el menor de los defaults documentados con margen; en Docker actual (gracia 10 s, timeout 15 s) el presupuesto efectivo no puede ser 15 s. Propuestas alternativas a aprobar en W2-B:
   - Docker: **aplicado en W2-B1**: `stop_grace_period: 20s` mayor que `SHUTDOWN_TIMEOUT_MS` (15 s) con margen, para evitar cortar trabajo legítimo antes del timer interno. Alternativa considerada: bajar `SHUTDOWN_TIMEOUT_MS` por debajo de la gracia default de 10 s; se descartó para no acortar el drenado. B5 sigue siendo necesario para que el worker realmente espere trabajo activo dentro de ese presupuesto.
   - Cloud Run: declarar y verificar la gracia de terminación soportada por la revisión usada y alinear `SHUTDOWN_TIMEOUT_MS` por debajo; el timeout de request 300 s no equivale a gracia de SIGTERM. Validar con instancia real antes de fijar números; sin cambios en B1.
5. **Esperar trabajo activo con registro de promesas**: cada procesador/adaptador debe registrar sus ejecuciones en curso (por ejemplo `inFlight` set) y exponer `drain(deadline)`. Mantener lease/renovación mientras el efecto esté en curso; no liberar el claim a `pending` si ya se inició un efecto externo no confirmado.
6. **Cancelar solo lo seguro**: antes de iniciar efecto externo se puede cancelar/abortar y devolver a `pending` de forma condicional por token; una vez iniciado el HTTP, no se cancela por presupuesto (abortar el cliente no revierte el efecto). Si el presupuesto vence con trabajo en vuelo, no forzar `failed` ni reintento; dejar el estado persistido (`sending`/`processing`/`rezando`) para recuperación por reconciliación/política de incertidumbre. El timer de salida forzosa puede terminar el proceso; el estado durable debe ser coherente.
7. **Cerrar recursos en orden**: primero rechazar admisión y cerrar/unir tareas HTTP dentro del presupuesto; detener timers; esperar promesas activas hasta deadline; disponer transporte Pub/Sub después de terminar publicaciones en vuelo; cerrar Prisma al final. Registrar `worker.stopped`, `draining_timeout` y trabajos no terminados con IDs/estado (sin payload sensible).
8. **Sin release optimista**: si un claim no puede cerrarse o liberarse condicionalmente, dejarlo con su lease actual/vencida; la siguiente instancia lo reclama solo conforme a la política de incertidumbre. Nunca limpiar `lockedBy` ni marcar `uncertain` como `pending` por el solo hecho de apagar.

### Comparación Docker vs Cloud Run

| Aspecto | Docker Compose | Cloud Run (referencia) |
|---|---|---|
| Señal | SIGTERM al contenedor; `stop_grace_period: 20s` tras B1; sin `init: true` | SIGTERM de la plataforma; gracia no declarada en YAML; verificar valor efectivo |
| Escalado | Proceso persistente con pollers; al apagar se pierde la instancia | min 0 en worker y relay; instancias efímeras; tareas por HTTP |
| Riesgo principal | Tras B1 el contenedor tiene 20 s > timer interno de 15 s, pero siguen sin drenarse promesas activas de inbox/outbox/campaña/export/media/delivery (B5) | Tareas HTTP en curso compiten con gracia; relay con min 0 no garantiza escaneo continuo; no asumir drenado por timeout 300 |
| Readiness | Healthcheck Compose usa `/healthz`; no retira tráfico automáticamente como LB | `/ready` debe usarse para readiness; Cloud Run puede dejar de enrutar tras señal, pero la app debe rechazar admisión |
| Configuración necesaria | Gracia Docker ya alineada; falta drenado real (B5) y captura temprana de handlers | Alinear gracia/termination con presupuesto; verificar mínimo de instancias y CPU del relay; no depender de polling en request-driven |

### Métricas y presupuesto faltante

- Medir en laboratorio con proveedores simulados y PostgreSQL real: p50/p95/p99 de cada operación, duración de shutdown con 0/1/N operaciones activas, trabajos que exceden presupuesto, tiempo de adquisición de pool, tasa de leases vencidos y porcentaje de resultados inciertos. Hasta entonces los percentiles reales son **Desconocidos** y no se fija un SLA numérico.
- El presupuesto debe validarse junto con [WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md) (reservas no deben quedar bloqueadas por procesos vivos) y [IDEMPOTENCY_AND_RECOVERY.md](IDEMPOTENCY_AND_RECOVERY.md) (no confirmar ni liberar efectos inciertos).

## B4-R4 — Presupuestos por clase de herramienta IA

| Clase | Reintentos adicionales máximos |
|---|---:|
| LLM sin efectos externos | 2 |
| Herramientas de lectura (seguras) | 2 |
| Escrituras idempotentes | 1 |
| Escrituras no idempotentes (incierto) | 0 |
| Operaciones desconocidas (incierto) | 0 |
| Errores permanentes | 0 |

Implementación: `backend/src/ai/security/tool-effect-classification.ts` (`maxAdditionalRetries`). `ToolRunner` no reintenta (más restrictivo) y no multiplica capas. Ver `W2_B4_R4_AI_EXECUTION_VALIDATION.md`.


## W2-B7

Configuración versionada de cron y autenticación de tareas internas documentada en `W2_B7_SCHEDULED_EXECUTION_VALIDATION.md`. No se modificaron presupuestos de ejecución ni límites de cuota.

## W3.2

Coordinación de inicialización/ciclo de vida extraída a `backend/src/utils/early-signal-capture.ts` + uso temprano de `ProcessLifecycle` en entrypoints. Señales registradas antes de `prisma.connect()`; readiness solo tras `markReady()`; apagado reutiliza el presupuesto monotónico W2-B5. Validación: `W3_LIFECYCLE_VALIDATION.md`.

## W4.0

Medición de línea base en reposo (laboratorio aislado, PostgreSQL 16, Pub/Sub emulador). Detalle en `W4_BASELINE.md`. No se modificaron presupuestos, timeouts ni leases.

- Worker solo (60 s): 783 SQL/min, 9,89 ms acumulados SQL, RSS ~209 MB, CPU ~74 ticks.
- Worker + relay desactivado (60 s): 1.143 SQL/min, 17,98 ms, RSS worker ~209 MB + relay ~156 MB.
- Reconciliador vacío: 564 SQL/min, 8,52 ms, 60 ciclos, latencia mediana 4 ms.
- Multi-tenant (450 eventos): 1.921 SQL/min, 127,20 ms, 450 efectos, 0 pendientes.
- Media: 37 SQL en 54 ms, señal inmediata 33 ms, recuperación 28 ms.
- Shutdown/leases: sin cambios; los valores medidos (worker en reposo ~29 ms de apagado) se mantienen coherentes con W3.5.
- No se fijan SLA numéricos nuevos ni se declara gracia Cloud Run verificada.
- W5.2: limpieza de rate_limit_counters acotada a 1000 registros por ejecución. Sin impacto en presupuesto de ejecución. Ver `W5_RATE_LIMIT_MAINTENANCE.md`.

## W4.2

Intervalos candidatos presentados para autorización (no aplicados): campañas 1→2 s, bulk 1→5 s, export 2→5 s, media/delivery 5→10 s. Realtime 250 ms, inbox 2 s, outbox 1 s, reconciliador GCP 5 min conservados. Sin cambios de leases ni timeouts. Ver `W4_POLLING_OPTIMIZATION.md`, `W4_LATENCY_TARGETS.md`.

## W4.3

Experimentos ejecutados sin cambios de leases ni timeouts. Intervalos candidatos medidos (ver `W4_INTERVAL_EXPERIMENTS.md`): bulk −42 % SQL/min, campañas −4,1 %, media −3,1 %, export −2,2 %, delivery −0,8 % (descartado). Combinado −52,2 %. Índices validados (ver `W4_INDEX_FINAL_EVALUATION.md`): inbox, realtime (condicionado), export. Ningún cambio permanente aplicado; leases y timeouts intactos.

## W3.5

- Señales tempranas validadas con procesos reales: SIGTERM durante startup se captura antes de `prisma.connect()` y el proceso sale limpiamente (worker 63 ms, API 89 ms, relay 58 ms).
- Budget efectivo observado: worker en reposo 29 ms, API 37 ms, relay 21 ms; worker con operación activa 4.414 ms y exit 0; agotamiento de presupuesto (`SHUTDOWN_TIMEOUT_MS=2000`) sale 1.
- Worker con operación activa mantuvo el lock 6.151 ms y la operación terminó en 5.182 ms; `activeFinishedBeforeExit:true`, `worker.stopped` con `activeRemaining:0`.
- Relay con ciclo activo salió 22 ms después de liberar el lock; `realtime_relay.stopped:true`.
- Límite observado: relay con Pub/Sub caído no completó apagado limpio dentro del presupuesto y salió por timeout (código 1, ~10.021 ms). El trabajo durable se recuperó al volver el broker.
- No se fijan SLA numéricos nuevos ni se declara gracia Cloud Run verificada.
- W5.2: limpieza de rate_limit_counters acotada a 1000 registros por ejecución. Sin impacto en presupuesto de ejecución. Ver `W5_RATE_LIMIT_MAINTENANCE.md`.
