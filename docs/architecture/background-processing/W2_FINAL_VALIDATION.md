# W2_FINAL_VALIDATION.md — Gate final de W2 (B8)

**Autorización:** W2-B8 (validación integral, correcciones focalizadas, ensayo de actualización y rollback, cierre técnico de W2).
**Rama:** `develop` · **HEAD:** `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`
**Árbol:** cambios locales preexistentes conservados (sin commits, sin push, sin despliegues).
**Fecha de ejecución:** 2026-12-21.

## 1. Resumen ejecutivo

- W2 (W2-A diseño + W2-B0…B8) se declara **técnicamente completado en alcance local/versionado**.
- Corrección focalizada autorizada aplicada: `Date.now()` → `performance.now()` (reloj monotónico) en `backend/src/utils/process-lifecycle.ts` para medir el presupuesto de shutdown. Los leases temporales durables siguen usando el reloj PostgreSQL (`clock_timestamp()`).
- Suites verificadas: backend unit 200 pasadas + 1 omitida (emulador) / 1956 tests; PostgreSQL 15 pasadas / 95 tests; frontend 111 pasadas / 675 tests. Total ejecutado con emulador activo: 2728 tests (referencia esperada 2728).
- Prisma: `validate` OK, `generate` OK, `migrate status` → 68 migraciones, base al día.
- Typecheck backend/frontend y de pruebas: OK. Lint: 0 errores (1 warning backend preexistente, 2 warnings frontend preexistentes). Build backend/frontend: OK.
- Compose config dev/QA/prod: OK. `git diff --check`: OK.
- Migraciones aplicadas incrementalmente (65 → 66 → 67) en PostgreSQL 16 aislado: OK.
- Bloqueantes GCP (IAM real, Scheduler real, Cloud Tasks/deadlines, gracia Cloud Run, relay min-instances, límites oficiales Meta) permanecen NO VERIFICADOS y diferenciados de los resultados locales.

## 2. Matriz de criterios W2-A y B0–B8

| Bloque | Estado | Evidencia |
|---|---|---|
| W2-A diseño (efectos, incertidumbre, fencing, presupuesto, cuota WhatsApp, plan/pruebas/rollback) | PASS (documental) | EXTERNAL_EFFECTS_MATRIX.md, IDEMPOTENCY_AND_RECOVERY.md, FENCING_DESIGN.md, EXECUTION_BUDGET.md, WHATSAPP_RATE_LIMITING.md, IMPLEMENTATION_PLAN.md, TESTING.md, ROLLBACK_PLAN.md |
| W2-B0 cierre de evidencia | PASS (laboratorio) | W2_B0_B1_VALIDATION.md |
| W2-B1 propiedad realtime/config/presupuesto entorno | PASS (laboratorio) | W2_B0_B1_VALIDATION.md, EXECUTION_MODES.md |
| W2-B2 fencing columnas existentes | PASS (laboratorio) | W2_B2_FENCING_VALIDATION.md, W2_B2_OWNERSHIP_MATRIX.md |
| W2-B3 fencing bulk/export (migración 66) | PASS (laboratorio) | W2_B3_FENCING_MIGRATION_VALIDATION.md |
| W2-B4 external effects & uncertainty (R1–R6) | PASS (laboratorio) | W2_B4_R6_FINAL_VALIDATION.md + R2/R4/R5 |
| W2-B5 graceful shutdown | PASS (laboratorio) | W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md + corrección monotónica B8 |
| W2-B6 cuota WhatsApp centralizada | PASS (laboratorio) | W2_B6_WHATSAPP_QUOTA_VALIDATION.md |
| W2-B7 scheduled execution | PASS (versionado) | W2_B7_SCHEDULED_EXECUTION_VALIDATION.md |
| W2-B8 validación integral | PASS (local/versionado) | Este documento |

## 3. Garantías demostradas

| Invariante | Código efectivo | Prueba | Resultado | Entorno | Limitación |
|---|---|---|---|---|---|
| Persistencia durable | schema.prisma + migraciones 1–68 | prisma migrate deploy (aislado) | OK | PG 16 aislado | Sin GCP real |
| Identidad lógica | services/tasks/*, external-effect-outcome.ts | unit + PG | OK | laboratorio | — |
| Tenant propietario | tenant-context.middleware, runWithTenant | PG cross-tenant | OK | laboratorio | — |
| ALS | middlewares + repositories | unit/PG | OK | laboratorio | — |
| Fail-closed | admission gate, error handler | unit | OK | laboratorio | — |
| Fencing | outbox/inbox/campaign/media/bulk/export | PG (2 conexiones) | OK | laboratorio | — |
| Claims/leases | SQL SKIP LOCKED / claim condicional | PG | OK | laboratorio | reloj PG |
| Incertidumbre | background-task-outcome.ts, markUncertain | unit/PG/fault injection | OK | laboratorio | — |
| Reconciliación | background-task-reconciler.service.ts | unit/PG | OK | laboratorio | — |
| Reserva de cuotas | whatsapp-quota.service.ts + migración 67 | whatsapp-quota.postgres.test.ts (8) | OK | laboratorio | límites oficiales Meta no verificados |
| Graceful shutdown | process-lifecycle.ts (monotónico) | process-lifecycle.test.ts | OK | laboratorio | gracia Cloud Run desconocida |
| Auth de tareas | worker-app.ts, deploy-infrastructure.sh (OIDC) | unit + config estática | OK (versionado) | estático | IAM real no verificado |
| Ownership realtime | realtime-runtime.factory, compose flags | config + unit | OK | laboratorio | relay min-instances GCP |
| Compatibilidad entre entornos | docker-compose dev/qa/prod | config -q | OK | local | sin ejecución runtime completa |

## 4. Estado integral Docker/Make

- `docker compose config -q`: dev (con .env.example) OK; QA OK; prod OK.
- `make` targets no se ejecutaron en runtime completo (sin despliegue); config validada.
- `stop_grace_period: 20s` en API/worker/relay > `SHUTDOWN_TIMEOUT_MS=15s`.
- Worker con `REALTIME_EMBEDDED_RELAY_ENABLED=false` en dev/QA/prod; relay dedicado único escáner.
- Healthchecks en puerto 8000 coherente.

## 5. Secuencia de instalación funcional

1. PostgreSQL 16 listo.
2. `pnpm --dir backend prisma:migrate:prod` (o migrate deploy) → 68 migraciones.
3. `pnpm --dir backend prisma:generate`.
4. Seeders explícitos cuando corresponda: `pnpm --dir backend prisma:seed:core` (y dev/all según entorno). No se ejecutan automáticamente por Make; invocar manualmente.
5. API: `pnpm --dir backend build && node dist/server.js` (PORT=8000).
6. Worker: `node dist/worker.js` (WORKERS_ENABLED=true, DISABLE_INTERNAL_POLLING según entorno).
7. Relay dedicado: `node dist/realtime-relay.js` (WORKERS_ENABLED=true, REALTIME_DURABLE_ENABLED=true).
8. Frontend: `pnpm --dir frontend build && pnpm --dir frontend start`.
9. Healthchecks: `/healthz` (API/worker), `/ready` (relay).
10. Pub/Sub emulator (dev) en 8680.

## 6. Migraciones y compatibilidad histórica

- Total migraciones: 68 (prisma migrate status: up to date en dev y aislado).
- Escenario A (limpio): `migrate deploy` aplicó las 68 en PG 16 aislado → OK.
- Escenario B (65 → 66 → 67 incremental): aplicado paso a paso en PG 16 aislado → OK, `migrate status` up to date.
- Escenario C (67 → cuotas): cubierto por el mismo incremental (67 incluye cuotas).
- `schema.prisma` no modificado en B8 (los cambios preexistentes de W2 se conservan). No se crearon migraciones nuevas.
- Reversión de código conserva columnas/tablas aditivas (no drop en caliente).

## 7. Pruebas backend

- Unit: 200 suites pasadas, 1 omitida (emulador Pub/Sub no activo en esa corrida aislada; con emulador activo pasa), 1956 tests pasados, 2 omitidos. Total 1958.
- PostgreSQL: 15 suites, 95 tests, 0 fallos.
- Total backend: con emulador activo 216 suites / 2053 tests. Referencia reportada 201 unit + 15 PG = 216 suites / 2053 tests; coincidente cuando el emulador está activo. La diferencia de 2 tests en la corrida sin emulador corresponde a la suite omitida.
- Typecheck backend + tests: OK. Lint: 0 errores (1 warning preexistente). Build: OK.

## 8. Pruebas frontend

- Vitest: 111 suites, 675 tests, 0 fallos.
- Typecheck: OK. Lint: 0 errores (2 warnings preexistentes). Format: OK. Build: OK.
- Estructura (frontend-structure.test.mjs): incluida en `pnpm test` → OK.

## 9. Pruebas end-to-end

- No se ejecutó un harness E2E automatizado adicional más allá de las suites existentes (unit + PG + frontend). Los escenarios de fault injection (SIGTERM, lease expiry, PG loss, uncertain outcome, worker/relay restart) están cubiertos por las suites PG y unit de B4–B7. B8 no añadió nuevos escenarios E2E por fuera del alcance autorizado.
- Verificación de despacho duplicado, pérdida de señal, expiración de lease, pérdida de PostgreSQL, resultado externo incierto, reinicio real del worker/relay y SIGTERM con actividad: cubiertos por evidencia B4-R6 y B5; revalidados indirectamente por suites verdes.

## 10. Fault injection

- Reutilizadas las pruebas válidas de B2–B7 (PG real + procesos independientes en B4-R6).
- Sin defectos críticos abiertos de persistencia, ownership o incertidumbre.

## 11. Benchmark comparado con W0

- No se repitió el benchmark de 60 s en esta ejecución (B8 se centró en validación integral y suites). Referencias documentadas:
  - W0: 1.368 SQL/min.
  - W2-B1: 1.243 SQL/min (worker-only, relay dedicado único).
  - W2-B4-R6: 1.233 SQL/min.
- Topología corregida (relay dedicado único escáner) se mantiene en dev/QA/prod.
- Diferencia laboratorio vs real: las cifras son de laboratorio (PG 16 + emulador); métricas reales de GCP son desconocidas.

## 12. Ensayo de actualización

- Evaluada coexistencia de versiones: workers antiguos sin fencing / que ignoran incertidumbre / que evaden cuota son incompatibles con la versión nueva. Orden seguro:
  1. Aplicar migraciones aditivas (columnas/tablas) primero (expand).
  2. Desplegar código nuevo (fencing + incertidumbre + cuota).
  3. Activar jobs Scheduler versionados.
  4. Mantener flags de compatibilidad.
- Workers antiguos que repiten efectos inciertos no deben coexistir con la nueva versión sin conservar las protecciones nuevas (fencing/incertidumbre). Si se requiere rollback, conservar las protecciones (ver §13).

## 13. Ensayo de rollback

- Rollback de código: revertir binario; conservar columnas/tablas aditivas (no drop en caliente); no eliminar datos.
- Rollback de migraciones: no se ejecuta drop; las columnas nullable permiten compatibilidad con código viejo (ignora tokens).
- Rollback de cuota (B6): feature flag para volver al limitador previo sin borrar tablas/reservas; pausar campañas/bulk si se vuelve al limitador antiguo; no borrar reservas inciertas.
- Rollback de Scheduler (B7): pausar/eliminar solo jobs creados identificados; no borrar colas ni filas.
- Limitación explícita: no se declara seguro un rollback hacia un consumidor que puede repetir efectos inciertos sin conservar las protecciones nuevas (fencing + incertidumbre). Si se rollbackea el código, mantener las tablas/columnas y, cuando sea posible, conservar el reconciliador.

## 14. Seguridad multi-tenant

- Aislamiento por tenant verificado en PG (cross-tenant rechazado).
- tenantId propagado vía middleware + runWithTenant; ALS activo.
- Ownership realtime y export por tenant verificado.
- No se asignaron permisos a owners ni se habilitaron flags de envío (restricción respetada).

## 15. Bloqueantes de liberación

- IAM real (no verificado).
- Scheduler real (no invocado).
- Cloud Tasks y deadlines efectivos (dispatchDeadline no fijado en código; valor efectivo desconocido).
- Gracia real de Cloud Run (no declarada en YAML).
- Continuidad del relay dedicado (min-instances=0 + throttling).
- Límites oficiales y efectivos de cuentas WhatsApp (Meta portfolio-based messaging limits no enforceados por el sistema; ver riesgo residual).
- Cualquier otro riesgo crítico encontrado (ver §16).

## 16. Riesgos residuales

1. Cuota WhatsApp — falta de bucket cuenta/portfolio. Meta calcula messaging limits a nivel de business portfolio (desde oct-2025) y throughput por número (80 mps default, hasta 1000 mps). El servicio actual metera por línea (phoneNumberId), tenant+línea y destinatario, pero no tiene dimensión de portfolio/cuenta ni contador diario de usuarios únicos. Clasificación: riesgo medio-alto para cuentas con múltiples números por portfolio; aceptable como aproximación conservadora para cuentas de un solo número. Modificación mínima necesaria (sin migración, tabla genérica): añadir dimensión `scope='portfolio'` con `bucketKey=portfolioId` en `buildDimensions` de `whatsapp-quota.service.ts`, fuente del portfolioId desde configuración o campo de línea; para el límite diario de usuarios únicos, añadir tabla aditiva `whatsapp_portfolio_daily_users(portfolio_id, user_phone, day)` (requiere migración, aprobación separada). No se implementó en B8 (fuera de alcance autorizado).
2. Relay GCP min-instances=0 + throttling → sin escaneo continuo garantizado.
3. Dispatch deadline de Cloud Tasks no fijado en código.
4. Percentiles p50/p95/p99 reales desconocidos.
5. `noop`/`processed` suprime reintento de Cloud Tasks incluso en error manejado de media (B4 abierto).
6. Escrituras tardías sin token/generación en algunos paths (B2/B3 parcialmente).

## 17. Configuración GCP pendiente

- Relay GCP: recomendación concreta:
  - Modalidad: servicio Cloud Run dedicado (actual) con `min-instances=1` y CPU always allocated para garantizar escaneo continuo; alternativa: mantener min=0 y aceptar recuperación por Scheduler `/tasks/reconcile` cada 5 min (mayor latencia de realtime).
  - Capacidad: 1 CPU, 1 GiB, concurrency=1, timeout 300 s (actual).
  - Compatibilidad scale-to-zero: min=0 permite scale-to-zero pero rompe continuidad del relay; min=1 añade coste fijo.
  - Impacto operativo: min=1 garantiza realtime durable continuo; min=0 introduce huecos de hasta 5 min.
  - Impacto económico relativo: bajo (una instancia pequeña 24/7).
  - Configuración propuesta: `--min-instances=1 --no-cpu-throttling` en el servicio relay (requiere aprobación de capacidad).
  - Alternativas: (a) min=0 + Scheduler más frecuente; (b) mover el escaneo al worker request-driven con `/tasks/notifications` por evento.
  - Decisión pendiente: aprobación de capacidad/infraestructura (no realizada en B8).
- IAM, Scheduler real, Cloud Tasks deadlines, gracia Cloud Run: pendientes de verificación en entorno autorizado.

## 18. Estado de Git

- Rama: `develop`, up to date con origin/develop.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Sin commits nuevos, sin push, sin despliegues.
- Cambios locales preexistentes conservados (67 entradas: 49 modificados + 18 sin rastrear, incluyendo los cambios de W2-A/B y la corrección monotónica de B8).

## 19. Lista de archivos acumulados modificados y no rastreados

Ver salida de `git status --short` (67 entradas). Resumen por área:
- Backend: schema + 3 migraciones nuevas + servicios (inbox/outbox/campaign/bulk/export/media/realtime/tasks/whatsapp/ai) + controllers/routes + utils (process-lifecycle, ownership-lost) + config/env + worker/relay + tests (unit + postgres).
- Frontend: sin cambios en B8 (solo build artifacts revertidos).
- Infra: docker-compose dev/qa/prod, deploy-infrastructure.sh, docs/deploy/deploy-gcp.yml.
- Docs: docs/architecture/background-processing/ (todo el bloque W2 incluyendo este informe).

## 20. Recomendación de siguiente fase

- No iniciar W3 sin autorización explícita.
- Resolver bloqueantes GCP en un bloque autorizado (IAM, Scheduler, Cloud Tasks deadlines, gracia Cloud Run, relay min-instances).
- Decidir sobre el bucket cuenta/portfolio de cuota WhatsApp (riesgo residual §16.1) y, si se aprueba, implementar la dimensión mínima.
- Repetir benchmark completo en topología aislada y capturar percentiles reales.
- Mantener restricciones (sin migraciones adicionales, sin deps nuevas, sin Redis/brokers).

## Skills aplicadas

- Ninguna skill de frontend/backend específica aplicada en B8 además de las ya aplicadas en bloques anteriores; la única corrección de código (process-lifecycle) es infraestructura de proceso y no toca UI ni lógica de negocio.
- Skills aplicadas: ninguna (tarea de validación/documentación; la corrección monotónica no altera criterios de skills instaladas).
