# Pruebas, evidencia y matriz W2 · `1b3ebda`

## 1. Estado de evidencia

**W2-B0 ejecutó pruebas y benchmark en laboratorio aislado; W2-B1 añadió tests focalizados y validación de runtime.** Evidencia consolidada, comandos y límites en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). Las cifras históricas de W1/W1.1 (1.968/208 suites, 1.881/194, 1.882 unit + 86 PostgreSQL, 1.892 unit) quedan **no consolidadas y reemplazadas** por los reportes JSON de B0.

### 1.1 Resultados B0 (línea base previa a los tests B1, con `PUBSUB_EMULATOR_HOST` activo)

| Suite | Suites | Tests | Aprobados | Fallidos | Omitidos/pending |
|---|---:|---:|---:|---:|---:|
| Unit (`pnpm --dir backend test`) | 197 | 1.896 | 1.896 | 0 | 0 |
| PostgreSQL (`pnpm --dir backend test:postgres`) | 14 | 87 | 87 | 0 | 0 |
| **Total B0** | **211** | **1.983** | **1.983** | **0** | **0** |

Pruebas condicionadas a Pub/Sub verificadas en código y **ejecutadas** en B0 y en la corrida final (sin omitir):

- `backend/src/__tests__/unit/realtime/websocket-gateway.adapter.fanout.test.ts:42,97` (`describeIfEmulator`, 2 casos): suite omitida sin `PUBSUB_EMULATOR_HOST`; en B0 corrió con emulador.
- `backend/src/__tests__/postgres/realtime-ingress.postgres.test.ts:482` (`PUBSUB_EMULATOR_HOST ? it : it.skip`, 1 caso): "delivers eager ingress through real Pub/Sub, the push handler and two Socket.IO replicas"; en B0 corrió con emulador.

Reportes JSON de B0: `/tmp/opencode/w2b0/reports/unit.json` y `/tmp/opencode/w2b0/reports/postgres.json` (artefactos de laboratorio desechable, no versionados). Totales únicos sin mezclar unit/PostgreSQL ni contar dos veces archivos omitidos.

### 1.2 Validaciones B0/B1

| Comando | Resultado | Etiqueta |
|---|---|---|
| `prisma validate` / `prisma generate` | OK con Prisma 5.22.0 | Ejecutado B0 |
| `prisma migrate deploy` | OK en BD vacía; 65 migraciones; `migrate status` actualizado | Ejecutado B0 |
| `typecheck`, `typecheck:test`, `lint`, `build` | OK; 1 warning preexistente en `prisma.ts:13` sin tipo de retorno | Ejecutado B0 y B1 |
| Jest unit | B0: 197 suites / 1.896 tests; B1 añade tests de ownership/config | Final post-B1: 198 suites / 1.931 tests; ver §1.3 |
| Jest PostgreSQL | B0: 14 suites / 87 tests; B1 sin cambios de DB/migraciones | Final post-B1: 14 suites / 87 tests; ver §1.3 |
| Compose `config -q` dev/QA/prod | OK con variables sintéticas | B0 y B1 |
| Tests focalizados B1 | 3 suites / 68 tests aprobados | `realtime-runtime.factory.test.ts`, `realtime-durable-config.test.ts`, `deployment-config.test.ts` |
| Benchmark 60 s | B0/B1 con 3 escenarios × 3 repeticiones; ver [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md) | B0 confirmó hipótesis; B1 midió configuración corregida |
| Runtime B1 en laboratorio | Health 8000, embedded off, dueño único, recuperación tras reinicio, flags incompatibles, modo autónomo | [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md) §3.3 |

### 1.3 Validación final post-B1 (autoritativa)

Ejecutada después del benchmark, con el árbol final, el emulador Pub/Sub activo y PostgreSQL 16 de laboratorio:

| Suite | Suites | Tests | Aprobados | Fallidos | Omitidos/pending |
|---|---:|---:|---:|---:|---:|
| Unit (`jest --runInBand`, JSON) | 198 | 1.931 | 1.931 | 0 | 0 |
| PostgreSQL (`jest --config=jest.postgres.config.js --runInBand`, JSON) | 14 | 87 | 87 | 0 | 0 |
| **Total post-B1** | **212** | **2.018** | **2.018** | **0** | **0** |

- B1 añadió 35 tests unitarios respecto de B0: 22 en `deployment-config.test.ts`, 6 en `realtime-runtime.factory.test.ts` y 7 en `realtime-durable-config.test.ts` (total focalizado B1: 3 suites / 68 tests, incluidos los preexistentes de esos archivos).
- Pruebas dependientes de `PUBSUB_EMULATOR_HOST` ejecutadas, no omitidas: `websocket-gateway.adapter.fanout.test.ts` (2 casos) y el caso "delivers eager ingress through real Pub/Sub, the push handler and two Socket.IO replicas" de `realtime-ingress.postgres.test.ts`.
- `typecheck`, `typecheck:test`, `lint` (1 warning preexistente en `backend/src/database/prisma.ts:13`) y `build` OK; `docker compose config -q` dev/QA/prod OK; sin cambios de esquema/migraciones en B1 (65 migraciones en la base de laboratorio).
- Reportes JSON finales: `/tmp/opencode/w2b0/reports/unit-final.json` y `/tmp/opencode/w2b0/reports/postgres-final.json` (artefactos de laboratorio desechable, no versionados).

Reproducción aislada: laboratorio desechable con Node `v24.22.3` en host contra contenedores PostgreSQL 16.16 (con `pg_stat_statements`) y emulador Pub/Sub en red Docker privada; variables sintéticas, sin `.env` real ni credenciales; hook `NODE_OPTIONS=--require .../lab-isolate.js` para impedir que Prisma inyecte `backend/.env` tras cargar módulos. No tocar el stack dev `nexo-comercial-dev-*`. No ejecutar `test:postgres` con un `DATABASE_URL` heredado del entorno del desarrollador; retirar solo recursos de esa corrida.

## 2. Principio de pruebas para W2-B

- **PostgreSQL real obligatorio para atomicidad:** claims, `UPDATE ... WHERE token`, upserts de cuota, leases, transacciones, índices y restricciones no se prueban con mocks de Prisma ni Jest mocks. Los mocks solo pueden simular al proveedor HTTP, reloj controlado o fallo de red.
- **Dos conexiones/workers reales:** las carreras se reproducen con dos `PrismaClient`/procesos reales sobre la misma base. No usar un solo mock secuencial para “demostrar” exclusión.
- **Reloj determinista:** leases vencidos se preparan con SQL (`UPDATE ... SET locked_at = clock_timestamp() - interval ...`) o inyección de reloj de base; no depender de `sleep` largos. Para pruebas de proceso real usar intervalos cortos y presupuesto controlado.
- **Proveedor simulado:** servidor HTTP local que puede: aceptar y no responder (timeout), aceptar y devolver error, aceptar y retrasar, responder éxito y luego fallar la persistencia local, responder throttling, registrar payloads para contar envíos. Sin credenciales privadas.
- **Aislamiento:** cada escenario con base/tenant/fixtures propios; limpiar entre pruebas; no tocar el stack dev `nexo-comercial-dev-*` ni datos reales.
- **Trazabilidad:** cada prueba debe dejar evidencia de estado final de filas (`status`, token, intento, errorCode, fechas) y del número de llamadas al proveedor simulado.

## 3. Matriz de escenarios obligatorios W2-B

| ID | Escenario | Nivel / entorno | Setup y acción | Aserción principal | Cobertura actual / brecha |
|---|---|---|---|---|---|
| T1 | Dos workers reclaman el mismo trabajo | PostgreSQL real, dos conexiones/workers | Iniciar dos claims concurrentes para inbox/outbox/campaña/media/bulk/export/realtime | Solo uno obtiene token; el otro `noop`/0 filas; un solo efecto al proveedor | Parcial en tests postgres existentes; falta por cada modelo y con token nuevo (B2/B3). |
| T2 | Lease vence durante la ejecución | PostgreSQL real + proveedor simulado lento | Worker A reclama y queda lento; vencer lease en DB; Worker B reclama y completa; A intenta cerrar tarde | Afectados de A = 0; estado final de B permanece; no se sobrescribe | Brecha verificada en outbox/inbox individual/bulk/export/campaña/media (B2/B3). |
| T3 | Escritura tardía obsoleta | PostgreSQL real | Simular escritor con token/generación vieja tras takeover | `updateMany` condicional rechaza; no hay estado `sent/ready/failed` falso | Falta en la mayoría de modelos; base para B2/B3. |
| T4 | Renovación concurrente de lease | PostgreSQL real, dos workers | A renueva mientras B intenta takeover/renovar con token viejo | Solo dueño vigente extiende; no se generan dos dueños; lease coherente con reloj DB | Falta; bulk/media no renuevan correctamente. |
| T5 | Pérdida de conexión PostgreSQL | PostgreSQL real + fallo de conexión/proxy | Cortar conexión durante claim, antes de efecto, durante cierre o durante reserva de cuota | Si falla antes de efecto: proveedor no llamado; sin éxito local; estado recuperable. Si falla tras efecto: no se confirma ni libera a ciegas; incertidumbre preservada | No cubierto; requiere prueba de integración real. |
| T6 | Respuesta perdida del proveedor | Proveedor HTTP simulado + worker real/DB real | Proveedor acepta/registra request y cierra conexión o excede timeout | No se reintenta a ciegas; queda `uncertain`/revisión con traza; reconciliación no duplica; cuota no se devuelve optimistamente | Brecha actual (outbox timeout → dead_lettered; campaña uncertain; falta política uniforme) (B4/B6). |
| T7 | Éxito externo sin persistencia local | Proveedor simulado + DB real, crash entre POST y commit | El proveedor confirma; matar worker o forzar fallo antes de escribir `wamid`/estado | Al reiniciar no se emite segundo POST automático sin reconciliar; fila conserva payload/clave/intento; estado final trazable | No cubierto; caso central de la política de incertidumbre (B4). |
| T8 | Despacho duplicado de Cloud Tasks/tarea | Unit HTTP + PostgreSQL real (handler) | Enviar dos tareas/HTTP idénticas al mismo worker o instancias distintas | Un claim procesa; el segundo devuelve `noop`/2xx solo si corresponde; no hay doble efecto; no se suprime trabajo real | Parcial; revisar `noop` de media y batch (B4). |
| T9 | SIGTERM con actividad | Proceso Node real + PostgreSQL + proveedor lento | Iniciar operación activa, enviar SIGTERM, medir salida y estado; probar 0/1/N activas; luego SIGKILL | `/ready` 503, admisión rechazada; operación activa se espera o queda recuperable; no se libera claim con efecto iniciado; salida dentro del presupuesto; reinicio recupera sin duplicar | **Falta; worker actual no drena** (B5). B1 solo alineó gracia Docker 20 s. |
| T10 | Recuperación tras reinicio | Proceso real + PostgreSQL | Matar worker con trabajos `pending/sending/processing/reserved`, reiniciar | Trabajos no iniciados se recuperan; inciertos no se reenvían; reservas de cuota sobreviven; reconciler/cron completan lo permitido | Parcial en tests de recovery; falta con cuota y política nueva. B1 probó recuperación realtime de relay dedicado con 2 `pending` + 1 `publishing` vencida de 3 tenants. |
| T11 | Límite concurrente de cuota | PostgreSQL real, N workers + proveedor simulado | N envíos concurrentes a misma línea/destinatario con límite pequeño configurable; medir llamadas por ventana | Llamadas al proveedor ≤ cupo; sin doble reserva por operación; sin locks/transacciones abiertas durante fetch lento; reinicio conserva cupo | No existe compuerta común; falta prueba (B6). |
| T12 | Equidad entre tenants | PostgreSQL real, N workers | Un tenant con ráfaga/campaña y otro con respuesta transaccional comparten línea; límite/fair-share configurados | Ambos progresan según política; el tenant masivo no bloquea indefinidamente al otro; no se cruza cupo de línea | No existe; falta diseño/aprobación de política y prueba (B6). |
| T13 | Rechazo/aislamiento entre tenants | PostgreSQL real (y unit de validación) | Token/ID de tenant A intenta reclamar/cerrar/consumir cuota de tenant B | 0 filas afectadas; extensión Prisma/`where tenantId` impide cruce; claves de idempotencia no colisionan entre tenants | Existen pruebas de aislamiento general; añadir por cada fencing/cuota (B2/B3/B6). |
| T14 | Reserva de cuota en fallo/incertidumbre | PostgreSQL real + proveedor simulado | Fallo previo al POST, timeout tras envío, crash tras reservar; reintento | Pre-efecto devuelve cupo condicionalmente; incierto/crash no devuelve a ciegas; misma operación no duplica reserva | No existe; falta prueba (B6). |
| T15 | Outbox/campaña/bulk/media semántica de error | Unit + PostgreSQL real | Forzar errores permanente/transitorio/incierto y observar HTTP/resultado/estado | Fallo permanente no reintenta; transitorio reintenta con backoff; incierto no reintenta ciego; `noop` no oculta fallo manejado | Parcial; corregir en B4. |

## 4. Cobertura mínima de pruebas por bloque W2-B

- **B0:** ejecutado — suites unit/PostgreSQL con emulador, migraciones, typecheck/lint/build, Compose y benchmark base.
- **B1:** ejecutado — unit/config de owners, flags, health port, gracia; validación estática de Compose; validación runtime en laboratorio (health, dueño único, recuperación tras reinicio, flags incompatibles, modo autónomo). No se ejecutó imagen Docker/Compose completa.
- **B2:** T1–T4 y T13 en PostgreSQL por outbox, inbox, campaña, media, realtime.
- **B3:** T1–T3, T5, T13 sobre bulk/export con migración aplicada; watchdog vs worker.
- **B4:** T6–T8, T15 (unidad de mapeo HTTP + PostgreSQL de transiciones/reconciliación).
- **B5:** T9–T10 con proceso/contenedor real y proveedor lento; probar SIGTERM durante arranque.
- **B6:** T11–T14 con concurrencia real y `pg_locks`/transacciones abiertas.
- **B7:** validación estática de jobs; invocación autenticada/no autenticada solo en entorno autorizado.
- **B8:** repetir matriz completa y benchmark con etiquetas de flags.

## 5. Pendientes no funcionales

- p50/p95/p99 reales de proveedores, lotes, cola y apagado: **Desconocidos**. Medir con proveedor simulado y luego con proveedor real en entorno autorizado, sin métricas como sustituto de certificación.
- Verificación de límites oficiales de Meta: **Desconocida**; no construir pruebas que afirmen un número oficial no documentado.
- GCP real (IAM, Scheduler, Cloud Run gracia, Cloud Tasks deadline) fuera de W2-B0/B1; toda afirmación de entorno real debe llevar evidencia de ejecución autorizada. La referencia estática sigue sin declarar gracia de terminación ni `dispatchDeadline`.
- Gracia Docker 20 s configurada en Compose; no equivale a drenado B5 ni se validó con `docker stop` real sobre la imagen completa.
- **B4-R (Pub/Sub):** el timeout de fanout no se reproduce con emulador listo y `NODE_OPTIONS=--experimental-vm-modules`; suite completa con emulador activo: 198 suites / 1933 tests, 0 fallos, 0 omitidos. No se deshabilitaron pruebas.
- **B4-P:** escenarios 5, 13, 18, 21 detallados en `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §14 y `W2_B4_PERSISTENCE_GATE.md` §13. Pruebas planificadas adicionales (PG no disponible tras efecto, reinicio incierto, tool IA incierta, retry/pérdida de señal, reconciliación concurrente, aislamiento cross-tenant, rollback con inciertos) documentadas; no ejecutadas.

## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

Pruebas nuevas:
- `backend/src/__tests__/unit/ai-tool-effect-classification.test.ts` (12 tests): clasificación por metadatos, default conservador, retry budgets, uncertainty sensitivity.
- `backend/src/__tests__/unit/ai-tool-runner-safety.test.ts` (3 tests): uncertain marking por timeout/red, no uncertain en fallo permanente, bloqueo de reejecución por resultado incierto previo.

## B4-R3

Validación integral B4-R3: 198 suites unitarias / 1933 tests + 14 suites PostgreSQL / 87 tests = 212 suites / 2020 tests, 0 fallos, 0 omitidos. Emulador Pub/Sub activo. Compose config OK. Migración 66→67 validada en laboratorio aislado. Ver `W2_B4_R3_TASK_OUTCOME_VALIDATION.md`.

## B5

Pruebas nuevas:
- `backend/src/__tests__/unit/process-lifecycle.test.ts` (12 tests): estados, admisión, tracking, shutdown idempotente, repeated signals, deadline.
- Smoke real: worker construido con SIGTERM real → `worker.stopped`.

## B4-R5

Validación integral B4-R5: 200 suites unitarias / 1946 tests + 14 suites PostgreSQL / 87 tests = 214 suites / 2033 tests, 0 fallos, 0 omitidos. Emulador Pub/Sub activo. Compose config dev/QA/prod OK. Prisma validate/generate OK. 67 migraciones up to date. git diff --check OK. Nueva prueba: bloqueo por fila running en `ai-tool-runner-safety.test.ts` (4 tests). Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md` §7.


## W2-B7

Scheduled execution, autenticación de tareas internas y reconciliación durable documentados en `W2_B7_SCHEDULED_EXECUTION_VALIDATION.md`. Configuración versionada añadida en `deploy-infrastructure.sh` y `docs/deploy/deploy-gcp.yml`.

## B8 — Validación integral (2026-12-21)

- Backend unit: 200 suites / 1956 tests (1 suite y 2 tests omitidos sin emulador Pub/Sub); con emulador activo: 201 suites / 1958 tests.
- PostgreSQL: 15 suites / 95 tests.
- Frontend: 111 suites / 675 tests.
- Total con emulador activo: 2728 tests (referencia esperada).
- Prisma validate/generate/migrate status: OK (68 migraciones, base al día).
- Typecheck backend/frontend/tests: OK. Lint: 0 errores. Build: OK.
- Compose config dev/QA/prod: OK. `git diff --check`: OK.
- Migraciones incrementales 65→66→67 en PG 16 aislado: OK.
- Detalle: [W2_FINAL_VALIDATION.md](W2_FINAL_VALIDATION.md).

## W3.2

Coordinación de inicialización/ciclo de vida extraída a `backend/src/utils/early-signal-capture.ts` + uso temprano de `ProcessLifecycle` en entrypoints. Señales registradas antes de `prisma.connect()`; readiness solo tras `markReady()`; apagado reutiliza el presupuesto monotónico W2-B5. Validación: `W3_LIFECYCLE_VALIDATION.md`.

## W3.5

Validación integral con laboratorio aislado y procesos reales. Línea base antes de las nuevas pruebas W3.5: unit 203 suites/1.981 tests, PostgreSQL 15 suites/95 tests, frontend 111 archivos/675 tests (combinado 2.751).

- Pruebas nuevas:
  - `backend/src/__tests__/unit/activation-policy.test.ts` (21 tests en total tras W3.5).
  - `backend/src/__tests__/unit/early-signal-capture.test.ts` (4 tests).
  - `backend/src/__tests__/unit/message-service-media-dispatch.test.ts` (5 tests).
  - `backend/src/__tests__/unit/worker-app.test.ts` (19 tests).
  - `backend/src/__tests__/unit/process-lifecycle.test.ts` (14 tests).
  - `backend/src/__tests__/postgres/background-task-reconciler.postgres.test.ts` (10 tests).
  - `backend/src/__tests__/postgres/message-media-post-commit.postgres.test.ts` (5 tests).
- Gates finales:
  - `prisma validate`, `prisma generate`, `prisma migrate status`: OK (68 migraciones).
  - Backend typecheck, typecheck:test, lint (0 errores; 1 warning preexistente en `prisma.ts:13`), build: OK.
  - Unit backend: 204 suites / 1.992 tests, 0 fallos, 0 omitidos con emulador.
  - PostgreSQL: 17 suites / 110 tests, 0 fallos, 0 omitidos.
  - Frontend: typecheck, lint, format:check, build y Vitest: 111 archivos / 675 tests, 0 fallos.
  - Compose config dev/QA/prod: OK.
  - `git diff --check`: OK.
  - Total combinado: 2.777 tests.
- Laboratorio: PostgreSQL 16 aislado en `127.0.0.1:25432`, Pub/Sub en `127.0.0.1:28680`; no se reutilizaron `localhost:5432` ni `localhost:8680`. Retirado al cierre con inventario en `/tmp/opencode/w35lab/inventory-final.txt`.
- Docker/Make: `make dev-up-first` construye y levanta; no ejecuta seeders. Seeders mediante `make dev-db-seed` / `make dev-db-reset-seed` (`prisma:seed:all`). Smoke completo y limpieza documentados en `W3_DOCKER_SMOKE_VALIDATION.md`.
- Runtime y fault injection: `W3_RUNTIME_VALIDATION.md` y `W3_CONCURRENCY_VALIDATION.md`.
- Benchmark: `W3_RUNTIME_BENCHMARK.md`.
- W4.0: no se repitieron suites completas (no se modificó código funcional). Se reutilizó la evidencia W3.5 (2.777 tests). Verificación específica de W4.0: `prisma validate`, `prisma migrate status` (68 migraciones), `git diff --check`, revisión de diff. Laboratorio aislado en `127.0.0.1:25440`/`28690`, retirado al cierre. Mediciones y atribución en `W4_BASELINE.md`, `W4_QUERY_COST_ANALYSIS.md`.
- W4.1: no se modificó código funcional; se reutiliza la evidencia W4.0/W3.5. Laboratorio aislado en `127.0.0.1:25441`, retirado. Índices experimentales (6) creados y eliminados. Validación: `W4_SQL_VALIDATION.md`.
- W4.2: no se modificó código funcional ni intervalos; se reutiliza evidencia W4.1/W4.0. Laboratorio aislado en `127.0.0.1:25442`, retirado. Validación: `W4_POLLING_VALIDATION.md`.
- W4.3: no se modificó código funcional versionado. Laboratorio aislado `nexo-w43-lab` (`127.0.0.1:25450`/`28700`), retirado al cierre. Experimentos: intervalos (5 candidatos + combinado, 3 rep × 60 s) e índices (3 candidatos, EXPLAIN ANALYZE en 10.000 filas). Validación integral re-ejecutada: Prisma validate/generate/migrate status OK (68 migraciones); backend typecheck, lint (0 errores, 1 warning preexistente), build OK; frontend typecheck, lint, format:check OK; Compose config dev/QA/prod OK; `git diff --check` OK. Evidencia: `W4_MIXED_WORKLOAD_VALIDATION.md`, `W4_INTERVAL_EXPERIMENTS.md`, `W4_INDEX_FINAL_EVALUATION.md`, `W4_OPTIMIZATION_DECISION_GATE.md`.
- W4.3-R3: se modificó código funcional (bulk polling 1→5 s, cooldown preservado). Validación: Prisma validate, typecheck, typecheck:test, lint (0 errores, 1 warning), build OK; tests bulk 11/11 PASS; `git diff --check` OK. Evidencia: `W4_BULK_OPTIMIZATION_VALIDATION.md`.

## W5.0
- W5.0 (auditoría, sin cambios funcionales): Prisma validate OK; migrate status 68/68; backend/frontend typecheck OK; bulk postgres 3/3 PASS; tenant isolation postgres PASS; conversation-line isolation PASS; whatsapp quota postgres 8/8 PASS; `git diff --check` OK.
- Laboratorio aislado: PostgreSQL 16 en `127.0.0.1:25499`, migraciones aplicadas, recursos retirados al cierre.

## W5.1-A
- W5.1-A (auditoría + documentación, sin cambios de código): Prisma validate OK; migrate status 68/68; backend/frontend typecheck OK; `git diff --check` OK.
- No se ejecutaron suites nuevas; se reutilizó evidencia existente.

## W5.1-B1
- Código funcional modificado (suspensión + autorización diferida). Validación: typecheck, typecheck:test, lint (0 errores), build OK; unit 204/1992 PASS; postgres 17/109 PASS; `git diff --check` OK.
- Laboratorio aislado retirado.

## W5.1-B2
- Pruebas negativas S01–S20 ejecutadas con PostgreSQL real. Nuevo test `w5-b2a-suspension.postgres.test.ts` (5 tests) + `ai-tool-runner-suspension.test.ts` (1 test).
- Validación: typecheck, typecheck:test, lint (0 errores), build OK; unit 206/1994 PASS (2 skipped); postgres 18/114 PASS (1 skipped); `git diff --check` OK.
- Fairness: escenarios F01–F10 ejecutados con tests existentes. Comportamiento actual conservado.

## W5.2
- Nuevo test `w5-rate-limit-maintenance.postgres.test.ts` (6 tests PASS).
- Validación: typecheck, typecheck:test, lint (0 errores), build OK; unit 206/1994 PASS (2 skipped); postgres 19/120 PASS (1 skipped); `git diff --check` OK.

## W6.0
- Regresión integral ejecutada en laboratorio aislado `nexo-w60-lab`.
- Backend unit: 207/207 suites, 1997/1997 tests PASS (con emulador).
- Backend postgres: 18/19 suites, 122/123 tests PASS; `realtime-ingress.postgres.test.ts` falló de forma intermitente (2/13) por timing/PubSub en el entorno.
- Frontend: 111/111 archivos, 675/675 tests PASS.
- Typecheck/lint/build/format OK; Compose config dev/QA/prod OK; `git diff --check` OK.
- Benchmark (W6.0-F) no ejecutado.

## W6.0-R2
- Laboratorio aislado `nexo-w6r2-lab` (PostgreSQL 16 `127.0.0.1:25480`, Pub/Sub `127.0.0.1:28720`, `pg_stat_statements`, 68 migraciones).
- PostgreSQL completo (`--runInBand`): 3 corridas consecutivas 19/19 suites, 123/123 tests (113,97 s / 102,44 s / 105,45 s). Ejecución paralela 19/19, 123/123 (31,13 s). `realtime-ingress.postgres.test.ts` 5/5 (13/13). Causa de flakiness previa clasificada como ambiental; sin cambios de código ni de configuración de Jest.
- Benchmark B01/B02: 3 muestras × 60 s por escenario (ver `W6_FINAL_PERFORMANCE_BENCHMARK.md`). B03: 3 tenants × 30 items (90 items), 0 fallos, 0 backlog, 18 ticks, 12,289 s.
- Regresión focalizada: Prisma validate OK, migrate status 68/68, `git diff --check` OK. Backend unit/frontend no re-ejecutados (sin cambios funcionales; evidencia W6.0 vigente).
