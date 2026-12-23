# W5 — Preparación de liberación

**Estado:** Preparación local/versionada. No autoriza producción.
**Rama:** `develop`.

## 1. Cierre técnico local

Completado. Evidencia en `W5_FINAL_VALIDATION.md`. 2793 tests (0 fallos, 0 omitidos con emulador).

## 2. Preparación Docker

- Compose config dev/QA/prod: OK.
- Smoke Docker aislado W5.3: OK (reutilizable).
- Sin cambios a Compose versionado, Make, .env, migraciones ni seeders.

## 3. Preparación GCP (solo lectura / pendiente)

Pendiente de autorización independiente:
- Scheduler para `/tasks/cron/cleanup-rate-limits`.
- Relay min-instances y throttling.
- Gracia Cloud Run.
- IAM y autenticación interna.
- Cloud Tasks dispatchDeadline.
- Cloud SQL.
- Límites efectivos Meta.
- Bucket cuenta/portfolio.

No se modificó infraestructura real.

## 4. Autorización de producción

No autorizada. W5 cerrado en alcance local/versionado no implica producción lista.

## 5. Próxima autorización requerida

Autorización exclusiva para W6 (integración/despliegue) tras superar el gate de cierre técnico.
