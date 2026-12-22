# W2-B5 · Validación de graceful shutdown, admission control y drenado de ejecución

**Estado:** IMPLEMENTADO Y VALIDADO EN LABORATORIO. Clasificación: **COMPLETADO** (pendiente autorización B6).

**Base:** develop @ 1b3ebda + cambios locales W2-B5 (sin commit, sin push, sin deploy).

## 1. Gate inicial B4

1. Pruebas de reinicio B4-R6 utilizaron procesos independientes reales (worker PID 293859, relay PID 293998) contra PostgreSQL 16 + emulador Pub/Sub, con pérdida efectiva de estado en memoria (nueva instancia de `ToolRunner` re-adquiere advisory lock y observa fila persistida). No fue solo reinicialización de servicios.
2. Trazabilidad F1–F15: no existe nomenclatura F1–F15 en el repositorio. Los escenarios documentados son los 20 de fault injection (B4), S1–S20 (artefactos) y AI1–AI22 (IA). Se considera cubierta la intentención de los escenarios críticos por esas suites; se registra como brecha de nomenclatura, no de cobertura.
3. Deuda de identidad lógica de `AiToolCall` clasificada no bloqueante por evidencia R6-AI-1…R6-AI-5: fila persistente + advisory lock + fail-closed, sin duplicidad tras reinicio ni concurrencia.
4. Cleanup de artefactos: `export-processor.service.ts` borra el objeto GCS solo si `uploaded` y `markReady` falló; `campaign-media.service.ts` borra `fileId` solo si la creación del registro falló. El path incluye `tenantId` + id de trabajo, por lo que no cruza tenant ni intento por construcción. **Hallazgo:** no existe verificación de fencing (claimToken/generación) antes del `delete`; si `markReady`/`create` fallara por pérdida de conexión tras commit, el objeto ya referenciado oficialmente podría borrarse. No se corrigió (restricción: no nuevas eliminaciones destructivas). Se solicita autorización específica si se desea endurecer el cleanup (verificación de DB previa al delete + condición por generación).

## 2. Inventario del ciclo de vida (B5.1)

Componentes inspeccionados: worker, API, realtime relay, pollers (inbox/outbox/media/delivery/campaigns/export/bulk), handlers HTTP de tareas, reconciliadores (export/atención/background), procesamiento inbox/outbox, bulk, media, campañas, exportaciones, IA, Pub/Sub, conexiones PostgreSQL. Todos los pollers exponen `stop()`/`start()`; los handlers HTTP son Express; Prisma se desconecta al final.

## 3. Máquina de estados del proceso (B5.2)

Estados: `starting` → `ready` → `draining` → `stopped`. Implementado en `backend/src/utils/process-lifecycle.ts` (`ProcessLifecycle`). No se añadieron estados a Prisma.

- Handlers SIGTERM/SIGINT registrados al inicio de `startWorker`/`start` (relay), antes de `prisma.connect()`.
- `markReady()` al final del arranque.
- `draining` idempotente: `shutdown()` reutiliza `drainingPromise`.
- Durante draining: admisión cerrada, pollers detenidos, timers limpiados, operaciones activas conservadas, `/ready` = 503, `/healthz` = 200 (liveness).
- `/ready` refleja draining; `/healthz` refleja proceso vivo.

## 4. Admission control (B5.2/B5.6)

- `isAdmissionOpen()` = `state === 'ready'`.
- Middleware en `worker-app` sobre `/tasks` devuelve 503 + `Retry-After: 5` si admisión cerrada.
- `assertAdmissionOpen()` en `processEventById`/`processJobById`/`processAttachment`/`processBatch` cierra la carrera entre comprobación y claim (JS single-thread).
- Cloud Tasks recibe 503 recuperable; no se confirma trabajo no ejecutado.

## 5. Registro y drenado de operaciones activas (B5.3)

- `ProcessLifecycle.track(name, promise)` con limpieza en `finally` (sin memoria no acotada).
- `drainActiveOperations(deadline)` con `Promise.race` contra presupuesto restante.
- Pollers existentes (`bulkWorker.stop`, etc.) se await en shutdown.

## 6. Presupuesto temporal global (B5.4)

- `SHUTDOWN_TIMEOUT_MS` (default 15000, rango 1000–60000).
- Deadline = `startedAt + SHUTDOWN_TIMEOUT_MS`; tiempo restante vía `Date.now()` (reloj adecuado para duraciones).
- Una sola instancia de timer forzado; no se asigna el timeout completo a cada componente.
- Docker: gracia 20s > timeout 15s (margen). Cloud Run: gracia no declarada; no se asume equivalencia.

## 7. Orden de cierre (B5.7)

1. Cerrar admisión (lifecycle draining).
2. Detener timers/pollers.
3. Cerrar servidor HTTP (`healthServer.close`).
4. Drenar operaciones activas (`bulkWorker.stop`).
5. Disponer transporte Pub/Sub.
6. Desconectar Prisma/PostgreSQL (al final).
7. `process.exit(0)`; timeout forzado → `process.exit(1)`.

Segunda señal: no inicia shutdown concurrente; si el presupuesto se agota, `process.exit(1)`.

## 8. Resultados de laboratorio

- Smoke real: worker construido (`dist/worker.js`) arrancado en host contra PostgreSQL dev, SIGTERM real enviado → `worker.stopping` + `worker.stopped` (activeRemaining 0), exit limpio.
- `/healthz` 200, `/ready` 200 en reposo.
- Unit: 200 suites / 1956 tests (0 fallos, 2 omitidos por emulador Pub/Sub), +12 tests de lifecycle.
- Typecheck, lint (solo warning preexistente en prisma.ts:13), build OK.
- Compose config -q dev/QA/prod OK.

## 9. Seguridad multi-tenant

Sin cambios de schema ni migraciones. Aislamiento por `tenantId` y ALS conservado. No se introdujo cleanup destructivo.

## 10. Riesgos residuales

- Gracia efectiva de Cloud Run no verificada (sin campo en YAML).
- Cleanup de artefactos (export/campaign-media) sin fencing previo (ver §1.4).
- p50/p95/p99 de apagado no medidos con N operaciones activas (solo 0 activas en smoke).

## 11. Estado de Git

Cambios locales sin commit ni push. No se realizaron despliegues.
