# W1.1 — Hardening & Validation Gate

**Estado:** W1.1 completado. **W2-B0 y W2-B1 completados en laboratorio; W2-B2–B8 no autorizados.** Base: `develop@1b3ebda` con cambios locales sin commit. Evidencia consolidada y cifras autoritativas en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md); las cifras históricas de este documento quedan reemplazadas por B0.

## 1. Matriz de criterios de aceptación W1

| Criterio | Estado | Evidencia |
|---|---|---|
| Cada trabajo tiene mecanismo principal y recuperación | Cumplido para los cubiertos | [RESPONSIBILITY_MATRIX.md](RESPONSIBILITY_MATRIX.md), `worker.ts`, `worker-app.ts`, `reconcilePendingBackgroundTasks` |
| Exports queued redescubribles | Cumplido | `background-task-reconciler.service.ts` enumera `exportJob` con `status='queued'`; prueba nueva del reconciliador |
| Bulk/media por ID | Cumplido | `BulkActionWorker.processJobById`, `MessageMediaService.processAttachment`, rutas y pruebas nuevas |
| Atención con contexto válido | Cumplido | `worker.ts:160-189` ejecuta cada tenant en ALS |
| Batch sin ambigüedad de tenant | Cumplido en consulta | `background-task-reconciler.service.ts` correlaciona `tenant_id` en `NOT EXISTS` |
| Endpoints internos rechazan identidades no autorizadas | Parcialmente cumplido / configuración verificable | Perímetro IAM/OIDC en GCP, red privada en Docker/Caddy; la app no añade segunda frontera |
| Sin propietarios realtime duplicados en configs verificadas | Cumplido y medido en Docker | `REALTIME_EMBEDDED_RELAY_ENABLED=false` en workers dev/QA/prod y relay dedicado único; B0 midió ≈600 SQL/min realtime antes de la corrección y ≈481/min después con un solo escáner. Evidencia en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |
| Fallo transitorio de IA no inutiliza indefinidamente | Cumplido | `ai-runtime.factory.ts`, prueba `ai-runtime.factory.test.ts` |
| Sin regresiones críticas | Cumplido con evidencia B0/B1 | B0: 197 suites / 1.896 unit + 14 suites / 87 PostgreSQL = 211 suites / 1.983 tests, 0 fallos/omitidas con emulador; typecheck, typecheck:test, lint, build y Compose OK. Total final post-B1: 198 suites / 1.931 unit + 14 suites / 87 PostgreSQL = 212 suites / 2.018 tests, todos aprobados; ver [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |
| Validaciones y limitaciones documentadas | Cumplido | Este documento, `PROGRESS.md`, `TESTING.md` |

## 2. Autenticación y cron

Inventario efectivo de rutas:

- `/tasks/process-inbox`
- `/tasks/process-outbox`
- `/tasks/process-batch`
- `/tasks/notifications`
- `/tasks/export`
- `/tasks/process-campaign`
- `/tasks/process-bulk-job`
- `/tasks/process-media`
- `/tasks/cron/sync-media`
- `/tasks/cron/sync-delivery-status`
- `/tasks/cron/process-bulk-actions`
- `/tasks/cron/cleanup-exports`
- `/tasks/cron/reconcile-care-mode`
- `/tasks/reconcile`

| Entorno | Frontera | Mecanismo | Garantía demostrada |
|---|---|---|---|
| Docker dev/QA/prod | Red privada Compose + Caddy sin ruta al worker | Aislamiento de red | El worker no publica puerto; Caddy no lo enruta. No equivale a autenticación de aplicación. |
| GCP | Cloud Run privado + IAM | OIDC de Cloud Tasks/Scheduler | `--no-allow-unauthenticated`, invoker con `roles/run.invoker`; audience URL base. Estado real no verificado. |

No se modificó IAM ni infraestructura. Las solicitudes no autorizadas son rechazadas por el perímetro antes de llegar a la app. Las pruebas de app solo verifican liveness y contratos HTTP.

Las rutas cron siguen sin jobs versionados en GCP; el inventario no constituye corrección de despacho.

## 3. Bulk por ID

- `processJobById` carga el job persistido y ejecuta en `runWithTenant(job.tenantId)`.
- `tick(chunkSize, jobId?)` filtra por `jobId` cuando se proporciona.
- El lock advisory global y el cooldown se conservan por diseño.
- Un claim ocupado o sin pendientes devuelve `noop`.
- Un despacho duplicado no produce efectos porque `tick` solo reclama filas `pending`.
- Pruebas: `bulk-action-worker-id.test.ts` (5 escenarios).

Limitación: el lock global serializa todos los trabajos bulk; no se midió equidad entre tenants.

## 4. Media por ID

- `processAttachment` carga el adjunto persistido y ejecuta en su tenant.
- Devuelve `not_found`, `noop` o `processed`.
- `processRow` devuelve `noop` si no adquiere el claim.
- El catch actualiza estado y devuelve `noop`, evitando afirmar éxito.
- Errores recuperables/permanentes siguen resolviéndose dentro de `processRow`.
- Pruebas: `message-media-id.test.ts` (5 escenarios).

## 5. Propiedad única de realtime

En las configuraciones verificadas tras W2-B1:

- API no escanea ni reclama realtime.
- Worker tiene `REALTIME_EMBEDDED_RELAY_ENABLED=false` en dev/QA/prod; el escáner embebido no arranca y lo registra en `worker.started` (`realtimeEmbeddedRelayActive=false`).
- Relay dedicado queda como único escaneador en Docker y en laboratorio a nivel SQL; `realtime-relay.ts` valida `WORKERS_ENABLED=true` y `REALTIME_DURABLE_ENABLED=true` (si no, sale con código 1).
- El modo autónomo conserva el relay embebido por compatibilidad (`default true` en `env.config.ts`).
- B0 midió realtime: 120 SQL/min con solo worker embebido, ≈480/min con solo relay dedicado y ≈600/min con ambos activos. B1 midió 0 SQL realtime con worker deshabilitado y ≈479/min con el relay dedicado como único dueño.

No se introdujo `PROCESS_ROLE`, servicio adicional ni reorganización general. GCP no se modificó ni se desplegó; su relay dedicado mantiene `min-instances=0` y `--cpu-throttling` como contradicción documentada.

## 6. Pruebas agregadas

- `ai-runtime.factory.test.ts`: 3 escenarios.
- `bulk-action-worker-id.test.ts`: 5 escenarios.
- `message-media-id.test.ts`: 5 escenarios.
- `background-task-reconciler.service.test.ts`: 2 escenarios de redescubrimiento.
- W2-B1: tests de decisión del relay embebido y hazards del relay dedicado (`realtime-runtime.factory.test.ts`), parsing de `REALTIME_EMBEDDED_RELAY_ENABLED` (`realtime-durable-config.test.ts`) y validación estática de Compose dev/QA/prod (`deployment-config.test.ts`). Total focalizado B1: 3 suites / 68 tests.

## 7. Pruebas omitidas y ejecutadas

Las cifras de W1.1 (1.882 unit + 86 PostgreSQL con 2+1 omitidas) fueron inconsistentes con otros documentos y quedan reemplazadas por la ejecución B0 en laboratorio aislado con PostgreSQL 16 y emulador Pub/Sub:

- Unit: **197 suites, 1.896 tests aprobadas, 0 fallos, 0 omitidas**.
- PostgreSQL: **14 suites, 87 tests aprobadas, 0 fallos, 0 omitidas**.
- Total consolidado B0: **211 suites / 1.983 tests**.
- Las pruebas condicionadas a `PUBSUB_EMULATOR_HOST` se ejecutaron con el emulador activo: los 2 casos de `websocket-gateway.adapter.fanout.test.ts` y el caso "delivers eager ingress through real Pub/Sub, the push handler and two Socket.IO replicas" de `realtime-ingress.postgres.test.ts`.
- Reportes JSON y comandos en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). La validación final post-B1 sumó 35 tests unitarios: **198 suites / 1.931 unit** + **14 suites / 87 PostgreSQL** = **212 suites / 2.018 tests**, todos aprobados, 0 omitidos.

## 8. Benchmark

Protocolo de W0, 60 s, worker + relay, tablas vacías:

| Métrica | W0 | W1.1 | Variación |
|---|---:|---:|---:|
| SQL total | 1368 | 1373 | +0,4 % |
| Tiempo SQL | 24,74 ms | 22,49 ms | -9,1 % |
| CPU worker | 1,25 s | 0,49 s* | No comparable por muestreo |
| CPU relay | 0,83 s | 0,40 s* | No comparable por muestreo |
| Conexiones | 5 | 5 | 0 % |

*Los ticks de CPU se tomaron al final de cada ventana y no son métricas de carga sostenida.

Fuentes principales: realtime backlog (602), bulk (300), outbox (61), campañas (60), exports (31), media (24), recibos (12), inbox (0 en esta muestra).

**W2-B0 confirmó la causa de las 602:** la cifra correspondía a dos escáneres realtime activos. Medición B0 (3 repeticiones × 60 s, tablas vacías): solo worker con relay embebido 120 SQL/min realtime (total 878/min); worker con embebido desactivado + relay dedicado 481 SQL/min realtime (total 1.243/min); worker + relay con ambos activos 600 SQL/min realtime (total 1.360/min). Detalle y comparación post-B1 en [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md) y [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md).

## 9. Evidencia no funcional para W2

Valores configurados:

- Meta HTTP: 10 s.
- Campaña Meta: 20 s.
- Media: 30 s.
- IA: 30 s.
- Export watchdog: 900 s.
- Leases inbox/outbox/ventana/media: 300 s.
- Lease realtime: 30 s.
- Campaign sending: 120 s.
- Worker HTTP Cloud Run: 300 s.
- Scheduler: 300 s.
- Docker shutdown interno (`SHUTDOWN_TIMEOUT_MS`): 15 s.
- Gracia Docker Compose configurada en W2-B1: 20 s en API/worker/relay.
- Puerto health worker efectivo: 8000 en Compose (medido en laboratorio), 8080 en Cloud Run por `PORT`.
- WhatsApp outbound: 10 mensajes/s por destinatario.
- Campaign rate: 5 mensajes/s por número por defecto.

Valores desconocidos:

- Duración p95/p99 real de proveedores.
- Gracia efectiva de terminación en Cloud Run (no declarada en la referencia).
- Dispatch deadline efectivo de Cloud Tasks.
- Latencia real de campañas/bulk/media con carga.
- Estado real de GCP/IAM/Scheduler/Cloud Run (no consultado).

Comportamiento actual ante efectos inciertos:

- Campañas: `sending` vencido pasa a `needs_review`.
- Bulk: claim vencido pasa a `uncertain`.
- Outbox: timeout de red puede terminar en `uncertain` o `dead_lettered`.
- Media: reintento con backoff hasta 5 intentos.
- Realtime: dedupe en memoria del consumidor, no durable tras reinicio.

## 10. Riesgos residuales

- GCP real no verificado; relay dedicado con `min-instances=0` y throttling no garantiza escaneo continuo.
- Jobs cron sin configuración versionada (B7).
- Bulk por ID sigue usando lock global.
- Media por ID usa `noop` para claim no adquirido y para errores manejados (B4).
- La duplicidad realtime queda resuelta en las configuraciones Docker verificadas y medida en laboratorio; no se cambió GCP.
- El worker no drena promesas activas ni marca `/ready` en draining; la gracia 20 s no sustituye B5.
- No se repitió benchmark con tráfico real ni se ejecutó la imagen Docker completa.