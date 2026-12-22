# W3.0 · Auditoría del wiring efectivo

**Estado:** W3.0 completado en alcance local/versionado. Sin cambios de esquema, dependencias ni despliegues.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Entrypoints y responsabilidades

| Entrypoint | Archivo | Procesador / servicio | Activación |
|---|---|---|---|
| API | `backend/src/server.ts` | Rutas HTTP, WebSocket gateway, Pub/Sub push router, `RealtimeApiSubscriber`, reconciliación inicial | `WS_ENABLED` controla gateway. `REALTIME_DURABLE_ENABLED` controla path durable. API no corre pollers de dominio. |
| Worker | `backend/src/worker.ts` | Inbox, outbox, campaña, export, bulk, media, delivery, timers, relay embebido opcional | `WORKERS_ENABLED && !DISABLE_INTERNAL_POLLING`. `BACKGROUND_EXECUTION_BACKEND=polling` habilita inbox/outbox/campaña/export + relay embebido. |
| Worker HTTP | `backend/src/worker-app.ts` | Rutas `/tasks/*` por ID | Siempre se registran al arrancar; admission gate controla drenado. |
| Realtime relay dedicado | `backend/src/realtime-relay.ts` | `RealtimeOutboxRelay` cada `REALTIME_RELAY_INTERVAL_MS` | Requiere `WORKERS_ENABLED=true` y `REALTIME_DURABLE_ENABLED=true`; fail-fast si no. |
| Scheduler externo | Cloud Scheduler → worker HTTP | `/tasks/reconcile`, `/tasks/cron/*` | Configuración versionada en `deploy-infrastructure.sh`. |

## 2. Flags de activación

| Flag | Default | Efecto |
|---|---|---|
| `WORKERS_ENABLED` | true | Permite workers/timers en el proceso. |
| `DISABLE_INTERNAL_POLLING` | false | Deshabilita timers internos (modo request-driven GCP). |
| `BACKGROUND_EXECUTION_BACKEND` | polling | `polling` habilita loops autónomos; `cloud_tasks` deja handlers HTTP por ID. |
| `INBOX_POLLING_ENABLED` | true | Loop de inbox individual. |
| `OUTBOX_POLLING_ENABLED` | true | Loop de outbox. |
| `REALTIME_DURABLE_ENABLED` | true | Path durable realtime. |
| `REALTIME_EMBEDDED_RELAY_ENABLED` | true | Relay embebido en worker (default autónomo). |
| `REALTIME_RELAY_INTERVAL_MS` | 250 | Intervalo relay dedicado. |
| `WS_ENABLED` | true | Gateway WebSocket en API. |
| `OUTBOX_POLL_INTERVAL_MS` | 1000 | Intervalo inbox/outbox. |
| `INBOX_POLL_INTERVAL_MS` | 2000 | Intervalo inbox. |
| `EXPORT_RECONCILE_INTERVAL_MS` | 3600000 | Reconciliación de exports. |
| `ATTENDANCE_RECONCILE_INTERVAL_MS` | 3600000 | Reconciliación de atención. |

## 3. Inicialización de recursos

- Prisma se conecta en cada entrypoint antes de construir servicios.
- `createBackgroundTaskDispatcher()` se construye en worker y API (puede ser `undefined`).
- Transporte Pub/Sub solo si `REALTIME_DURABLE_ENABLED=true`.
- Servicios de dominio se construyen siempre en worker (para HTTP por ID), timers según flags.
- WebSocket gateway solo en API si `WS_ENABLED=true`.

## 4. Timers / pollers y propietarios

| Responsabilidad | Docker dev/QA/prod | Modo autónomo | GCP request-driven |
|---|---|---|---|
| Inbox individual | Worker (2 s) | Worker (2 s) | Cloud Tasks `/tasks/process-inbox` |
| Outbox | Worker (1 s) | Worker (1 s) | Cloud Tasks `/tasks/process-outbox` |
| Campaña WhatsApp | Worker (1 s tras tick) | Worker | Cloud Tasks `/tasks/process-campaign` |
| Bulk actions | Worker (inmediato + 1 s) | Worker | Scheduler `/tasks/cron/process-bulk-actions` |
| Export worker | Worker (arranque + 2 s) | Worker | Cloud Tasks `/tasks/export` |
| Media reconcile | Worker (5 s) | Worker | Scheduler `/tasks/cron/sync-media` |
| Delivery status | Worker (5 s) | Worker | Webhook + Scheduler |
| Export reconcile | Worker (1 h) | Worker | Scheduler `/tasks/cron/cleanup-exports` |
| Care mode | Worker (1 h) | Worker | Scheduler `/tasks/cron/reconcile-care-mode` |
| Realtime outbox scan | Relay dedicado (250 ms) | Worker embebido (1 s) | `/tasks/notifications` + scheduler |
| Startup reconciliation | Worker (si polling interno) | Worker | API al arrancar + Scheduler |

## 5. HTTP / Cloud Tasks / relay / reconciliador

- HTTP worker: rutas por ID en `createWorkerApp`; Cloud Tasks las invoca con OIDC en GCP o red privada en Docker.
- Relay dedicado: único escáner realtime continuo en Docker dev/QA/prod.
- Reconciliador: `reconcilePendingBackgroundTasks` en páginas acotadas; worker solo si polling interno; API siempre al arrancar; GCP vía Scheduler.
- Scheduler: rescate/mantenimiento; no propietario primario de despacho.

## 6. Configuraciones que permiten propietarios duplicados

- `REALTIME_EMBEDDED_RELAY_ENABLED=true` con relay dedicado activo (duplica escaneo realtime: ~600 SQL/min).
- API con `INBOX_POLLING_ENABLED=true` y `REALTIME_DURABLE_ENABLED=false` (puente legacy mudo).
- Modo autónomo + relay dedicado simultáneos.

## 7. Configuraciones que pueden dejar responsabilidades sin propietario

- Worker GCP con `DISABLE_INTERNAL_POLLING=true` sin Scheduler activo.
- Relay dedicado con `min-instances=0` + CPU throttling en GCP.
- `REALTIME_EMBEDDED_RELAY_ENABLED=false` sin relay dedicado.
- Desactivar `INBOX_POLLING_ENABLED`/`OUTBOX_POLLING_ENABLED` sin alternativa request-driven.

## 8. Dependencias compartidas vs construidas innecesariamente

- Compartidas: Prisma, dispatcher, rate limiter, quota WhatsApp, realtime notifier/transport.
- Construidas siempre en worker aunque no haya timers: procesadores de dominio (necesarios para HTTP por ID).
- Transporte Pub/Sub solo si durable habilitado.
- WebSocket gateway solo en API si WS habilitado.

## 9. Comportamiento con flags ausentes o combinaciones incompatibles

- Defaults seguros: workers/polling/realtime durable/embedded relay activos.
- `realtime-relay.ts` sale con código 1 si `WORKERS_ENABLED=false` o `REALTIME_DURABLE_ENABLED=false`.
- `realtimeStartupHazards` advierte puente legacy mudo en API.
- Cloud Tasks mode requiere variables adicionales validadas en `env.config.ts`.

## 10. Matriz de ejecución verificable (resumen)

| Topología | API pollers | Worker timers | Relay embebido | Relay dedicado | Scheduler |
|---|---|---|---|---|---|
| Docker dev | No | Sí | No | Sí (único) | No |
| Docker QA | No | Sí | No | Sí | No |
| Docker prod | No | Sí | No | Sí | No |
| Worker autónomo | No | Sí | Sí (default) | Opcional | No |
| Worker GCP request-driven | No | No | No | Separado | Sí |
| Realtime relay dedicado | No | No | No | Sí (fail-fast) | No |
| API | No (reconcile al arrancar) | N/A | No | No | No |

## 11. Riesgos históricos de W2 contrastados

| Riesgo | Clasificación |
|---|---|
| Escrituras tardías sin fencing suficiente | Riesgo histórico (B2/B3; fuera de scope W3) |
| `noop`/`processed` ocultando trabajo pendiente | Riesgo histórico (B4 abierto) |
| Ownership ambiguo | Defecto vigente parcialmente mitigado por B1; W3.1 centraliza decisión |
| Escaneos duplicados | Resuelto en Docker; residual en GCP (min 0) |
| Relay GCP min 0 + throttling | Limitación aceptada |
| Dispatch deadline Cloud Tasks no fijado | No verificable |
| Límites oficiales Meta no enforceados | Limitación aceptada |

## 12. Confirmado vs no verificado

- Confirmado por código/config: flags, defaults, fail-fast relay, Compose `config -q`, tests unitarios.
- No verificado en infraestructura real: GCP IAM/Scheduler/Cloud Run gracia, relay min-instances, percentiles reales, imagen Docker completa en runtime.
