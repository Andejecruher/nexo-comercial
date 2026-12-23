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
| **W4.0 · Línea base de rendimiento, coste y atribución** | **COMPLETADO en alcance local/versionado** | [W4_BASELINE.md](W4_BASELINE.md), [W4_QUERY_COST_ANALYSIS.md](W4_QUERY_COST_ANALYSIS.md), [W4_WORKLOAD_MATRIX.md](W4_WORKLOAD_MATRIX.md), [W4_OPTIMIZATION_BACKLOG.md](W4_OPTIMIZATION_BACKLOG.md) |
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

## Avance W4.1

- **W4.1 · Optimización SQL basada en evidencia** — ejecutado. Sin cambios funcionales. Índices experimentales (6) retirados. 3 propuestas de migración pendientes. Documentos: `W4_SQL_OPTIMIZATION.md`, `W4_INDEX_EXPERIMENTS.md`, `W4_SQL_VALIDATION.md`.

## Avance W4.2

- **W4.2 · Intervalos, latencia y cuota por operación** — ejecutado. Sin cambios de defaults ni código funcional. Candidatos de intervalo presentados para autorización. Cuota por operación inventariada. Retención documentada. Documentos: `W4_POLLING_OPTIMIZATION.md`, `W4_LATENCY_TARGETS.md`, `W4_OPERATION_QUOTAS.md`, `W4_POLLING_VALIDATION.md`.
- Laboratorio aislado (postgres:16 puerto 25442, 68 migraciones) creado y retirado.

## Avance W4.3

- **W4.3 · Validación experimental bajo carga y decisión de optimizaciones** — ejecutado en alcance local/versionado. Laboratorio aislado `nexo-w43-lab` (PostgreSQL 16 `127.0.0.1:25450`, Pub/Sub `127.0.0.1:28700`, 3 tenants, 68 migraciones, `pg_stat_statements`). Stack habitual no modificado.
- Intervalos: 5 candidatos medidos individualmente + configuración combinada (3 rep × 60 s). Bulk −42 % SQL/min, combinado −52 % (783 → 374), realtime intacto.
- Índices: 3 candidatos validados con EXPLAIN ANALYZE en 10.000 filas (inbox recomendado, realtime condicionado, export recomendado). Costo de escritura marginal (preflight W4.3-R). DDL propuesto, sin migración.
- Validación integral: Prisma validate/generate/migrate status OK (68 migraciones); backend typecheck/lint (0 errores, 1 warning preexistente)/build OK; frontend typecheck/lint/format:check OK; Compose config dev/QA/prod OK; `git diff --check` OK.
- Documentos creados: `W4_MIXED_WORKLOAD_VALIDATION.md`, `W4_INTERVAL_EXPERIMENTS.md`, `W4_INDEX_FINAL_EVALUATION.md`, `W4_OPTIMIZATION_DECISION_GATE.md`, `W4_WORKLOAD_FIXTURE_RECOVERY.md`, `W4_FINAL_DECISION_VALIDATION.md`, `W4_OPTIMIZATION_COMPARISON.md`.
- W4.3-R: causa raíz de fixtures documentada (payload inválido + falta de CommunicationLine); preflight de inserción OK; carga mixta válida pendiente.
- Decisión solicitada: autorización específica para aplicar intervalos e índices seleccionados. No se aplicó nada.

## Avance W4.3-R3

- **W4.3-R3 · Implementación mínima y validación de bulk** — COMPLETADO CON OPTIMIZACIÓN. Se implementó el cambio de polling de bulk de 1 s a 5 s (constante `BULK_POLL_INTERVAL_MS`), preservando el cooldown entre lotes a 1 s (`BULK_INTERVAL_MS`). Archivo: `backend/src/services/bulk/bulk-action-worker.service.ts` (2 líneas).
- Validación: Prisma validate/generate/migrate status OK (68 migraciones); backend typecheck, typecheck:test, lint (0 errores, 1 warning preexistente), build OK; tests bulk 11/11 PASS; `git diff --check` OK.
- Documento: `W4_BULK_OPTIMIZATION_VALIDATION.md`.
- Otros intervalos e índices no modificados.

## Avance W4.4

- **W4.4 · Validación definitiva, cierre técnico y checkpoint Git** — COMPLETADO CON OPTIMIZACIÓN.
- Benchmark definitivo: worker autónomo 454 SQL/min (453,454,455), worker + relay dedicado 818 SQL/min (821,817,817). Realtime 120/480 SQL/min.
- Regresión integral: backend 204 suites/1992 tests PASS (2 skipped); frontend 111 archivos/675 tests PASS; typecheck/lint/build OK; Compose config OK; `git diff --check` OK.
- Documentos creados: `W4_FINAL_VALIDATION.md`, `W4_RELEASE_READINESS.md`.
- Optimización aplicada: bulk polling 1→5 s. Candidatos aplazados documentados.
- Checkpoint Git local autorizado.

## Avance W5.0

- **W5.0 · Auditoría SaaS, capabilities, scopes y aislamiento multi-tenant** — COMPLETADO en alcance local/versionado (solo lectura). No se implementó fairness, no se modificaron permisos, no se habilitaron capabilities, no se crearon migraciones ni se alteró infraestructura.
- Documentos creados: `W5_TENANT_ISOLATION_AUDIT.md`, `W5_CAPABILITIES_AND_SCOPES.md`, `W5_FAIRNESS_AUDIT.md`, `W5_AUTHORIZATION_MATRIX.md`, `W5_IMPLEMENTATION_PROPOSAL.md`.
- Validación: Prisma validate OK; migrate status 68/68; backend/frontend typecheck OK; bulk/tenant/cuota postgres tests PASS; `git diff --check` OK.

## Avance W5.1-A

- **W5.1-A · Validación de aislamiento, autorización y fronteras de confianza** — COMPLETADO en alcance local/versionado (auditoría + documentación; sin cambios de código).
- Documentos creados: `W5_RAW_SQL_ISOLATION_VALIDATION.md`, `W5_DEFERRED_AUTHORIZATION_VALIDATION.md`, `W5_STORAGE_AND_REALTIME_ISOLATION.md`, `W5_SECURITY_VALIDATION.md`.
- Validación: Prisma validate OK; migrate status 68/68; backend/frontend typecheck OK; `git diff --check` OK.
- Próxima acción: solicitar autorización exclusiva para W5.1-B. No avanzar automáticamente.

## Avance W5.1-B1

- **W5.1-B1 · Políticas de suspensión, autorización diferida y validación negativa** — COMPLETADO en alcance local/versionado.
- Código modificado: tenant-resolver, outbox, campaigns, bulk, exports, tool runner, bulk-scheduling test (await).
- Documentos creados: `W5_TENANT_SUSPENSION_POLICY.md`, `W5_DEFERRED_AUTHORIZATION_POLICY.md`, `W5_SECURITY_ACCEPTANCE.md`.
- Validación: typecheck, typecheck:test, lint (0 errores), build, unit 204/1992 PASS, postgres 17/109 PASS, `git diff --check` OK.
- Próxima acción: solicitar autorización exclusiva para W5.1-B2. No avanzar automáticamente.

## Avance W5.1-B2

- **W5.1-B2 · Validación de seguridad y fairness multi-tenant** — COMPLETADO en alcance local/versionado.
- B2-A: pruebas negativas S01–S20 ejecutadas con PostgreSQL real. Suspensión y reactivación validadas. Autorización diferida verificada. Nuevo test `w5-b2a-suspension.postgres.test.ts` (5 tests) + `ai-tool-runner-suspension.test.ts` (1 test).
- B2-B: escenarios F01–F10 ejecutados con tests existentes. Sesgo temporal documentado, sin starvation permanente. Decisión: conservar comportamiento actual (sin optimización).
- Documentos creados: `W5_SECURITY_ACCEPTANCE_RESULTS.md`, `W5_FAIRNESS_DESIGN.md`, `W5_FAIRNESS_VALIDATION.md`, `W5_FAIRNESS_BENCHMARK.md`.
- Validación: typecheck, typecheck:test, lint (0 errores), build, unit 206/1994 PASS, postgres 18/114 PASS, `git diff --check` OK.
- Próxima acción: solicitar autorización exclusiva para W5.2. No avanzar automáticamente.

## Avance W5.2

- **W5.2 · Retención segura, idempotencia y mantenimiento** — COMPLETADO CON IMPLEMENTACIÓN.
- Implementación: `PostgresRateLimiter.pruneAll()` con cutoff 24 h, reloj de DB, lotes acotados (1000). Integrado en worker como `cleanupRateLimits` (ruta `/tasks/cron/cleanup-rate-limits`).
- Reservas WhatsApp: no purgadas (todos los estados protegidos).
- Nuevo test: `w5-rate-limit-maintenance.postgres.test.ts` (6 tests PASS).
- Documentos creados: `W5_RETENTION_POLICY.md`, `W5_RATE_LIMIT_MAINTENANCE.md`, `W5_RESERVATION_RETENTION_ANALYSIS.md`, `W5_RETENTION_VALIDATION.md`.
- Validación: typecheck, typecheck:test, lint (0 errores), build, unit 206/1994 PASS, postgres 19/120 PASS, `git diff --check` OK.
- Próxima acción: solicitar autorización exclusiva para W5.3. No avanzar automáticamente.

## Avance W5.3

- **W5.3 · Validación integral multi-tenant y preparación de liberación** — COMPLETADO en alcance local.
- Laboratorio aislado creado y retirado (PostgreSQL 16 + Pub/Sub emulador, 68 migraciones, seed OK).
- Pruebas S11/S12/S14/S15 ejecutables añadidas/validadas.
- Suspensión, autorización diferida, fairness continua y mantenimiento validados.
- Docker smoke aislado OK; regresión integral OK.
- Documentos creados: `W5_INTEGRAL_VALIDATION.md`, `W5_RUNTIME_VALIDATION.md`, `W5_SECURITY_FINAL_GATE.md`, `W5_OPERATIONAL_BENCHMARK.md`.
- Resultados: backend 207/1997, postgres 19/121, frontend 111/675 (total 2793).
- Próxima acción: solicitar autorización exclusiva para W5.4. No avanzar automáticamente.

## Avance W5.4

- **W5.4 · Revisión independiente, cierre técnico y checkpoint Git** — COMPLETADO en alcance local/versionado.
- Revisión independiente del diff desde W4: clasificado por 13 áreas; sin dependencias nuevas, sin migraciones nuevas, schema sin cambios, sin secretos ni artefactos.
- Autorización diferida: outbox bloqueado por suspensión de tenant (sin actor persistido, limitación residual); IA write tools bloqueados por suspensión (sin revalidación por actor, limitación residual); campaigns/exports/bulk revalidan permisos vigentes.
- Mantenimiento: `prune`/`pruneAll` acotados a 1000/invocación, reloj PostgreSQL, `assertAdmissionOpen()` añadido; benchmark de 100k interpretado como múltiples invocaciones.
- Endpoint `/tasks/cron/cleanup-rate-limits`: admission control corregido; Scheduler GCP documentado como pendiente.
- Fairness: garantías demostradas conservadas; sin universalización.
- Validación final: Prisma validate/generate/migrate status OK (68); backend typecheck/typecheck:test/lint/build OK; unit 207/1997; postgres 19/121; frontend 111/675; Compose config OK; `git diff --check` OK. Total 2793.
- Documentos creados: `W5_FINAL_VALIDATION.md`, `W5_RELEASE_READINESS.md`.
- Defectos corregidos: type error en w53 test, admission control en prune, await worker.stop().
- Próxima autorización requerida: W6.

## Avance W6.0

- **W6.0 · Integración y validación local** — PARCIAL en alcance local/versionado.
- Laboratorio aislado `nexo-w60-lab` creado y retirado (PostgreSQL 16 `127.0.0.1:25460`, Pub/Sub `127.0.0.1:28690`, 68 migraciones, seed OK).
- Regresión: backend unit 207/1997 PASS; backend postgres 18/19 (122/123) con 1 suite flaky; frontend 111/675 PASS; Compose config OK; `git diff --check` OK.
- Benchmark definitivo (W6.0-F) y validación exhaustiva de recuperación/shutdown (W6.0-E) no ejecutados en este bloque.
- Documentos creados: `W6_LOCAL_INTEGRATION_VALIDATION.md`, `W6_FINAL_PERFORMANCE_BENCHMARK.md`, `W6_RELEASE_GATE.md`.
- Stack habitual intacto; laboratorio retirado.
- Próxima acción: solicitar autorización exclusiva para W6.1. No avanzar automáticamente.

## Avance W6.0-R

- **W6.0-R · Cierre de evidencias pendientes** — PARCIAL en alcance local/versionado.
- R1: reconciliación Git OK (sin commits nuevos, working tree limpio salvo docs).
- R2: fallo PostgreSQL/PubSub clasificado como ambiental demostrada (concurrencia/timing bajo carga); suites individuales PASS.
- R3: shutdown/recuperación evidencia reutilizada de W3.5/W5.3.
- R4: benchmark B01=343 SQL/min, B02=818 SQL/min (1 repetición c/u); B03 no ejecutado.
- R5: regresión consolidada sin doble contabilización.
- Documento creado: `W6_LOCAL_VALIDATION_CLOSURE.md`.
- Laboratorio `nexo-w60r-lab` retirado; stack habitual intacto.
- Próxima acción: solicitar autorización exclusiva para W6.1 solo si se supera el gate local.

## Avance W6.0-R2

- **W6.0-R2 · Cierre focalizado de pruebas y rendimiento** — COMPLETADO EN ALCANCE LOCAL.
- Bloque A: PostgreSQL completo estable en `--runInBand`: 3 corridas consecutivas 19/19, 123/123 (102–114 s); paralelo 19/19, 123/123 (31 s). Causa confirmada ambiental (contención/timing). Estrategia reproducible: `pnpm --dir backend test:postgres`. Sin cambios de código ni de configuración de Jest.
- Bloque B: benchmark definitivo B01 mediana 456 SQL/min (456, 454, 457) ×3; B02 mediana 814 SQL/min (820, 813, 814) ×3. Realtime 120 y 478 SQL/min respectivamente.
- Bloque C: B03 bulk activo — 3 tenants × 30 items = 90 items, 0 fallos, 0 backlog, 18 ticks, 12,289 s, 7,32 items/s; preflight claim+deferred auth+persistencia exitosa; latencias p50 6,808 s, p95 12,288 s, p99 12,288 s (n=91).
- Bloque D: shutdown vigente por reutilización justificada (código sin cambios desde checkpoint).
- Regresión: Prisma validate/migrate status OK (68); `git diff --check` OK. Laboratorio `nexo-w6r2-lab` retirado; stack habitual intacto.
- Clasificación: W6.0 = COMPLETADO EN ALCANCE LOCAL.

## Avance W6.1 (reconvertido)

- **W6.1 · Cierre documental y diferimiento de despliegue GCP** — COMPLETADO EN ALCANCE LOCAL/VERSIONADO.
- No se consultaron recursos GCP reales (autorización de proyecto Nexo Comercial no otorgada).
- Auditoría reconvertida a cierre documental: contraste versionado de `deploy-infrastructure.sh`, `docs/deploy/deploy-gcp.yml`, Dockerfiles, Cloud Tasks, Pub/Sub, activación, variables de entorno, IAM/Scheduler esperados.
- Documentos creados: `FINAL_PROJECT_REPORT.md`, `GCP_DEPLOYMENT_READINESS.md`, `GCP_DEPLOYMENT_RESUME_GUIDE.md`.
- Documentos actualizados: `PROGRESS.md`, `IMPLEMENTATION_PLAN.md`, `W6_RELEASE_GATE.md`, `OPERATIONS_RUNBOOK.md`, `ROLLBACK_PLAN.md`.
- W6.2, W6.3 y W6.4 quedan DIFERIDOS, no cancelados.
- Clasificación final: Background Processing = COMPLETADO EN ALCANCE LOCAL Y VERSIONADO. Docker = VALIDADO. GCP = DIFERIDO. Producción = CONDICIONAL/PENDIENTE. Autorización comercial = NO OTORGADA.
