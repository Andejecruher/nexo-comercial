# W3_VALIDATION.md — Validación W3.0–W3.5

**Estado:** W3.5 COMPLETADO en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb`
**Fecha:** 2026-12-22.

## 1. Alcance

- W3.0: auditoría del wiring efectivo (`W3_WIRING_AUDIT.md`).
- W3.1: centralización de política de activación (`W3_ACTIVATION_MATRIX.md`).

## 2. Archivos modificados

- `backend/src/config/activation-policy.ts` (nuevo).
- Alias de compatibilidad: `backend/src/config/{process-activation,activation,execution-activation}.ts`, `backend/src/utils/{activation-policy,process-activation}.ts`, `backend/src/services/{activation-policy,process-activation}.service.ts`, `backend/src/activation-policy.ts`.
- `backend/src/worker.ts`, `backend/src/server.ts`, `backend/src/realtime-relay.ts` (consumo de la política).
- `backend/src/__tests__/unit/activation-policy.test.ts` (nuevo, 20 tests).
- Documentos: `W3_WIRING_AUDIT.md`, `W3_ACTIVATION_MATRIX.md`, `W3_VALIDATION.md`, `PROGRESS.md`.

## 3. Verificaciones ejecutadas

| Verificación | Resultado |
|---|---|
| `pnpm --dir backend typecheck` | OK |
| `pnpm --dir backend typecheck:test` | OK |
| `pnpm --dir backend lint` | 0 errores (1 warning preexistente) |
| `pnpm --dir backend build` | OK |
| `pnpm --dir backend test` | 201 suites pasadas, 1 omitida (emulador), 1976 tests pasados, 2 omitidos, 0 fallos |
| `pnpm --dir backend exec prisma validate` | OK (68 migraciones sin cambios) |
| `docker compose config -q` dev | OK |
| `docker compose config -q` QA | OK (con env sintético) |
| `docker compose config -q` prod | OK (con env sintético) |
| `git diff --check` | OK |

## 4. Tests focalizados de activación

- `activation-policy.test.ts`: 20 tests, 0 fallos.
- Cubre: defaults, worker Docker con relay dedicado, worker autónomo, worker GCP request-driven, API sin pollers, relay dedicado compatible/incompatible, combinaciones ambiguas, prevención de duplicados/sin propietario, scheduler, flexibilidad de entrada.

## 5. Garantías W2 preservadas

- Fencing, leases, incertidumbre, admission control, shutdown, cuota WhatsApp, aislamiento multi-tenant, reconciliación durable y recuperación de `AiRuntimeFactory` no se modificaron.
- No se crearon migraciones ni se modificó `schema.prisma`.
- No se añadieron dependencias.

## 6. Riesgos residuales

- Relay GCP `min-instances=0` + throttling (decisión pendiente).
- Dispatch deadline de Cloud Tasks no fijado.
- Límites oficiales Meta no enforceados por el sistema.
- Percentiles reales desconocidos.
- `noop`/`processed` y escrituras tardías sin token (riesgos históricos fuera de scope).

## 7. Conclusión (W3.0/W3.1)

Clasificación: **COMPLETADO** (local/versionado).
Solicitar autorización exclusiva para W3.2.

## W3.2 · Coordinación de ciclo de vida

- Artefacto nuevo: `backend/src/utils/early-signal-capture.ts`.
- Entrypoints registran señales antes de `prisma.connect()` y usan `ProcessLifecycle` + captura temprana.
- Verificación: typecheck backend/tests OK, lint 0 errores (1 warning preexistente), build OK, unit tests 202 suites/1979 tests, prisma validate OK, compose config dev/QA/prod OK, git diff --check OK.
- Detalle: `W3_LIFECYCLE_VALIDATION.md`.

## W3.3 · Consolidación de adaptadores por ID y despacho post-commit

- Documentos nuevos: `W3_EXECUTION_ADAPTERS.md`, `W3_POST_COMMIT_DISPATCH.md`, `W3_ADAPTER_VALIDATION.md`.
- Adaptadores por ID existentes reutilizados: export, bulk, media, inbox, outbox, realtime, campaña.
- Despacho post-commit auditado en productores; media depende de reconciliador (documentado).
- Sin cambios de esquema, dependencias, migraciones ni contratos públicos.
- Validación: typecheck backend/tests OK, lint 0 errores (1 warning preexistente), build OK, unit tests 203 suites/1981 tests (0 omitidos con emulador), postgres 15 suites/95 tests, compose config dev/QA/prod OK, prisma validate/migrate status OK (68), git diff --check OK.
- Clasificación: **COMPLETADO** (local/versionado).
- Solicitar autorización exclusiva para W3.4.

## W3.4 · Reconciliación durable, paginación y recuperación de señales

- Documentos nuevos: `W3_RECONCILIATION_DESIGN.md`, `W3_RECONCILIATION_VALIDATION.md`, `W3_RECONCILIATION_BENCHMARK.md`.
- Dispatch post-commit de media implementado en `MessageService.sendMedia` (opcional, tras commit).
- Reconciliador auditado (8 tipos), límites `maxPerType`/`pageSize`, keyset por id.
- Sin cambios de esquema, dependencias, migraciones ni contratos públicos.
- Validación: typecheck backend/tests OK, lint 0 errores (1 warning preexistente), build OK, unit 203/1981, postgres 15/95, compose config OK, prisma validate/migrate status OK (68), git diff --check OK.
- Clasificación: **COMPLETADO** (local/versionado).
- Solicitar autorización exclusiva para W3.5.

## W3.5 · Validación integral con procesos reales

- Documentos nuevos: `W3_RUNTIME_VALIDATION.md`, `W3_DOCKER_SMOKE_VALIDATION.md`, `W3_CONCURRENCY_VALIDATION.md`, `W3_RUNTIME_BENCHMARK.md`.
- Documentación reconciliada: `PROGRESS.md`, `W3_VALIDATION.md`, `W3_ACTIVATION_MATRIX.md`, `W3_LIFECYCLE_VALIDATION.md`, `W3_RECONCILIATION_VALIDATION.md`, `W3_RECONCILIATION_BENCHMARK.md`, `W3_POST_COMMIT_DISPATCH.md`, `W3_EXECUTION_ADAPTERS.md`, `W3_ADAPTER_VALIDATION.md`, `TESTING.md`, `PERFORMANCE_BENCHMARK.md`, `OPERATIONS_RUNBOOK.md`, `ROLLBACK_PLAN.md`, `EXECUTION_BUDGET.md` y `W3_RECONCILIATION_DESIGN.md`.
- Laboratorio aislado `nexo-w35-9f3a-lab`: PostgreSQL 16 en `127.0.0.1:25432`, Pub/Sub en `127.0.0.1:28680`, 68 migraciones en bases propias, credenciales sintéticas. Retirado al cierre; inventario final en `/tmp/opencode/w35lab/inventory-final.txt`. Stack habitual `nexo-comercial-dev-*` y `nexo-pg` intactos.
- Docker/Make: smoke completo en copia aislada; imágenes reales, migraciones, reinicios, persistencia, seeders y limpieza. `make dev-up-first` no ejecuta seeders; seeders mediante `make dev-db-seed` / `make dev-db-reset-seed`.
- Media post-commit: `MessageService.sendMedia` (y `sendLegacyMedia`) despachan el attachment por ID después del commit si hay dispatcher; fallo de dispatch queda recuperable. Validado en PostgreSQL real.
- Defecto corregido: reconciliador keyset real `id > cursor` y batch windows por tupla sin `OFFSET`; 10 pruebas PostgreSQL nuevas.
- Lifecycle: señales tempranas, `/ready` y `/tasks/*`, admission gate, drenado de operaciones activas, timeout y SIGTERM reales validados.
- Fault injection: invariantes durable, incertidumbre, fencing, aislamiento y recuperación validados. Límites documentados: respuesta 500 en duplicado concurrente de `/tasks/process-outbox` (sin efecto duplicado) y timeout de apagado del relay con Pub/Sub caído.
- Benchmark: worker solo 782 SQL/min mediana; worker + relay con embebido activo 1.266; worker + relay con embebido desactivado 1.146; reconciliador vacío 581; multi-tenant 1.921; media inmediata 31 ms y recuperación 19 ms. Sin mejora ni extrapolación declarada.
- Gates finales: Prisma validate/generate/migrate status OK (68); backend typecheck/typecheck:test/lint (0 errores, 1 warning preexistente)/build OK; unit 204 suites/1.992 tests; PostgreSQL 17 suites/110 tests; frontend typecheck/lint/format:check/build OK y 111 archivos/675 tests; Compose config dev/QA/prod OK; `git diff --check` OK. Total combinado: 2.777 tests, 0 fallos, 0 omitidos.
- Límites: no se ejecutó validación real en GCP ni se llamó a proveedores reales; no se declara producción lista. No se autoriza W3.6 automáticamente.
