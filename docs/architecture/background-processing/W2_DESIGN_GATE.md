# W2-A · Execution Safety & Reliability Design Gate

**Estado:** gate de diseño completado. **W2-B0 y W2-B1 ejecutados en laboratorio local; W2-B2–B8 no autorizados.** Base: `develop` en `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`; cambios locales W0/W1/W1.1/W2-A se conservan y B0/B1 añadieron evidencia, configuración y tests sin esquema, migraciones, dependencias ni infraestructura real. Evidencia consolidada: [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md).

## 1. Decisión de salida

W1/W1.1 se aceptan **condicionalmente** como base de diseño, pero **no como cierre de seguridad de ejecución**. W2-B debe empezar corrigiendo los defectos verificados de configuración y semántica que siguen abiertos, y debe implementar fencing, política de efectos inciertos, presupuesto de apagado y límites WhatsApp sobre PostgreSQL. Ninguno de esos cambios se ejecutó en W2-A.

### 1.1 Estado tras W2-B0/B1

| Hallazgo | Estado tras B0/B1 | Evidencia |
|---|---|---|
| Prod Docker no desactiva relay embebido | **Corregido en dev/QA/prod** y medido en laboratorio | `REALTIME_EMBEDDED_RELAY_ENABLED=false` en worker; B0 600→481 SQL/min realtime; [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |
| Relay dedicado ignora flags de negocio | **Corregido** en `realtime-relay.ts`: valida `WORKERS_ENABLED` y `REALTIME_DURABLE_ENABLED`, sale 1 si incompatibles; loguea `realtime_relay.started` | Laboratorio B1: salida 1 con cada flag falso; `/ready` 200 con ambos verdaderos. GCP `min-instances=0` sigue sin cambiar. |
| Worker no espera trabajo activo en apagado | **Abierto (B5)** | Sin cambios de drenado; solo se alineó gracia Docker. |
| `SHUTDOWN_TIMEOUT_MS` (15 s) supera la gracia Docker por defecto (10 s) | **Mitigado en Docker Compose** con `stop_grace_period: 20s`; Cloud Run sigue desconocido y B5 pendiente | Compose dev/QA/prod y tests de configuración. |
| Health port del worker incoherente con healthchecks | **Corregido en Compose**: `PORT=8000` en API/worker/relay; laboratorio confirmó `/healthz` en 8000 y no en 8010 | `worker.started.workerHealthPort=8000`; [EXECUTION_BUDGET.md](EXECUTION_BUDGET.md). |
| Envío outbox evita límite por destinatario | **Abierto (B6)** | Sin cambios. |
| `noop`/`processed` en 200 suprimen reintento | **Abierto (B4)** | Sin cambios. |
| Escrituras tardías sin token | **Abierto (B2/B3)** | Sin cambios. |
| Cron sin jobs versionados GCP | **Abierto (B7)** | Sin cambios. |
| Totales de pruebas y cifra 602 sin reconciliar | **Resuelto en B0/B1** | B0: 211 suites / 1.983 tests; final post-B1: 212 suites / 2.018 tests; 3 escenarios benchmark; [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |

| Hallazgo verificado | Evidencia | Consecuencia para W2-B |
|---|---|---|
| El worker de producción Docker no desactiva el relay embebido | `docker-compose.prod.yml:86-116` no define `REALTIME_EMBEDDED_RELAY_ENABLED`; la bandera aparece en `realtime-relay`, línea 161 | Dos escáneres realtime en prod Docker (`worker` + relay dedicado). Contradice el cierre W1.1. |
| El relay dedicado ignora flags de negocio | `realtime-relay.ts:9-53` no lee `WORKERS_ENABLED` ni `REALTIME_DURABLE_ENABLED`; arranca siempre | Bajar un flag no retira el proceso; revisar mínimo de instancias GCP (`minScale 0`). |
| El worker no espera trabajo activo en apagado | `worker.ts:263-312` detiene pollers/timers, cierra health y llama `bulkWorker.stop()`; no drena promesas de inbox/outbox/campaña/export/media/relay | SIGTERM con I/O activo puede cortar entre efecto y persistencia. Diseño en [EXECUTION_BUDGET.md](EXECUTION_BUDGET.md). |
| `SHUTDOWN_TIMEOUT_MS` (15 s) supera la gracia Docker por defecto (10 s) | `env.config.ts:37`; Compose no define `stop_grace_period` ni `stop_signal` | El contenedor puede recibir SIGKILL antes del timeout interno. |
| El envío del outbox evita el límite por destinatario | `whatsapp.provider.ts:76-80` llama `post()` directo; métodos tipados llaman `checkRateLimit`; `outbox-processor.service.ts:381` usa `send()` | El límite actual no es una frontera común. Diseño en [WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md). |
| `noop`/`processed` en 200 suprimen reintento de Cloud Tasks | `worker-app.ts:131-145,151-187,209-240`; `message-media.service.ts:200-211`; `inbox-processor.service.ts:99-160` | Un fallo manejado puede quedar sin reintento hasta reconciliación; la semántica debe separar resultado de transporte. |
| Escrituras tardías sin token en varias colas | outbox por `id+status`; inbox individual por `id+status`; bulk por `id`; campaña por `id+dispatchState`; export por `id` | Un worker con lease vencido puede sobrescribir el resultado del nuevo dueño. Diseño en [FENCING_DESIGN.md](FENCING_DESIGN.md). |
| Cron sin jobs versionados en GCP | Rutas `/tasks/cron/*` existen; solo `/tasks/reconcile` tiene job versionado en `deploy-infrastructure.sh` | Medios, recibos, bulk, limpieza export y care-mode dependen de invocación no declarada. Propuesta en §4. |

## 2. Reconciliación W1 con evidencia

### 2.1 Pruebas omitidas y totales

Pruebas condicionadas a emulador Pub/Sub, verificadas en código:

| Prueba | Condición | Efecto sin variable | Archivo |
|---|---|---|---|
| Suite `websocket-gateway.adapter.fanout` | `describeIfEmulator = process.env.PUBSUB_EMULATOR_HOST ? describe : describe.skip` | Suite omitida | `backend/src/__tests__/unit/realtime/websocket-gateway.adapter.fanout.test.ts:42,97` |
| Caso de `realtime-ingress.postgres` | `(process.env.PUBSUB_EMULATOR_HOST ? it : it.skip)` | Caso omitido | `backend/src/__tests__/postgres/realtime-ingress.postgres.test.ts:482` |

Comandos reproducibles (desde la raíz):

- `pnpm --dir backend test`
- `PUBSUB_EMULATOR_HOST=<host>:<port> pnpm --dir backend test`
- `pnpm --dir backend test:postgres`
- `PUBSUB_EMULATOR_HOST=<host>:<port> pnpm --dir backend test:postgres`

**Resultado W2-B0/B1 (resuelto):** ejecutado en laboratorio aislado con PostgreSQL 16 + emulador Pub/Sub; reportes JSON guardados. B0 midió **197 suites / 1.896 tests unit** y **14 suites / 87 tests PostgreSQL** = **211 suites / 1.983 tests**; la validación final post-B1 sumó 35 tests unitarios y quedó en **198 suites / 1.931 unit + 14 suites / 87 PostgreSQL = 212 suites / 2.018 tests**, 0 fallos, 0 omitidas en ambas corridas. Ambos bloques condicionados a `PUBSUB_EMULATOR_HOST` se ejecutaron. Las cifras previas (1.968/208 suites, 1.881/194, 1.882+86, 1.892) quedan como históricas no consolidadas. Detalle en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md#2-b0--evidencia-de-laboratorio) y [TESTING.md](TESTING.md).

### 2.2 Explicación de las 602 sentencias SQL de realtime

Evidencia W0 en [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md): solo worker midió 122 sentencias realtime en ~60 s; worker + relay dedicado midió 601. En W1.1 se reportaron 602 sentencias realtime.

Cálculo esperado por diseño de los ciclos:

- Relay dedicado a `REALTIME_RELAY_INTERVAL_MS=250` (`env.config.ts:147`): ~4 ciclos/s × 2 consultas (claim + agregado de backlog) ≈ 8 SQL/s ≈ **480/min**.
- Relay embebido del worker a `OUTBOX_POLL_INTERVAL_MS=1000` (`worker.ts:94-102,120-122`): 1 ciclo/s × 2 consultas ≈ 2 SQL/s ≈ **120/min**.
- Ambos activos ≈ **600/min**, compatible con las 601 de W0 y las 602 de W1.1; solo el dedicado debería quedar cerca de 480/min.

**Conclusión W2-A:** la cifra 602 era consistente con dos escáneres realtime activos, no con un propietario único declarado en W1.1.

**Confirmación W2-B0/B1:** medición en laboratorio con 3 repeticiones × 60 s y etiquetas explícitas: worker autónomo (relay embebido activo) 120 SQL/min realtime; worker con `REALTIME_EMBEDDED_RELAY_ENABLED=false` + relay dedicado 481 SQL/min realtime (total 1.243/min); worker + relay con doble escáner 600 SQL/min realtime (total 1.360/min); solo worker con embebido desactivado: 0 SQL realtime en 5,5 s. La hipótesis deja de ser inferencia y queda cerrada en configuraciones Docker. Detalle y comparación W0/W1.1/B0/B1 en [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md).

Responsabilidades y comparabilidad:

- Dedicated relay y embedded relay ejecutan el mismo `RealtimeOutboxRelay.runCycle()`: claim de lote y, si no hay filas, actualización de gauges. Los claims condicionales y `FOR UPDATE SKIP LOCKED` evitan la mayoría de publicaciones duplicadas, pero duplican presión SQL y contención.
- `background-task-reconciler` también puede despachar tareas realtime por ID; no sustituye al scanner continuo.
- La medición worker-only debe declarar explícitamente si el relay embebido está activo. Sin esa etiqueta, "solo worker" no es comparable con "worker + relay".
- Para reconciliar en W2-B: repetir 60 s con `REALTIME_EMBEDDED_RELAY_ENABLED=false` explícito y verificar que no exista segundo proceso; documentar versión, flags, pools y comando. Si el resultado ronda 480, la explicación queda confirmada.

### 2.3 Inventario de cron no versionado y propuesta

Rutas existentes en `worker-app.ts:121-126`: `/tasks/cron/sync-media`, `/tasks/cron/sync-delivery-status`, `/tasks/cron/process-bulk-actions`, `/tasks/cron/cleanup-exports`, `/tasks/cron/reconcile-care-mode`. `/tasks/reconcile` sí figura en `deploy-infrastructure.sh:335-349` (cada 5 min).

Propuesta de jobs de Cloud Scheduler **sin desplegar** (identidad OIDC de invocación, POST al worker, autenticación de perímetro; no se fija aquí el mínimo real de instancias ni la frecuencia definitiva sin aprobación operativa):

| Job propuesto | Ruta | Frecuencia propuesta | Payload/efecto |
|---|---|---|---|
| `background-media-sync` | `/tasks/cron/sync-media` | 1 min | Reconciliación de adjuntos pendientes/reintentos (lote cron 30). |
| `background-delivery-status-sync` | `/tasks/cron/sync-delivery-status` | 5 min | Recibos pendientes (lote cron 200). |
| `background-bulk-actions` | `/tasks/cron/process-bulk-actions` | 1 min | Reclamo de ítems bulk (lote cron 100) si el disparo por alta se pierde. |
| `background-export-cleanup` | `/tasks/cron/cleanup-exports` | 15 min | Watchdog/limpieza de exports; `EXPORT_WATCHDOG_TIMEOUT_MS` es 900 s. |
| `background-care-mode` | `/tasks/cron/reconcile-care-mode` | 15 min (decisión operativa) | Reconciliación de atención por tenant; umbral de handoff 5 min. |

No se propone job para purgar `rate_limit_counters` hasta definir retención y alcance (W4). Toda propuesta queda condicionada a que `/tasks/reconcile` exista y funcione en el proyecto real; crearlo o modificarlo requiere autorización de infraestructura fuera de W2-A.

### 2.4 Semántica `processed`/`noop` y reintentos

`worker-app.ts:93-94` documenta que Cloud Tasks reintenta todo no-2xx. Las rutas de tarea devuelven 200 para `not_found`, `noop` y `processed`; también para error permanente (`invalid_payload`) y duplicado (`duplicate` en batch). Solo errores transitorios no clasificados responden 500.

| Caso | Retorno actual | ¿Cloud Tasks reintenta? | Evaluación W2-A |
|---|---|---|---|
| Inbox payload inválido → dead-letter | `processed` | No | Correcto: no reintentar dato inválido; debe quedar observable. |
| Inbox redirigido a batch | `processed` | No | Correcto solo si el despacho batch ocurrió; si falla, la excepción debe propagar. |
| Inbox claim perdido | `noop` | No | Correcto: otro dueño reclamó. |
| Inbox error transitorio con propagación | lanza → 500 | Sí | Correcto; acotado por dead-letter. |
| Batch claim perdido o vacío | `noop`/`processed` | No | Correcto; el dueño de la ventana o reconciliación reanuda. |
| Batch error transitorio | relanza → 500; lease reseteado | Sí | Correcto; el siguiente intento usa claim nuevo. |
| Media claim no adquirido | `noop` | No | Correcto si otro worker lo tiene; ambiguo si el dueño murió, porque el lease debe expirar. |
| Media error manejado | persiste `pending`/`failed` y devuelve `noop` | No | **Riesgo:** el fallo manejado no pide reintento; depende de `/tasks/cron/sync-media` o reconciliación. Debe separarse `deferred` de `noop`. |
| Bulk job sin ítems reclamados | `noop` | No | Correcto para duplicado/ocupado; el ítem incierto queda para revisión. |
| Bulk error de ítem | `processed` tras marcar `failed`/`uncertain` | No | Correcto para no repetir efectos inciertos; `failed` transitorio de dominio necesita política explícita. |
| Outbox/realtime/export por ID | resultados de procesador | No si 200 | La recuperación debe venir de reconciler/lease; no confundir "no reintentar" con "resuelto". |

## 3. Correcciones obligatorias para W2-B

1. **[Hecho en B1]** Corregir la bandera de relay embebido en prod Docker y revisar el contrato del entrypoint dedicado (no aceptar flags que ignora).
2. **[Parcial en B1; B5 pendiente]** Implementar drenado temprano con presupuesto efectivo y compatibilizar `SHUTDOWN_TIMEOUT_MS` con la gracia real del entorno. Hecho: Docker `stop_grace_period: 20s`. Pendiente: drenado real, `/ready` draining y gracia Cloud Run.
3. Añadir fencing por token/versión a outbox, inbox individual, campaign recipient, bulk item, export y media donde corresponda; evaluar reutilización de columnas existentes antes de migrar ([FENCING_DESIGN.md](FENCING_DESIGN.md)).
4. Aprobar y aplicar la política de efectos inciertos ([IDEMPOTENCY_AND_RECOVERY.md](IDEMPOTENCY_AND_RECOVERY.md)); no reintentar a ciegas efectos no idempotentes.
5. Centralizar el límite WhatsApp en la frontera común de envío y persistir cuota/reservas en PostgreSQL ([WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md)).
6. Versionar los jobs cron propuestos con identidad, deadline y reintentos; validar el mínimo de instancias del relay y el puerto health efectivo del worker.
7. **[Hecho en B0]** Repetir suites y benchmark con etiquetas de flags para cerrar §2.1 y §2.2.

## 4. Evidencia y límites de W2-A

Hechos verificados en código/configuración local: tablas y líneas citadas en este documento y en [EXTERNAL_EFFECTS_MATRIX.md](EXTERNAL_EFFECTS_MATRIX.md). Propuestas: políticas y diseños de los documentos enlazados. Desconocidos: estado real de GCP/IAM/Scheduler/Cloud Tasks, gracia efectiva Cloud Run, latencias p50/p95/p99 de proveedores, límites oficiales de Meta y ejecución de la imagen Docker completa/Compose en runtime. B0/B1 ejecutaron pruebas y laboratorio con Node en host contra PostgreSQL 16 + emulador en contenedores aislados; GCP y los bloques B2–B8 no se ejecutaron.

Documentos relacionados: [EXTERNAL_EFFECTS_MATRIX.md](EXTERNAL_EFFECTS_MATRIX.md) · [FENCING_DESIGN.md](FENCING_DESIGN.md) · [EXECUTION_BUDGET.md](EXECUTION_BUDGET.md) · [WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md) · [IDEMPOTENCY_AND_RECOVERY.md](IDEMPOTENCY_AND_RECOVERY.md) · [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) · [TESTING.md](TESTING.md) · [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md) · [PROGRESS.md](PROGRESS.md).
