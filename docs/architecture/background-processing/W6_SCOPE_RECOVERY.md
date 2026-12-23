# W6 — Recuperación de alcance original (propuesta, sin implementación)

**Estado:** No implementado. Recuperado de `IMPLEMENTATION_PLAN.md` y `TARGET_ARCHITECTURE.md`.
**Rama:** `develop`.

## 1. Objetivo original

Integración y despliegue: smoke Docker/seed/GCP con entorno autorizado.

## 2. Responsabilidades previstas

- Smoke Docker real con imágenes, migraciones (68), reinicios, persistencia, seeders y limpieza.
- Seeders y datos iniciales en entorno autorizado.
- Validación GCP real: IAM, Scheduler, Cloud Tasks, Cloud Run, gracia, Cloud SQL, min-instances/throttling, dispatchDeadline, límites Meta, bucket cuenta/portfolio.

## 3. Funcionalidades ya completadas (W0–W5)

- W0/W1/W1.1: inventario, hardening, rutas por ID, reconciliación, pruebas/benchmark.
- W2: fencing, incertidumbre, lifecycle, admission control, shutdown, cuota WhatsApp, reconciliación, rollback ensayado.
- W3: activación canónica, lifecycle, adaptadores por ID, dispatch post-commit, reconciliación durable, validación integral Docker/PG/Pub/Sub.
- W4: optimización SQL/intervalos/bulk; benchmark definitivo.
- W5: SaaS/tenants, suspensión, autorización diferida, fairness, mantenimiento acotado, validación integral.

## 4. Validaciones pendientes

- Laboratorio GCP real (solo lectura primero).
- Scheduler para cleanup-rate-limits.
- Relay min-instances y throttling.
- Gracia Cloud Run real.
- Cloud Tasks dispatchDeadline.
- Cloud SQL.
- Límites efectivos Meta.
- Bucket cuenta/portfolio.
- Benchmark definitivo 60 s por topología.

## 5. Dependencias W0–W5

Todas las garantías W2–W5 preservadas. W6 depende del cierre técnico W5 (completado local/versionado).

## 6. Cambios potenciales de infraestructura

- IAM (service accounts, roles).
- Cloud Scheduler (jobs cron).
- Cloud Run (min-instances, gracia, throttling).
- Cloud SQL (configuración, backups).
- Cloud Tasks (dispatchDeadline).
- Storage (bucket cuenta/portfolio).
- Compose/Make (sin cambios a Make autorizados sin aprobación).

## 7. Criterios de aceptación

- Evidencia reproducible de cada escenario (smoke Docker real, GCP real).
- Sin fallos críticos abiertos.
- Checklist de autorización para desplegar.
- No se declara producción lista hasta validación GCP real.

## 8. Riesgos

- Min-instances=0 del relay deja backlog sin escáner continuo.
- Gracia Cloud Run no verificada.
- Límites Meta no verificados documentalmente.
- Costo de nuevas comprobaciones en hot paths no cuantificado.

## 9. Estrategia de rollback

- Pausar/eliminar solo jobs creados (Scheduler).
- Revertir configuración Cloud Run (min-instances, gracia).
- Conservar migraciones y datos; no borrar reservas inciertas.
- Volver a invocación operativa autorizada.

## 10. Checklist de preparación de liberación

- [ ] Smoke Docker real (imágenes, migraciones, seeders, reinicios).
- [ ] Validación GCP solo lectura (IAM, Scheduler, Cloud Tasks, Cloud Run, Cloud SQL).
- [ ] Cambios GCP autorizados individualmente.
- [ ] Despliegue en entorno autorizado.
- [ ] Activación comercial de tenants (autorización independiente).
- [ ] Benchmark definitivo.

## 11. Subdivisión recomendada (bloques verificables)

1. W6.0 — Smoke Docker real (local/aislado).
2. W6.1 — Validación GCP solo lectura.
3. W6.2 — Cambios GCP autorizados (Scheduler, IAM, Cloud Run).
4. W6.3 — Despliegue y activación controlada.
5. W6.4 — Cierre y checkpoint.

## 12. Clasificación de tareas

- Tareas locales/versionadas: smoke Docker, seeders, documentación, tests.
- Validaciones GCP solo lectura: inventario IAM/Scheduler/Tasks/Run/SQL.
- Cambios GCP (requieren autorización independiente): IAM, Scheduler, Cloud Run config, Cloud SQL, Storage.
- Despliegue: requiere autorización explícita.
- Activación comercial de tenants: requiere autorización independiente, sin capabilities concedidas por defecto.
EOF
echo done