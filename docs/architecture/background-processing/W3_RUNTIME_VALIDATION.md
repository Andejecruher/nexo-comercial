# W3_RUNTIME_VALIDATION.md — Validación de runtime, activación y ciclo de vida (W3.5-D/H)

**Estado:** W3.5 COMPLETADO en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb`
**Fecha:** 2026-12-22.

## 1. Alcance y entorno

Esta validación cubre W3.5-D (ownership y topologías efectivas con procesos reales) y W3.5-H (graceful shutdown real con SIGTERM). No sustituye la validación de Docker/Make (`W3_DOCKER_SMOKE_VALIDATION.md`) ni la de concurrencia/fault injection (`W3_CONCURRENCY_VALIDATION.md`).

- Procesos reales: `backend/dist/{worker.js,server.js,realtime-relay.js}` compilados con `pnpm --dir backend build`, ejecutados con Node `v24.22.3` en el host del laboratorio.
- PostgreSQL 16 aislado: `nexo-w35-9f3a-lab-postgres-1`, `127.0.0.1:25432` (bases `nexo_w35`, `nexo_w35_tests`, `nexo_w35_bench`, `nexo_w35_fault`; 68 migraciones).
- Emulador Pub/Sub aislado: `nexo-w35-9f3a-lab-pubsub-emulator-1`, `127.0.0.1:28680`.
- Credenciales y flags sintéticos; `NODE_OPTIONS` con el preload local de aislamiento `/tmp/opencode/w2b0/lab-isolate.js` y `--experimental-vm-modules`. No se llamó a WhatsApp, GCS, Google Cloud Tasks, Drive ni otro proveedor real.
- Evidencia cruda (no versionada): `/tmp/opencode/w35lab/runtime-final3-stdout.json`, `/tmp/opencode/w35lab/runtime-final3-stderr.log` (vacío), `/tmp/opencode/w35lab/runtime-final2/*.log`, `/tmp/opencode/w35lab/runtime-cloud-tasks.out`, `/tmp/opencode/w35lab/runtime-repeated-signal.out`.
- Arneses: `/tmp/opencode/w35lab/runtime-validation.js`, `/tmp/opencode/w35lab/signal-ready-probe.js`, `/tmp/opencode/w35lab/cloud-tasks-probe.sh`, `/tmp/opencode/w35lab/repeated-signal-probe.sh`.

## 2. W3.5-D · Topología efectiva con procesos reales

| Escenario | Flags efectivos | Evidencia observada | Resultado |
|---|---|---|---|
| Worker autónomo (defaults) | `WORKERS_ENABLED=true`, `DISABLE_INTERNAL_POLLING=false`, `BACKGROUND_EXECUTION_BACKEND=polling`, `REALTIME_EMBEDDED_RELAY_ENABLED` sin definir | `worker.started` con `workersEnabled:true`, `backgroundExecutionBackend:"polling"`, `realtimeEmbeddedRelayEnabled:true`, `realtimeEmbeddedRelayActive:true`; `/ready` 200; pollers y relay embebido activos en logs de benchmark | Conforme |
| Worker Docker con relay dedicado | `REALTIME_DURABLE_ENABLED=true`, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | `worker.started` con `realtimeEmbeddedRelayEnabled:false`, `realtimeEmbeddedRelayActive:false`; relay dedicado `realtime_relay.started` en puerto 28101, `intervalMs:250` | Conforme |
| API | Configuración por defecto/local | `server.js` `/ready` 200 con `checks.postgres=ok`; `resolveActivationPlan('api', env)` sin pollers de dominio (cubierto por `activation-policy.test.ts`, 21 tests) | Conforme |
| Worker GCP request-driven simulado localmente | `BACKGROUND_EXECUTION_BACKEND=cloud_tasks`, `DISABLE_INTERNAL_POLLING=true`, `WORKERS_ENABLED=true`, `REALTIME_DURABLE_ENABLED=false`, `REALTIME_EMBEDDED_RELAY_ENABLED=false`, `GCP_PROJECT_ID=nexo-w35-9f3a-synthetic`, `GCP_LOCATION=us-central1`, `TASKS_QUEUE_NAME=w35-synthetic-queue`, `WORKER_SERVICE_URL=https://worker-w35.example.test`, `TASKS_SERVICE_ACCOUNT_EMAIL=worker-w35@example.test`, ADC sintético | `worker.idle` con `reason:"internal_polling_disabled"`; `worker.started` con `backgroundExecutionBackend:"cloud_tasks"`, `realtimeEmbeddedRelayActive:false`; `/ready` 200 con `{"workersEnabled":true,"internalPollingDisabled":true,"backgroundExecutionBackend":"cloud_tasks"}`; `POST /tasks/process-outbox` con UUID inexistente → 200 `{"status":"not_found"}`; `POST /tasks/reconcile` → 200 `{"status":"reconciled","attempted":0,"failed":0,"capped":false}`; SIGTERM → exit 0 | Conforme localmente; no demuestra IAM, Cloud Scheduler, Cloud Tasks ni Cloud Run reales |
| Relay dedicado con flags incompatibles | `WORKERS_ENABLED=false` | Exit code 1 en 737 ms; log `realtime_relay.incompatible_config` con `hazards:["workers_disabled"]`; sin `realtime_relay.started` | Conforme (fail-fast) |

### Comprobaciones de ausencia de duplicidad y readiness

- En Docker/QA/proD el relay embebido del worker se desactiva (`REALTIME_EMBEDDED_RELAY_ENABLED=false`) y el relay dedicado queda como único escáner; la medición realtime lo respalda (`W3_RUNTIME_BENCHMARK.md`: 480 SQL/min con relay dedicado frente a 600 con ambos escáneres).
- `/ready` devuelve 200 en worker, API y relay solo tras completar inicialización; el detalle de drenado se valida en §3.
- El worker request-driven local arrancó con dispatcher de Cloud Tasks construido en modo `cloud_tasks`, sin invocar `createTask` porque no había trabajo elegible y se usó un UUID inexistente.
- No se modificaron flags, topología versionada ni frecuencias para obtener estos resultados.

## 3. W3.5-H · SIGTERM real y presupuesto de apagado

Evidencia principal: `/tmp/opencode/w35lab/runtime-final3-stdout.json` (stderr vacío) y logs en `/tmp/opencode/w35lab/runtime-final2/`.

| Escenario | Readiness previa | Señal → salida | Código | Evidencia de log / comportamiento |
|---|---:|---:|---:|---|
| Worker en reposo | `/ready` 200 | 29 ms | 0 | `worker.stopping` → `worker.stopped`; `activeRemaining:0` |
| API en reposo | `/ready` 200 | 37 ms | 0 | `Señal SIGTERM recibida` → `Servidor cerrado limpiamente.` |
| Relay en reposo | `/ready` 200 | 21 ms | 0 | `realtime_relay.stopping` → `realtime_relay.stopped` |
| Worker durante startup | n/a (sin `/ready`) | 63 ms | 0 | `worker.startup_draining` antes de terminar arranque; `worker.started:false`; sin pollers; marker de handler temprano anterior a `prisma.connected` |
| API durante startup | n/a (sin `/ready`) | 89 ms | 0 | Señal capturada antes de `prisma.connected`; cierre limpio |
| Relay durante startup | n/a (sin `/ready`) | 58 ms | 0 | Señal capturada antes de `prisma.connected`; `realtime_relay.stopped` |
| Worker con operación activa (`/tasks/cron/sync-media` retenida por lock) | `/ready` 200 | 4.414 ms | 0 | Lock mantenido 6.151 ms; operación activa completó 200 `{"status":"completed"}` en 5.182 ms; `activeFinishedBeforeExit:true`; salida 65 ms después de liberar lock; `worker.stopped` con `activeRemaining:0` |
| Worker con agotamiento de presupuesto (`SHUTDOWN_TIMEOUT_MS=2000`) | `/ready` 200 | 2.029 ms | 1 | `worker.stopping:true`, `worker.shutdown_timeout:true`, `worker.stopped:false`; operación activa recibió corte de conexión (`socket hang up`) |
| Relay con ciclo activo | `/ready` 200 | 4.641 ms | 0 | Lock mantenido 6.120 ms; salida 22 ms después de liberar lock; `realtime_relay.stopped:true` |
| Señales repetidas (worker con operación activa) | `/ready` 200 | 1.090 ms | 0 | Segundo SIGTERM registró `worker.shutdown_signal_ignored`; no inició apagado concurrente; operación HTTP activa terminó 200 `{"status":"completed"}` |

### Observaciones de drenado y readiness

- Durante draining, `/ready` y `/tasks/*` sobre una conexión keep-alive ya abierta pasan a 503/`Retry-After: 5` en la lógica de admisión (`worker-app.test.ts` lo verifica con `isAdmissionOpen=false`). En el proceso real, `healthServer.close()` deja de aceptar conexiones nuevas antes de que el cliente pueda reutilizar el socket: una conexión nueva recibe `ECONNREFUSED` y la keep-alive existente puede ser cerrada. Se registra como comportamiento observado de Node/HTTP, no como defecto bloqueante; el apagado no admite nuevas tareas.
- El orden efectivo observado/implementado es: cerrar admisión → detener timers/pollers → cerrar servidor HTTP → drenar operaciones activas dentro del presupuesto monotónico → disponer transporte Pub/Sub → desconectar Prisma → exit 0; el timeout fuerza exit 1.
- Las señales durante `starting` se capturan antes de `prisma.connect()` y se reproducen contra el runner real; no se pierden ni dejan el proceso listo.
- `workerActiveOperation` demuestra que existía una operación activa antes de SIGTERM (no es un `activeRemaining:0` vacío): la petición HTTP quedó pendiente del lock y terminó antes de la salida.

### Límites y riesgos residuales observados

- En el escenario de fault injection con emulador Pub/Sub caído, el relay dedicado excedió el timeout de apagado y salió con código 1 a los 10.021 ms sin registrar `realtime_relay.stopped` (ver `W3_CONCURRENCY_VALIDATION.md`). El presupuesto forzado evitó un cuelgue indefinido, pero no hubo cierre limpio del transporte en esa condición; queda como riesgo residual a observar/mejorar en una fase autorizada.
- No se validó la gracia efectiva de Cloud Run, IAM de Cloud Tasks, Scheduler real ni percentiles bajo carga productiva.
- No se declara producción lista.

## 4. Reproducción resumida

```bash
source /tmp/opencode/w35lab/env.sh
cd /home/andejecruher/Documents/GitHub/Andejecruher/nexo-comercial/backend
# build previo: pnpm --dir backend build
node /tmp/opencode/w35lab/runtime-validation.js   # W3.5-H local lab (requiere PostgreSQL/Pub/Sub aislados)
/tmp/opencode/w35lab/cloud-tasks-probe.sh        # W3.5-D request-driven simulado
/tmp/opencode/w35lab/repeated-signal-probe.sh    # señales repetidas
```

Los scripts usan únicamente el laboratorio `nexo-w35-9f3a-lab` y credenciales sintéticas; sus reportes crudos quedan fuera de Git en `/tmp/opencode/w35lab/`.

## 5. Clasificación

**W3.5-D y W3.5-H: COMPLETADOS** en alcance local/versionado, con los límites GCP y la anomalía de apagado del relay bajo Pub/Sub caído documentados. **W3.5: COMPLETADO en alcance local/versionado**; no avanzar automáticamente a W3.6.
