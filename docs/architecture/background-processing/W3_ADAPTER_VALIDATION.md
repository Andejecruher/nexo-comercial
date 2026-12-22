# W3_ADAPTER_VALIDATION.md — Validación W3.3

**Estado:** W3.3 completado en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Gate pendiente W3.1/W3.2 (completado)

| Verificación | Resultado |
|---|---|
| PostgreSQL 16 laboratorio desechable | Existente: contenedor `nexo-comercial-dev-postgres-1` (postgres:16), base `nexocomercial` |
| Emulador Pub/Sub | Existente: `nexo-comercial-dev-pubsub-emulator-1` en `localhost:8680` |
| Migraciones aplicadas | 68 (`prisma migrate status`: up to date) |
| Unit backend (con emulador) | 203 suites / 1981 tests, 0 fallos, 0 omitidos |
| PostgreSQL backend | 15 suites / 95 tests, 0 fallos, 0 omitidos |
| Omisiones por ausencia de emulador | Ninguna (PUBSUB_EMULATOR_HOST activo) |

## 2. Evidencia SIGTERM (W3.2)

Escenarios distinguidos en `process-lifecycle.ts` + `process-lifecycle.test.ts`:

- Proceso sin trabajo activo: `drainActiveOperations` retorna `{drained:0, remaining:0}` inmediatamente.
- Operación activa antes de SIGTERM: `track` registra la promesa; `getActiveCount()` > 0.
- Operación finalizada durante draining: `Promise.allSettled` resuelve y `activeOps` se vacía antes del deadline.
- Operación interrumpida por agotamiento del presupuesto: `Promise.race` con timeout; `remaining > 0`.
- Inicialización fallida con recursos parcialmente adquiridos: `markStarting` + señales capturadas por `createEarlySignalCapture` (replay tras registro).

La evidencia es a nivel de proceso independiente (unitario). No se detectó defecto vigente en cleanup de artefactos: la política W2-B6.0 (no borrar objeto si persistencia incierta) se conserva; la referencia "cleanup de artefactos" en reportes W2 es documentación histórica, no un defecto vigente por ruta efectiva.

## 3. Matriz A01–A20

| ID | Escenario | Evidencia | Resultado |
|---|---|---|---|
| A01 | Job existente solicitado por ID | `bulk-action-worker-id.test.ts` (3 casos) + `export-processor.service.test.ts` | Solo ejecuta el job objetivo (`tick(..., jobId)`) |
| A02 | Attachment existente solicitado por ID | `message-media-id.test.ts` | Solo ejecuta el attachment objetivo |
| A03 | ID inexistente | Tests `not_found` en bulk/export/media/inbox/outbox | Sin efectos externos |
| A04 | Trabajo finalizado | `already_completed`/`noop` en inbox/outbox/media; export `noop` | Sin procesamiento duplicado |
| A05 | Dos requests concurrentes mismo ID | Claim condicional (`updateMany` count) + tests postgres de fencing | Un claim válido por adquisición |
| A06 | Polling y HTTP concurrentes | Claim condicional + fencing por token/generación | Conservados |
| A07 | Claim vencido y nuevo propietario | Tests postgres de fencing (ownership lost) | Escritura tardía rechazada |
| A08 | ID de otro tenant | `bulk-action-worker-id.test.ts` "uses the tenant persisted with the job" + aislamiento postgres | Sin acceso indebido (ejecuta bajo tenant persistido) |
| A09 | Relaciones inconsistentes | Validación de `processingState`, generación, relaciones en media/bulk | Fallo cerrado |
| A10 | Rollback de transacción productora | Dispatch solo tras await exitoso (auditoría) | No se despacha |
| A11 | Commit confirmado | Dispatch después de persistir (auditoría) | Dispatch posterior al commit |
| A12 | Dispatch falla después del commit | Catch en controllers/services | Trabajo durable conservado |
| A13 | Dispatch duplicado | Idempotencia + claim condicional | Sin efecto lógico duplicado |
| A14 | PostgreSQL no disponible antes del claim | `infrastructure_failure` no reintroducido; assertAdmissionOpen + catch | Sin efecto externo |
| A15 | Pérdida de ownership durante ejecución | `ownership_lost` + log + sin escritura tardía | Sin escritura tardía |
| A16 | Operación incierta | `uncertain_persisted` + reconciliación | Sin reenvío ciego |
| A17 | Worker en draining | Admission gate `/tasks` → 503; `assertAdmissionOpen` | No adquiere nuevos claims |
| A18 | Configuración polling | Flags preservados; tests de activación | Compatibilidad preservada |
| A19 | Configuración request-driven | `DISABLE_INTERNAL_POLLING` + handlers HTTP | Sin nuevos escaneos globales |
| A20 | Señal perdida | Reconciliador `reconcilePendingBackgroundTasks` | Recuperable |

## 4. Validación final W3.3

| Verificación | Resultado |
|---|---|
| `prisma validate` | OK (68 migraciones) |
| `prisma generate` | OK |
| `prisma migrate status` | 68 migraciones, up to date |
| Typecheck backend | OK |
| Typecheck tests | OK |
| Lint | 0 errores (1 warning preexistente) |
| Build | OK |
| Pruebas focalizadas | Ver §3 |
| Suite unitaria backend | 203 suites / 1981 tests, 0 fallos, 0 omitidos (con emulador) |
| Suite PostgreSQL | 15 suites / 95 tests, 0 fallos, 0 omitidos |
| Emulador Pub/Sub activo | Sí (localhost:8680) |
| Compose config -q dev/QA/prod | OK (con env sintético) |
| `git diff --check` | OK |

## 5. Impacto en consultas y rendimiento

No se modificaron consultas de descubrimiento ni frecuencias. No se introdujeron escaneos globales por señal. Los adaptadores por ID reutilizan claim condicional existente. No se declaran optimizaciones sin medición.

## 6. Clasificación

**W3.3: COMPLETADO** (local/versionado).

## 7. Reconciliación W3.5

- La validación final W3.5 usó laboratorio aislado `nexo-w35-9f3a-lab` (PostgreSQL 16 en `127.0.0.1:25432`, Pub/Sub en `127.0.0.1:28680`), no el stack habitual.
- `W3.3` queda como línea base histórica: unit 203 suites/1.981 tests, PostgreSQL 15 suites/95 tests.
- `W3.5` final: unit 204 suites/1.992 tests, PostgreSQL 17 suites/110 tests, frontend 111 archivos/675 tests; total combinado 2.777.
- Media: dispatch post-commit implementado en `sendMedia` y validado en PostgreSQL real (commit/rollback, fallo recuperable, claim único).
- Reconciliador: keyset real `id > cursor` y batch windows por tupla; defecto de omisión corregido.
- Runtime: topología efectiva, señales tempranas, drenado y SIGTERM reales validados en [W3_RUNTIME_VALIDATION.md](W3_RUNTIME_VALIDATION.md).
- Fault injection: invariantes durable, incertidumbre, fencing, aislamiento y recuperación validados en [W3_CONCURRENCY_VALIDATION.md](W3_CONCURRENCY_VALIDATION.md).
- Benchmark: [W3_RUNTIME_BENCHMARK.md](W3_RUNTIME_BENCHMARK.md).

## 8. Próxima acción

Solicitar autorización exclusiva para W3.6. No avanzar automáticamente.