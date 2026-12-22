# Punto de recuperación · W3.6 cerrado en alcance local/versionado

**Estado:** W2 técnicamente completado; **W3 COMPLETADO en alcance local/versionado** (W3.0–W3.6). Sin push, merge ni despliegues. **W4 no autorizado.**
**Rama:** `develop` · **HEAD (pre-checkpoint):** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab` · **Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb` · **Checkpoint W3:** `55d8f84d1dc2f8ac96c84719933e1fdc29474ff5` · **Fecha:** 2026-12-22.

## Avance por bloque

| Bloque | Estado | Evidencia |
|---|---|---|
| W2-A.0–A.6 · Diseño, matrices, fencing, presupuesto y límites | Completado documentalmente; detalle histórico en W2 | [W2_FINAL_VALIDATION.md](W2_FINAL_VALIDATION.md), [TESTING.md](TESTING.md) |
| W2-B0/B1 · Propiedad, configuración y presupuesto de entorno | Completado en laboratorio aislado; sin GCP real | [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md), [EXECUTION_MODES.md](EXECUTION_MODES.md) |
| W2-B2/B3 · Fencing y migraciones aditivas | Completado en laboratorio aislado | [W2_B2_FENCING_VALIDATION.md](W2_B2_FENCING_VALIDATION.md), [W2_B3_FENCING_MIGRATION_VALIDATION.md](W2_B3_FENCING_MIGRATION_VALIDATION.md) |
| W2-B4 · External effects, incertidumbre y persistencia | Completado en laboratorio; B4-R6 validado | [W2_B4_R6_FINAL_VALIDATION.md](W2_B4_R6_FINAL_VALIDATION.md) |
| W2-B5 · Graceful shutdown y admission control | Completado en laboratorio | [W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md](W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md) |
| W2-B6 · Cuota centralizada WhatsApp | Completado en laboratorio | [W2_B6_WHATSAPP_QUOTA_VALIDATION.md](W2_B6_WHATSAPP_QUOTA_VALIDATION.md) |
| W2-B7/B8 · Scheduled execution, reconciliación y cierre | Completado local/versionado | [W2_FINAL_VALIDATION.md](W2_FINAL_VALIDATION.md), [W2_RELEASE_READINESS.md](W2_RELEASE_READINESS.md) |
| W3.0/W3.1 · Auditoría de wiring y política central de activación | Completado local/versionado | [W3_WIRING_AUDIT.md](W3_WIRING_AUDIT.md), [W3_ACTIVATION_MATRIX.md](W3_ACTIVATION_MATRIX.md), [W3_VALIDATION.md](W3_VALIDATION.md) |
| W3.2 · Coordinación de inicialización y ciclo de vida | Completado local/versionado | [W3_LIFECYCLE_COORDINATION.md](W3_LIFECYCLE_COORDINATION.md), [W3_LIFECYCLE_VALIDATION.md](W3_LIFECYCLE_VALIDATION.md) |
| W3.3 · Adaptadores por ID y dispatch post-commit | Completado local/versionado | [W3_EXECUTION_ADAPTERS.md](W3_EXECUTION_ADAPTERS.md), [W3_POST_COMMIT_DISPATCH.md](W3_POST_COMMIT_DISPATCH.md), [W3_ADAPTER_VALIDATION.md](W3_ADAPTER_VALIDATION.md) |
| W3.4 · Reconciliación, paginación y recuperación | Completado local/versionado; keyset corregido en W3.5-F | [W3_RECONCILIATION_DESIGN.md](W3_RECONCILIATION_DESIGN.md), [W3_RECONCILIATION_VALIDATION.md](W3_RECONCILIATION_VALIDATION.md), [W3_RECONCILIATION_BENCHMARK.md](W3_RECONCILIATION_BENCHMARK.md) |
| **W3.5 · Validación integral con procesos reales, Docker, PostgreSQL 16, Pub/Sub y fault injection** | **COMPLETADO en alcance local/versionado** | [W3_VALIDATION.md](W3_VALIDATION.md), [W3_RUNTIME_VALIDATION.md](W3_RUNTIME_VALIDATION.md), [W3_DOCKER_SMOKE_VALIDATION.md](W3_DOCKER_SMOKE_VALIDATION.md), [W3_CONCURRENCY_VALIDATION.md](W3_CONCURRENCY_VALIDATION.md), [W3_RUNTIME_BENCHMARK.md](W3_RUNTIME_BENCHMARK.md) |
| **W3.6 · Revisión independiente, cierre técnico y checkpoint Git** | **COMPLETADO en alcance local/versionado** | [W3_FINAL_VALIDATION.md](W3_FINAL_VALIDATION.md), [W3_RELEASE_READINESS.md](W3_RELEASE_READINESS.md) |

## Reconciliación W3.5

- **Laboratorio aislado:** proyecto Compose `nexo-w35-9f3a-lab`, PostgreSQL 16 en `127.0.0.1:25432`, Pub/Sub en `127.0.0.1:28680`, bases propias y credenciales sintéticas. No se reutilizaron `localhost:5432` ni `localhost:8680`. Retirado al cierre con inventario final en `/tmp/opencode/w35lab/inventory-final.txt`; el stack habitual `nexo-comercial-dev-*` y el contenedor preexistente `nexo-pg` quedaron intactos.
- **Docker/Make:** smoke completo en copia aislada con imágenes reales, migraciones (68), reinicios, persistencia, seeders y limpieza. Se confirmó que `make dev-up-first` no ejecuta seeders; los seeders se corren con `make dev-db-seed` / `dev-db-reset-seed`. Sin cambios a Compose versionado, Make, `.env` de origen, migraciones, schema ni seeders de producción.
- **Activación y lifecycle:** topología efectiva verificada con procesos reales (worker autónomo, worker + relay dedicado, API, relay incompatible fail-fast, worker `cloud_tasks` simulado localmente). Señales tempranas capturadas antes de `prisma.connect()`, `/ready` y `/tasks/*` con admission gate, drenado de operaciones activas y timeout con salida 1.
- **Media post-commit:** `MessageService.sendMedia` (y `sendLegacyMedia` por delegación) despachan el attachment por ID después del commit cuando hay dispatcher; fallo de dispatch queda registrado y recuperable por reconciliador. `persistMessageWithOutbox` conserva la estrategia reconciliador-only.
- **Defecto corregido en W3.5-F:** el reconciliador usaba `cursor: { id }, skip: 1`, que podía omitir filas elegibles si el cursor cambiaba de estado durante el dispatch. Se reemplazó por keyset real `id > cursor` en todos los tipos y por tupla keyset `(ready_at, phone, tenant_id, generation)` en batch windows, sin `OFFSET`.
- **Fault injection real:** trabajo durable no desaparece, efectos inciertos no se reenvían automáticamente, escrituras tardías rechazadas, filas terminales no se reejecutan, trabajo elegible se redescubre y aislamiento multi-tenant preservado. Se documentan dos límites observados: respuesta 500 `processing_failed` en duplicado concurrente de `/tasks/process-outbox` (sin duplicar efecto) y timeout de apagado del relay con Pub/Sub caído (código 1), con recuperación durable posterior.
- **Benchmark real:** mediana principal 782 SQL/min (worker solo), 1.266 (worker + relay con embebido activo, diagnóstico) y 1.146 (worker + relay con embebido desactivado). Reconciliador vacío 581 SQL/min y multi-tenant 1.921 SQL/min; media inmediata 31 ms y recuperación 19 ms. No se declara mejora ni extrapolación a producción.
- **Gates finales:** Prisma validate/generate/migrate status OK (68 migraciones); backend typecheck/typecheck:test/lint (0 errores, 1 warning preexistente)/build OK; unit backend 204 suites/1.992 tests; PostgreSQL 17 suites/110 tests; frontend typecheck/lint/format:check/build OK y 111 archivos/675 tests; Compose config dev/QA/prod OK; `git diff --check` OK. Total combinado: **2.777 tests**, 0 fallos, 0 omitidos.
- **Límites:** no se ejecutó validación real en GCP (IAM, Scheduler, Cloud Tasks, Cloud Run, gracia, Cloud SQL) ni se llamó a proveedores reales; no se declara producción lista. La anomalía de apagado del relay bajo Pub/Sub caído y la falta de fairidad estricta por tenant quedan documentadas como riesgos residuales.

## Histórico W3.1–W3.4

- W3.1 centralizó la activación en `backend/src/config/activation-policy.ts` (`resolveActivationPlan`) y eliminó alias sin consumidores.
- W3.2 añadió `backend/src/utils/early-signal-capture.ts` y alineó entrypoints con `ProcessLifecycle`.
- W3.3 auditó adaptadores por ID (export, bulk, media, inbox, outbox, realtime, campaña) y documentó dispatch post-commit.
- W3.4 implementó dispatch post-commit de media en `sendMedia`, amplió pruebas PostgreSQL y documentó reconciliación/benchmark; W3.5 corrigió el keyset y completó la validación real.

## Próxima acción

W3 cerrado en alcance local/versionado. Solicitar autorización explícita para **W4** (Coste/señal/métricas). No avanzar automáticamente ni ejecutar acciones de despliegue, merge o push. Ver `W3_RELEASE_READINESS.md` y la sección W3.6-G para el alcance original de W4.
