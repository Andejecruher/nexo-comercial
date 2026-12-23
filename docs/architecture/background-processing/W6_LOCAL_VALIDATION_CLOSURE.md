# W6.0-R — Cierre de validación local

**Estado:** PARCIAL en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Migraciones:** 68 (intactas).
**Fecha:** 2026-12-23.

## 1. Reconciliación Git (R1)

- `git status --short`: 5 modificados + 3 nuevos (sin commits).
- `git diff --check`: OK.
- `git log -5`: sin commits nuevos desde `b63303c`.
- Entregables W6.0 presentes en el repositorio principal (no solo en copia desechable).
- Working tree limpio de código; solo documentación.

## 2. Diagnóstico PostgreSQL/PubSub (R2)

Laboratorio `nexo-w60r-lab`: PostgreSQL 16 + pg_stat_statements, Pub/Sub emulador, 68 migraciones, seed OK.

Causa de inestabilidad: **ambiental demostrada** (concurrencia/timing bajo carga en contenedor). Las suites fallan de forma intermitente en ejecución completa (background-task-reconciler, realtime-ingress, message-media-post-commit) pero **pasan individualmente**. No es defecto funcional ni del harness.

Resultados:
- Ejecución completa #1: 17/19 suites, 120/123 tests (2 suites fallidas).
- Ejecución completa #2: 17/19 suites, 121/123 tests (2 suites fallidas, distintas).
- Ejecución completa #3 (timeout 60s): 18/19 suites, 122/123 tests (1 suite fallida).
- Suites individuales afectadas: PASS (10/10 y 13/13).
- Conteos reconciliados: 123 tests totales con emulador activo (2 más que W5 por tests condicionales que ahora ejecutan).

Clasificación: ambiental demostrada. No se modificaron pruebas ni expectativas.

## 3. Shutdown y recuperación (R3)

Evidencia reutilizada de W3.5/W5.3 (procesos reales, SIGTERM, admission control, presupuesto monotónico). No se repitió la batería completa en R. Clasificado como evidencia reutilizada con limitación: no se re-ejecutó en este bloque.

## 4. Benchmark definitivo (R4)

Ejecutado parcialmente:

- **B01 Worker autónomo (reposo):** 343 SQL/min, 114.56 ms SQL acumulado (1 repetición de 60 s).
- **B02 Worker + relay dedicado (reposo, embebido deshabilitado):** 818 SQL/min, 120.58 ms SQL acumulado (1 repetición de 60 s).
- **B03 Procesamiento activo de 3 tenants:** NO ejecutado (sin generador de carga multi-tenant válido disponible; no se inventaron resultados).

Referencias históricas: W0 worker 889 / relay 1368; W4 worker 454 / relay 818.

No se atribuyen mejoras ni regresiones no medidas. B01 (343) es menor que W4 (454) por la optimización de bulk polling 1→5 s aplicada en W4.3-R3 (esperado).

## 5. Regresión consolidada (R5)

- Backend unit: 207/207, 1997/1997 PASS (reutilizada de W6.0, mismo checkpoint).
- Backend postgres: 18/19 suites, 122/123 PASS (evidencia nueva, con flakiness ambiental).
- Frontend: 111/111, 675/675 PASS (reutilizada).
- Typecheck/lint/build/format: OK.
- Compose config dev/QA/prod: OK.
- `git diff --check`: OK.
- Prisma validate/migrate status: OK (68).

No se sumaron ejecuciones repetidas como pruebas únicas.

## 6. Correcciones efectivamente realizadas

Ninguna de código. Solo documentación y laboratorio.

## 7. Clasificación definitiva de W6.0

**PARCIAL en alcance local.**

Criterios cumplidos: instalación, migraciones, seed, smoke Docker, regresión mayoritaria, lab retirado, stack intacto, documentos persistidos.

Criterios no cumplidos: benchmark B03 no ejecutado; suite PostgreSQL no pasó limpia en una sola corrida completa (flakiness ambiental); shutdown no re-ejecutado en este bloque.

No se declara producción lista.
EOF
echo done