# Operación · localizar un trabajo pendiente

**Empezar por el ID durable y el entorno.** Que `/ready` devuelva 200 indica que el proceso responde; en `worker-app.ts` y `realtime-relay.ts` no es una prueba de IAM del productor, conectividad continua con PostgreSQL, disponibilidad de proveedores ni edad de la cola.

| Síntoma | Comprobación | Decisión operativa |
|---|---|---|
| Worker sano pero el ID no avanza | Determinar `polling` o `cloud_tasks`, flags internos, estado, retry y dueño del claim. En GCP, un operador autorizado comprueba queue activa, destino, audiencia, identidad y respuesta del worker. | Si no hubo despacho, recuperar el **mismo ID** por mecanismo soportado. Export/bulk/media tienen las brechas de la [matriz](RESPONSIBILITY_MATRIX.md); no crear otro job como sustituto. |
| Recibos, adjuntos, atención o exports vencidos acumulados | Comparar último tick/invocación con la ruta concreta, no solo con el último `/tasks/reconcile`. Distinguir 500 de scope faltante de un fallo de transporte. | Restaurar propietario antes de drenar backlog, con lotes acotados. No desactivar aislamiento para que corra el cron. |
| Mensaje o destinatario `sending`/incierto | Revisar estado durable, checkpoint del proveedor y callbacks legítimos dentro del tenant. Separar «aceptado» de «entregado». | Revisión sin reenvío automático si no hay evidencia de rechazo previo. No eliminar la fila ni desbloquear manualmente en masa. |
| Realtime atrasado o doble | Contrastar offset de post-commit, outbox pendiente/edad, claims del relay, entrega push y consumo. | Identificar un único propietario de recuperación. El envío efímero y una publicación durable repetida no tienen igual semántica. |
| Mucho SQL sin tráfico | Revisar número de procesos activos, intervalos y volumen por procesador según [línea base](PERFORMANCE_BENCHMARK.md). | Medir antes de cambiar intervalos; respetar latencia de atención y presupuesto PG. |

**Docker/Make existentes:** `make dev-up-first` construye y levanta; `make dev-db-seed` es una operación separada para datos de desarrollo. `make logs-worker` y `make logs SERVICE=realtime-relay` muestran los logs de cada proceso. `make dev-down` detiene y `make dev-up` reinicia el stack. No usar targets de reset para recuperar una cola. Consultar [infraestructura de contenedores](../../infrastructure-containers.md) y [Docker/VPS](../../docker-runtime-vps.md) para puertos/healthchecks. La plantilla raíz `.env.example` y las de los paquetes son la referencia; no crear otro perfil de secretos dev. W0 no genera cuentas de acceso.

**W1:** para bulk/media, recuperar el mismo ID mediante `/tasks/process-bulk-job` o `/tasks/process-media`; para exports, `/tasks/export` o `/tasks/reconcile`; para atención, verificar contexto tenant en los logs antes de drenar. No crear jobs sustitutos.

**GCP:** [procedimiento de despliegue existente](../../DEPLOYMENT_GCP.md) y [runbook Cloud Tasks](../../CLOUD_TASKS_WORKER.md); contrastar diferencias con [declaraciones vigentes](EXECUTION_MODES.md). Revisar estados con permisos autorizados y registrar solo identificadores técnicos, contadores y errores saneados. No copiar cuerpos, teléfonos, variables completas ni credenciales a reportes. En W0/W1 no se activó ningún recurso.


## W2-B7

Scheduled execution, autenticación de tareas internas y reconciliación durable documentados en `W2_B7_SCHEDULED_EXECUTION_VALIDATION.md`. Configuración versionada añadida en `deploy-infrastructure.sh` y `docs/deploy/deploy-gcp.yml`.

## W3.2

Coordinación de inicialización/ciclo de vida extraída a `backend/src/utils/early-signal-capture.ts` + uso temprano de `ProcessLifecycle` en entrypoints. Señales registradas antes de `prisma.connect()`; readiness solo tras `markReady()`; apagado reutiliza el presupuesto monotónico W2-B5. Validación: `W3_LIFECYCLE_VALIDATION.md`.

## W3.5

- Laboratorio aislado: `nexo-w35-9f3a-lab` (PostgreSQL 16 en `127.0.0.1:25432`, Pub/Sub en `127.0.0.1:28680`), bases y credenciales sintéticas. No reutilizar `localhost:5432` ni `localhost:8680`; verificar propiedad/aislamiento antes de usarlos.
- Retiro final: solo recursos `nexo-w35-9f3a-lab-*`; inventario en `/tmp/opencode/w35lab/inventory-final.txt`. El stack habitual `nexo-comercial-dev-*` y el contenedor preexistente `nexo-pg` quedaron intactos.
- Bootstrap Docker/Make: `make dev-up-first` construye y levanta, pero no ejecuta seeders. Seeders mediante `make dev-db-seed` / `make dev-db-reset-seed` (`prisma:seed:all`). `make smoke` valida Compose dev/QA/prod + Caddyfile.
- Readiness y draining: `/ready` 200 solo tras inicialización; durante draining sobre conexión existente responde 503/`Retry-After: 5`; una conexión nueva puede recibir `ECONNREFUSED` porque `healthServer.close()` deja de escuchar. `/tasks/*` no admite nuevas tareas en draining.
- SIGTERM: worker en reposo 29 ms, API 37 ms, relay 21 ms; worker con operación activa 4.414 ms y exit 0; timeout forzado sale 1. Señales repetidas registran `worker.shutdown_signal_ignored`.
- Anomalía documentada: relay dedicado con Pub/Sub caído no completó apagado limpio y salió por timeout (código 1, ~10 s); el trabajo durable se recuperó al volver el broker.
- Concurrencia/fault injection y benchmark: `W3_CONCURRENCY_VALIDATION.md` y `W3_RUNTIME_BENCHMARK.md`.
- W5.2: limpieza de rate_limit_counters disponible en `/tasks/cron/cleanup-rate-limits`. Cutoff 24 h, lotes 1000. Owner: worker. Ver `W5_RATE_LIMIT_MAINTENANCE.md`.

## W6.0
Laboratorio aislado retirado. Stack habitual intacto. Sin cambios operativos aplicados.

## W6.1 (reconvertido)

Despliegue GCP diferido por decisión del proyecto. No se consultaron recursos GCP reales. Guía de reanudación futura en `GCP_DEPLOYMENT_RESUME_GUIDE.md`. Checklist de pendientes en `GCP_DEPLOYMENT_READINESS.md`. Reporte final en `FINAL_PROJECT_REPORT.md`.
