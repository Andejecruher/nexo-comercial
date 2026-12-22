# W3.1 · Matriz de activación centralizada

**Estado:** W3.1 implementado en alcance local/versionado.
**Fuente única:** `backend/src/config/activation-policy.ts` (alias en `utils/`, `services/` y raíz `src/`).
**Función principal:** `resolveActivationPlan(entrypoint, flags)` (alias `getActivationPlan`, etc.).

## 1. Responsabilidades cubiertas

La política decide, por entrypoint y configuración efectiva, las siguientes responsabilidades:
- `internalPolling` / timers de dominio.
- `inboxPolling`, `outboxPolling`, `exportWorker`, `campaignWorker`, `bulkWorker`, `messageMediaPolling`, `deliveryStatusPolling`.
- `exportReconcile`, `attendanceReconcile`, `bulkActionsPolling`, `startupReconciliation`.
- `embeddedRealtimeRelay` (worker).
- `webSocketGateway`, `apiRealtimeSubscriber`, `pubSubPushRouter` (API).
- `dedicatedRelay` / `dedicatedRelayScanning` (relay dedicado).
- `workerTaskHandlers`, `workerHealthServer`.
- `schedulerRescue` (scheduler).

## 2. Invariantes garantizados por la política

- API nunca activa pollers de dominio ni relay embebido.
- Worker Docker con relay dedicado desactiva el relay embebido (`REALTIME_EMBEDDED_RELAY_ENABLED=false`).
- Worker autónomo conserva relay embebido por default.
- Worker GCP request-driven desactiva todos los timers internos.
- Relay dedicado falla rápido si flags incompatibles.
- Combinaciones ambiguas se exponen vía `hazards`, `duplicateOwners`, `unownedResponsibilities`.
- No se modifican contratos HTTP ni lógica de negocio.

## 3. Matriz antes / después

| Topología | Antes (disperso) | Después (policy central) |
|---|---|---|
| Docker dev worker | flags en compose + ramas en worker.ts | `resolveActivationPlan('worker', env)` decide todo |
| API | ramas condicionales en server.ts | `resolveActivationPlan('api', env)` |
| Relay dedicado | hazards en factory | `resolveActivationPlan('realtime-relay', env)` |
| GCP worker | flags + DISABLE_INTERNAL_POLLING | misma policy, sin timers |

## 4. Compatibilidad

- Sin `PROCESS_ROLE`, perfiles ni variables nuevas obligatorias.
- Sin cambios en comandos de arranque.
- Entrypoints siguen usando las mismas imágenes y puertos.
- Pruebas unitarias sin infraestructura externa.

## 5. Riesgos residuales

- La política no ejecuta procesadores ni modifica wiring en runtime más allá de usar sus decisiones.
- La coexistencia de relay dedicado y embebido sigue dependiendo de la configuración correcta (detectada por la policy).
- GCP real no verificado.

## W3.2 · Integración con ciclo de vida

La política de activación sigue siendo la fuente única. En W3.2, los entrypoints
consumen `resolveActivationPlan` antes de construir procesadores y combinan su
resultado con `ProcessLifecycle` y `createEarlySignalCapture` para garantizar
señales tempranas, readiness condicionada y apagado ordenado. No se modificaron
las decisiones de activación.

## W3.5 · Topología efectiva validada con procesos reales

Evidencia: `/tmp/opencode/w35lab/runtime-final3-stdout.json`, `/tmp/opencode/w35lab/runtime-final2/*`, `/tmp/opencode/w35lab/cloud-tasks-probe.sh`, `/tmp/opencode/w35lab/repeated-signal-probe.sh`.

| Topología | Flags efectivos | Resultado observado |
|---|---|---|
| Worker autónomo | Defaults (`DISABLE_INTERNAL_POLLING=false`, `REALTIME_EMBEDDED_RELAY_ENABLED` ausente) | `worker.started` con `workersEnabled:true`, `backgroundExecutionBackend:"polling"`, `realtimeEmbeddedRelayEnabled:true`, `realtimeEmbeddedRelayActive:true`; `/ready` 200; pollers y relay embebido activos |
| Worker + relay dedicado | `REALTIME_DURABLE_ENABLED=true`, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | `realtimeEmbeddedRelayEnabled:false`, `realtimeEmbeddedRelayActive:false`; relay dedicado `realtime_relay.started` en puerto 28101, intervalo 250 ms |
| API | Configuración local | `/ready` 200 con `checks.postgres=ok`; `resolveActivationPlan('api', env)` sin pollers de dominio ni relay embebido |
| Worker request-driven simulado | `BACKGROUND_EXECUTION_BACKEND=cloud_tasks`, `DISABLE_INTERNAL_POLLING=true`, `REALTIME_DURABLE_ENABLED=false`, `REALTIME_EMBEDDED_RELAY_ENABLED=false`, credenciales sintéticas | `worker.idle` con `reason:"internal_polling_disabled"`; `worker.started` con `backgroundExecutionBackend:"cloud_tasks"` y relay embebido inactivo; `/ready` 200; `POST /tasks/process-outbox` con ID inexistente 200 `not_found`; `POST /tasks/reconcile` 200 `reconciled`; SIGTERM exit 0 |
| Relay dedicado incompatible | `WORKERS_ENABLED=false` | Exit 1 en 737 ms, log `realtime_relay.incompatible_config`, sin `realtime_relay.started` |

- El worker Docker con relay dedicado conserva un único escáner realtime continuo; el modo autónomo conserva el relay embebido por default.
- La policy no ejecuta procesadores ni garantiza exclusión distribuida; detecta hazards/duplicate owners sin modificar contratos.
- La validación GCP real (IAM, Scheduler, Cloud Tasks, Cloud Run, gracia, Cloud SQL) no se ejecutó; solo se validó el modo request-driven localmente con flags y dispatcher construido en modo `cloud_tasks`.
