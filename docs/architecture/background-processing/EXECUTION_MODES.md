# Modos de ejecución · contrato observado y configuración W2-B1

**El flag de backend elige el despacho, no todos los temporizadores.** En `src/worker.ts`, `interno = WORKERS_ENABLED && !DISABLE_INTERNAL_POLLING`. Con `interno` arrancan media, delivery, bulk, limpieza de exports, atención y un intento inicial de reconciliación. Solo con `interno && backend === 'polling'` arrancan además campañas, exports, inbox/outbox y el timer de relay embebido. Los handlers HTTP se registran también sin timers.

**Propiedad realtime (W2-B1):** el relay embebido del worker solo arranca si `REALTIME_EMBEDDED_RELAY_ENABLED=true` (default de código) además de cumplirse `interno && polling`. El proceso dedicado `dist/realtime-relay.js` valida `WORKERS_ENABLED=true` y `REALTIME_DURABLE_ENABLED=true`; si alguno es falso registra `realtime_relay.incompatible_config` y sale con código 1 sin conectar Prisma.

| Entorno | Propietarios y proceso de arranque | Límite de la evidencia |
|---|---|---|
| Desarrollo | `docker-compose.dev.yml`: API sin workers, worker con inbox/outbox activos y `REALTIME_EMBEDDED_RELAY_ENABLED=false`, relay dedicado como único escáner realtime y emulador con inicializador. Migrator one-shot tras PostgreSQL sano. `.env` raíz para interpolación, archivos `.env` por paquete según Compose y bind mounts. | `config -q` OK y arranque de procesos en laboratorio aislado; no se ejecutó el stack Compose completo. |
| QA | `docker-compose.qa.yml`: API, worker con relay embebido desactivado, relay dedicado único, Caddy y migrator de la versión; `*.env.qa`; pools API/worker/relay 5/2/2 por defecto. | `config -q` con valores ficticios; no se conectó a sus servicios. |
| Producción Docker | `docker-compose.prod.yml`: mismos propietarios que QA, worker con relay embebido desactivado; `.env` y archivos por paquete; sin puerto público de worker. `deploy/Caddyfile` enruta API/web, no worker. | Declaración y `config -q`; no inspección de red ni ejecución en VPS. |
| GCP | API produce y consume push; worker HTTP procesa por ID con `DISABLE_INTERNAL_POLLING=true` y backend `cloud_tasks`; relay dedicado separado (`min-instances=0`, `--cpu-throttling`); un job programado recupera cuatro familias de eventos y ventanas. `docs/deploy/deploy-gcp.yml` es referencia almacenada en `docs/`, no workflow activo en `.github/workflows/`. | Sin cambios en B1; sin consultas a proyectos reales, logs de Cloud Run ni verificación de jobs externos a Git. |

## Configuración efectiva por entorno tras W2-B1

| Entorno | API: `PORT` / workers / WS | Worker: `PORT` efectivo / relay embebido | Relay dedicado: `PORT` / flags | Escáner realtime efectivo | Gracia Docker |
|---|---|---|---|---|---|
| Docker dev | `PORT=8000` fijado en Compose; `WORKERS_ENABLED=false`; `WS_ENABLED=true` | `PORT=8000` fijado; `REALTIME_EMBEDDED_RELAY_ENABLED=false`; workers+polling activos | `PORT=8000` fijado; `WORKERS_ENABLED=true` (Compose), `REALTIME_DURABLE_ENABLED=true` por defecto/interpolación | Relay dedicado (250 ms) | `stop_grace_period: 20s` en API/worker/relay |
| Docker QA | Igual que dev con `.env.qa` | Igual que dev; pools worker 2 | `PORT=8000` fijado; healthcheck `/ready` en 8000 | Relay dedicado (250 ms) | `stop_grace_period: 20s` en API/worker/relay |
| Docker prod | Igual que dev con `.env` | Igual que dev; pools worker 2 | `PORT=8000` fijado; healthcheck `/ready` en 8000 | Relay dedicado (250 ms) | `stop_grace_period: 20s` en API/worker/relay |
| GCP worker | Cloud Run `--port=8080`; `WORKERS_ENABLED=false`, `WS_ENABLED=true` | `PORT=8080` inyectado por Cloud Run; `WORKER_HEALTH_PORT=8080`; sin `REALTIME_EMBEDDED_RELAY_ENABLED` explícito (default true) pero `DISABLE_INTERNAL_POLLING=true` impide timers internos | No aplica al worker | Sin escáner continuo en worker; recuperación por `/tasks/reconcile` y `/tasks/notifications` | Sin campo declarado en YAML; gracia efectiva desconocida |
| GCP relay | No aplica | No aplica | Cloud Run `--port=8080`; `node dist/realtime-relay.js`; `WORKERS_ENABLED=true`, `REALTIME_DURABLE_ENABLED=true`; `min=0`, `max=2`, `concurrency=1`, `--timeout=300`, `--cpu-throttling` | Dedicado mientras exista instancia; `min=0` no garantiza escaneo continuo | Sin campo declarado en YAML; gracia efectiva desconocida |

Notas de configuración:

- Compose fija `PORT=8000` explícitamente en API/worker/relay para no depender del `.env` montado; los healthchecks de API y worker consultan 8000 y los de QA/prod relay consultan `127.0.0.1:8000/ready`. El worker registra `workerHealthPort`, `realtimeEmbeddedRelayEnabled` y `realtimeEmbeddedRelayActive` en `worker.started`.
- `backend/.env` local tiene `PORT=8000`, `WORKERS_ENABLED=true`, `REALTIME_DURABLE_ENABLED=true` y `BACKGROUND_EXECUTION_BACKEND=polling`; no se imprimieron ni modificaron secretos.
- El relay dedicado no lee `REALTIME_EMBEDDED_RELAY_ENABLED`; en dev/QA/prod se retiró/omitió esa bandera para no sugerir que controla al proceso dedicado.

## Infraestructura GCP versionada

| Recurso | Configuración hallada | Evidencia |
|---|---|---|
| Colas | Base `background-tasks` (notifications), sufijos `-ai` (inbox/batch), `-delivery` (outbox/campaña), `-documents` (export). Fallback a base si falta el nombre especializado. Por cola: 20/s, 10 simultáneas, 8 intentos, 10–600 s, 5 doblajes, 3.600 s de reintentos. | `deploy-infrastructure.sh:30–47,83–128`; `CloudTasksDispatcher.dispatch`. Timeout de **crear** tarea 1.000 ms, sin retry del SDK; no fija `dispatchDeadline` del handler. Valor efectivo no verificado. |
| Scheduler | `background-tasks-reconcile` (`/tasks/reconcile`, */5), `sync-media` (`/tasks/cron/sync-media`, */5), `sync-delivery-status` (`/tasks/cron/sync-delivery-status`, */5), `process-bulk-actions` (`/tasks/cron/process-bulk-actions`, */2), `cleanup-exports` (`/tasks/cron/cleanup-exports`, 0 * * * *), `reconcile-care-mode` (`/tasks/cron/reconcile-care-mode`, 0 * * * *), todos UTC, OIDC con invoker SA, deadline 300 s. | `deploy-infrastructure.sh` (W2-B7). La preparación puede dejar recursos pausados; declarar no implica activar. |
| Identidades | SA de invocación de Tasks/Scheduler con `roles/run.invoker` sobre worker; runtime con `roles/cloudtasks.enqueuer` y `iam.serviceAccountUser` sobre invoker; service agents de Tasks/Scheduler; identidad de push separada, token creator al agente Pub/Sub, publishers por topic. Audience del worker = URL base, no URL de la ruta. | `deploy-infrastructure.sh:130–195,219–311`; `CloudTasksDispatcher.dispatch`. Grupos/usuarios con permisos reales y tokens: no verificados. |
| Pub/Sub | Topics `realtime-events`, `ai-stream`, `socketio-adapter`; dos push hacia API, ack deadline por defecto 60 s. API monta `createPubSubPushAuthMiddleware` antes del router. | `deploy-infrastructure.sh`, `src/server.ts:205–216`, `src/routes/pubsub.routes.ts`. Esto es distinto del perímetro IAM del worker. |
| Cloud Run | Referencia YAML: API 0–5, 80 solicitudes/instancia, 3.600 s, pool 5; worker 0–5, 50, 300 s, pool 2; relay 0–2, 1, 300 s, pool 2. Los tres con 1 CPU, 1 GiB y throttling; puerto 8080 del servicio. Worker y relay sin acceso anónimo; ingress `all`. | `docs/deploy/deploy-gcp.yml:106–110,438–444,484–492,529–538`. Presupuesto nominal máximo de estos tres roles: 39 conexiones; no incluye migraciones, operadores ni otros clientes. |
| Flags | Worker YAML: `cloud_tasks`, workers sí, `DISABLE_INTERNAL_POLLING=true`, WS no. API: workers no, WS sí. Ambos con durable e inmediato. Validación de variables Cloud Tasks en `src/config/env.config.ts:433`. | `Makefile:235,391–403` también selecciona `cloud_tasks` pero no declara `DISABLE_INTERNAL_POLLING`; no es equivalente. Script local actualiza imágenes de servicios existentes y reanuda colas/job; hereda configuración. |

**W2-B5:** worker y relay registran SIGTERM/SIGINT al inicio; `/ready` refleja draining; admisión se cierra antes del drenado. Modo autónomo conserva relay embebido.

**W1:** el inventario efectivo de rutas internas incluye `/tasks/process-inbox`, `/tasks/process-outbox`, `/tasks/process-batch`, `/tasks/notifications`, `/tasks/export`, `/tasks/process-campaign`, `/tasks/process-bulk-job`, `/tasks/process-media` y cinco rutas `/tasks/cron/*`. La autenticación sigue delegada al perímetro (IAM/OIDC en GCP, red privada en Compose/Caddy); la app no añade una segunda frontera. No se modificó IAM ni se desplegó nada.

**Decisión pendiente:** para GCP preferir publicación post-commit/por evento y recuperación por solicitud. Mantener un relay continuo solo con presupuesto y configuración de CPU/mínimos aprobados y verificados. No solucionar el hueco de Scheduler activando polling en Cloud Run request-driven. Mantener el gate `GCP_DEPLOY_ENABLED` y los comandos Make existentes.

**Comprobaciones de arranque W1 resueltas en B1:** el worker ya no inicia el escáner embebido cuando `REALTIME_EMBEDDED_RELAY_ENABLED=false` (probado en runtime: 0 SQL realtime en 5 s y log `realtimeEmbeddedRelayActive=false`). El relay dedicado ya no ignora flags: sale con código 1 si `WORKERS_ENABLED=false` o `REALTIME_DURABLE_ENABLED=false`. El worker expone health en el puerto efectivo (Compose 8000, Cloud Run 8080), coherente con healthchecks. Sigue pendiente la contradicción operativa de GCP (`min-instances=0` + throttling del relay) y la gracia efectiva de Cloud Run.
