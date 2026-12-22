# W3_RELEASE_READINESS.md — Preparación de release W3

**Estado:** W3 COMPLETADO en alcance local/versionado. Sin push, merge ni despliegue.
**Rama:** `develop` · **Checkpoint W3:** `55d8f84d1dc2f8ac96c84719933e1fdc29474ff5`.
**Fecha:** 2026-12-22.

## 1. Resumen arquitectónico final

W3 consolidó el wiring, la activación, el ciclo de vida, los adaptadores por ID, el despacho post-commit de media y la reconciliación/paginación durables del procesamiento en segundo plano, sin cambiar esquema, dependencias ni contratos públicos:

- **Activación canónica:** `resolveActivationPlan` centraliza qué responsabilidades asume cada entrypoint (`api`, `worker`, `realtime-relay`, `scheduler`) según flags efectivos. Elimina ambigüedad de ownership y detecta duplicados/sin propietario.
- **Ciclo de vida:** `ProcessLifecycle` + `createEarlySignalCapture` cubren señales antes de conectar a PostgreSQL, admission control, drenado de operaciones activas y timeout con salida 1.
- **Adaptadores por ID:** inbox, outbox, realtime, export, bulk, media, campaña reutilizados; despacho post-commit de media opcional tras commit.
- **Reconciliación:** 8 tipos, `maxPerType`/`pageSize`, keyset real por `id` y por tupla en batch windows, sin `OFFSET`.
- **Multi-tenant:** aislamiento preservado (fencing, claims por tenant, `runWithTenant`/`runAsSystem`).

## 2. Garantías W2 conservadas

- Fencing por token/generación/lease en outbox, inbox, campaña, media, bulk, export.
- Incertidumbre persistida (`uncertain_persisted`) sin reenvío automático.
- Admission control y graceful shutdown con presupuesto.
- Cuota centralizada WhatsApp (GCRA/token bucket durable).
- Aislamiento multi-tenant en todas las escrituras.
- Reconciliación durable y recuperación de señales perdidas.
- Idempotencia por idempotency key y claim condicional.

## 3. Defectos corregidos en W3

- Reconciliador keyset: `cursor: { id }, skip: 1` → `id: { gt: cursor }` (W3.5-F).
- Batch windows: `OFFSET` → keyset por tupla `(ready_at, phone, tenant_id, generation)` (W3.5-F).
- Media post-commit: dispatcher opcional tras commit con recuperación por reconciliador (W3.4/W3.5).
- Señales tempranas capturadas antes de `prisma.connect()` (W3.2).
- Admission gate en `/ready` y `/tasks/*` (W3.2/W3.3).

## 4. Evidencia Docker runtime

- Laboratorio aislado `nexo-w35-9f3a-lab`: PG 16 (`127.0.0.1:25432`), Pub/Sub (`127.0.0.1:28680`), 68 migraciones, credenciales sintéticas; stack habitual intacto.
- Smoke completo en copia aislada con imágenes reales, migraciones, reinicios, persistencia, seeders y limpieza.
- Topología verificada: worker autónomo, worker + relay dedicado, API, relay incompatible fail-fast, worker `cloud_tasks` simulado.
- Señales tempranas, `/ready`, `/tasks/*`, admission gate, drenado de operaciones activas, timeout y SIGTERM reales validados.
- Fault injection: 7 escenarios, invariantes finales todos `true`.
- Benchmark: worker solo 782 SQL/min (mediana); worker+relay embebido activo 1.266; embebido desactivado 1.146; reconciliador vacío 581; multi-tenant 1.921; media inmediata 31 ms; recuperación 19 ms. Sin mejora ni extrapolación declarada.

## 5. Flujo Make y seeders

- `make dev-up-first` no ejecuta seeders.
- Seeders: `make dev-db-seed` / `make dev-db-reset-seed`.
- Validado en laboratorio aislado; sin cambios a Compose versionado, Make, `.env` de origen, migraciones, schema ni seeders de producción.

## 6. Resultados de pruebas

- Unitarias: 204 suites (203 pasadas + 1 omitida emulador) / 1992 tests (1990 + 2 omitidos).
- PostgreSQL: 17 suites / 110 tests (1 omitido).
- Frontend: 111 archivos / 675 tests.
- Total: 2777 pruebas, 0 fallos, 0 omisiones injustificadas.
- Compose config dev/QA/prod: OK.
- `git diff --check`: OK.

## 7. Benchmark y sus limitaciones

- Mediana principal 782 SQL/min (worker solo), 1.266 (worker + relay con embebido activo, diagnóstico), 1.146 (worker + relay con embebido desactivado).
- Reconciliador vacío 581 SQL/min; multi-tenant 1.921 SQL/min; media inmediata 31 ms; recuperación 19 ms.
- Limitaciones: proveedor WhatsApp simulado; sin GCP real; sin extrapolación a producción; sin declaración de mejora.

## 8. Riesgos residuales

- Fairness por tenant no garantizada (sesgo por orden de ID) — candidato W5.
- Duplicado concurrente de `/tasks/process-outbox` puede devolver 500 (limitación aceptable).
- Relay con Pub/Sub caído: timeout de apagado (código 1) — recuperación durable posterior.
- `/ready` del worker no verifica PostgreSQL (solo admisión) — consistente con liveness/readiness.
- Relay GCP `min-instances=0` + throttling (decisión pendiente).
- Dispatch deadline de Cloud Tasks no fijado.
- Límites oficiales Meta no enforceados por el sistema.
- Percentiles reales desconocidos.

## 9. Recuperación y rollback

- Rollback por servicio: revertir código; conservar estados durables; pausar admisión del tipo afectado y drenar antes de binario viejo.
- Checkpoint Git W2 (`441a199`) y W3 (este cierre) como puntos de recuperación.
- Sin migraciones nuevas en W3 → rollback no requiere DDL.
- Detalle: `ROLLBACK_PLAN.md`.

## 10. Bloqueantes GCP

- Sin validación real en GCP (IAM, Scheduler, Cloud Tasks, Cloud Run, gracia, Cloud SQL).
- Sin llamadas a proveedores reales (WhatsApp).
- `docs/deploy/deploy-gcp.yml` es referencia, no workflow activo.
- Relay `min-instances=0` deja backlog sin escáner continuo si no hay instancia.
- No se declara producción lista.

## 11. Punto de recuperación Git

- Rama: `develop`.
- Checkpoint W2: `441a199bc9378183ee5e6b4ba288243a96017feb`.
- HEAD pre-W3.6: `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`.
- Checkpoint W3: `55d8f84d1dc2f8ac96c84719933e1fdc29474ff5` (commit `docs(background-processing): add W3 validation and release readiness`).
- 68 migraciones intactas.
- `schema.prisma` sin cambios.

## 12. Estado de las 68 migraciones

- Verificado: 68 migraciones en `backend/prisma/migrations`, `prisma migrate status` → "68 migrations found, Database schema is up to date" (laboratorio aislado W3.6, PG 16).
- Sin migraciones nuevas en W3; `schema.prisma` sin cambios.

## 13. Autorización de producción

NO OTORGADA. COMPLETADO local/versionado no implica autorización implícita de producción. Se requiere autorización explícita independiente con validación GCP real.