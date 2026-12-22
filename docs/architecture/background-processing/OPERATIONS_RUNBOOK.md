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
