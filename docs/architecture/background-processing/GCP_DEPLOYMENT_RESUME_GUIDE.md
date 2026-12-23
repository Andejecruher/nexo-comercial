# Guía de reanudación del despliegue GCP

**Propósito:** permitir retomar W6.1–W6.4 en una nueva sesión cuando el usuario decida desplegar.
**Rama de referencia:** `develop` · **Checkpoint:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Migraciones:** 68.

## 1. Prerrequisitos

- Repositorio en rama `develop`, HEAD en el checkpoint indicado.
- Acceso autorizado a un proyecto GCP de Nexo Comercial.
- Cuenta gcloud con permisos de solo lectura (mínimo privilegio) para auditoría; permisos de escritura solo para W6.2+.
- Docker y Make disponibles para smoke local.
- PostgreSQL 16 disponible para laboratorios aislados (puertos no estándar).
- Variables de entorno configuradas según `.env.example` y los de los paquetes.

## 2. Documentos de referencia

Leer en este orden antes de reanudar:

1. `AGENTS.md` (raíz del repo).
2. `docs/architecture/background-processing/PROGRESS.md`.
3. `docs/architecture/background-processing/FINAL_PROJECT_REPORT.md`.
4. `docs/architecture/background-processing/GCP_DEPLOYMENT_READINESS.md`.
5. `docs/architecture/background-processing/W6_RELEASE_GATE.md`.
6. `docs/architecture/background-processing/EXECUTION_MODES.md`.
7. `docs/architecture/background-processing/EXECUTION_BUDGET.md`.
8. `docs/architecture/background-processing/RESPONSIBILITY_MATRIX.md`.
9. `docs/architecture/background-processing/OPERATIONS_RUNBOOK.md`.
10. `docs/architecture/background-processing/ROLLBACK_PLAN.md`.
11. `docs/DEPLOYMENT_GCP.md`.
12. `docs/CLOUD_TASKS_WORKER.md`.
13. `deploy-infrastructure.sh`.
14. `docs/deploy/deploy-gcp.yml`.

## 3. Checkpoint Git

- Rama: `develop`.
- HEAD: `b63303cb6e3069c2653151a9fdae118f45e2064b`.
- Verificar: `git status --short`, `git diff --check`, `git log -1 --oneline`.
- Confirmar 68 migraciones: `ls backend/prisma/migrations | grep -c '^[0-9]'`.

## 4. Orden recomendado de ejecución

1. **W6.1 (reanudado):** Auditoría GCP solo lectura.
   - Gate de autorización: verificar gcloud, proyecto, región, cuenta. Confirmar explícitamente con el usuario.
   - Inventario efectivo (W6.1-A): Cloud Run, Tasks, Scheduler, SQL, Pub/Sub, SA, secrets, storage, observabilidad.
   - Cloud Run y activación (W6.1-B).
   - Shutdown y presupuesto (W6.1-C).
   - Cloud Tasks (W6.1-D).
   - Cloud Scheduler (W6.1-E).
   - IAM (W6.1-F).
   - Cloud SQL (W6.1-G).
   - Pub/Sub y realtime (W6.1-H).
   - WhatsApp y límites (W6.1-I).
   - Observabilidad (W6.1-J).
   - Plan de preparación (W6.1-K).
   - Entregables: `W6_GCP_INFRASTRUCTURE_AUDIT.md`, `W6_GCP_RUNTIME_MATRIX.md`, `W6_GCP_IAM_VALIDATION.md`, `W6_GCP_EXECUTION_BUDGET.md`, `W6_GCP_REMEDIATION_PLAN.md`.

2. **W6.2:** Cambios GCP autorizados individualmente (IAM, Scheduler, Cloud Run config, Cloud SQL, Storage).

3. **W6.3:** Despliegue y activación controlada.

4. **W6.4:** Cierre y checkpoint final.

## 5. Permisos mínimos de lectura (para W6.1)

- IAM: listar service accounts, roles y bindings.
- Cloud Scheduler: listar jobs y estado.
- Cloud Tasks: listar colas, tasas, concurrencia, reintentos.
- Cloud Run: describir servicios (min/max, concurrency, timeout, CPU/memoria, throttling, gracia).
- Cloud SQL: describir instancia (versión, tier, conexiones, backups, flags), sin modificar.
- Pub/Sub: listar topics/subscriptions y configuración de push.
- Secret Manager: verificar existencia (sin leer valores).
- Logs recientes (solo lectura) de API/worker/relay.

No solicitar credenciales privadas por el chat ni elevar permisos automáticamente.

## 6. Validaciones previas al despliegue

- Revalidar cambios acumulados en el repositorio desde el checkpoint.
- Revalidar versiones de dependencias.
- Revalidar condiciones de proveedores (Meta, OpenAI, etc.).
- Revalidar infraestructura efectiva.
- Smoke Docker local con imágenes reales, migraciones, reinicios, persistencia, seeders.
- Regresión integral (backend unit + postgres + frontend).

## 7. Decisiones pendientes

- Proyecto GCP y región autorizados.
- IAM y autenticación interna.
- Configuración Cloud Run (min-instances, gracia, throttling).
- Capacidad y continuidad del relay dedicado.
- Cloud Tasks dispatchDeadline.
- Concurrencia y retries de Cloud Tasks.
- Scheduler y cobertura de tareas cron.
- Programación de cleanup-rate-limits.
- Cloud SQL y presupuesto de conexiones.
- Pub/Sub y observabilidad.
- Límites oficiales y efectivos de Meta.
- Necesidad de bucket cuenta/portfolio.
- Validación de autorización diferida aplicable.
- Estrategia de rollback.
- Smoke post-despliegue.
- Activación comercial controlada.

## 8. Gates de autorización

Cada cambio en W6.2+ requiere autorización específica e individual:

1. Cambios versionados en el repositorio.
2. Cambios en infraestructura real.
3. Cambios que requieren migraciones.
4. Decisiones de negocio.
5. Despliegues de aplicaciones.
6. Activación comercial.

No agruparlos en una única autorización genérica.

## 9. Estrategia de rollback

Ver `ROLLBACK_PLAN.md`. Principios:

- Revertir código primero; conservar estado durable.
- No borrar colas, tablas ni datos.
- No reintentar efectos inciertos.
- Pausar/eliminar solo jobs creados identificados.
- Conservar migraciones y datos.

## 10. Criterios de aceptación de producción

- Evidencia reproducible de cada escenario (smoke Docker real, GCP real).
- Sin fallos críticos abiertos.
- Checklist de autorización para desplegar completado.
- Validación GCP real completada.
- Límites oficiales de Meta verificados.
- Gracia de Cloud Run verificada y compatible con presupuesto.
- Relay con continuidad garantizada o decisión documentada.
- Cloud Tasks dispatchDeadline configurado y verificado.
- Cloud SQL con capacidad suficiente.
- Observabilidad con alertas configuradas.
- Rollback ensayado.

No se declara producción lista hasta validación GCP real.