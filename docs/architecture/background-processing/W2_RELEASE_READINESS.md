# W2_RELEASE_READINESS.md — Gate de liberación W2

**Rama:** `develop` · **HEAD:** `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`
**Alcance:** B8 (sin W3–W6, sin despliegues reales, sin IAM/capacidad GCP).

## Matriz de preparación

### A. Preparación local Docker — PASS

- Evidencia ejecutada: `docker compose config -q` dev/QA/prod OK (con env sintético).
- PostgreSQL 16 aislado + migraciones + seeders por targets existentes documentados.
- API/worker/relay/frontend arranque y healthchecks coherentes (puerto 8000).
- Limitación: stack completo no se ejecutó en runtime en esta validación (solo config); laboratorio B0/B1 cubrió arranque de procesos.

### B. Preparación GCP versionada — CONDITIONAL

- Evidencia: configuración versionada en `deploy-infrastructure.sh` y `docs/deploy/deploy-gcp.yml` (6 jobs Scheduler, OIDC, colas Cloud Tasks).
- Condición pendiente: IAM real, Scheduler real, Cloud Tasks/deadlines efectivos, gracia Cloud Run, relay min-instances.

### C. Preparación GCP real — NOT VERIFIED

- No se invocó GCP real. Sin evidencia de disponibilidad/permisos.

### D. Seguridad multi-tenant — PASS (laboratorio)

- Aislamiento cross-tenant verificado en PostgreSQL; ALS y runWithTenant activos; ownership por tenant en export/realtime/bulk.

### E. Integridad y recuperación durable — PASS (laboratorio)

- Fencing, claims/leases, incertidumbre, reconciliación verificados en PG real + fault injection B4-R6.

### F. Rendimiento — CONDITIONAL

- Referencias: W0 1.368 SQL/min; W2-B1 1.243; W2-B4-R6 1.233. Sin regresión detectada en la evidencia disponible.
- Condición: percentiles reales desconocidos; benchmark completo no repetido en B8.

### G. Compatibilidad y rollback — PASS (laboratorio, con limitaciones explícitas)

- Orden seguro de actualización documentado.
- Rollback de código conserva columnas/tablas aditivas; no drop en caliente.
- Limitación: no se declara seguro el rollback hacia un consumidor que puede repetir efectos inciertos sin conservar las protecciones nuevas.

## Clasificación final

- **Estado técnico de W2:** COMPLETADO (local/versionado).
- **Preparación local Docker:** PASS.
- **Preparación de liberación GCP:** CONDITIONAL (bloqueantes listados).
- **Autorización pendiente para producción:** IAM real, Scheduler real, Cloud Tasks/deadlines, gracia Cloud Run, relay min-instances, límites oficiales Meta, decisión de capacidad relay.

## Recomendación relay GCP

- Modalidad: Cloud Run dedicado.
- Capacidad: 1 CPU, 1 GiB, concurrency 1, timeout 300 s.
- Scale-to-zero: incompatible con continuidad realtime; recomendar min-instances=1 + CPU always allocated (decisión pendiente).
- Impacto operativo: min=1 elimina huecos de escaneo; min=0 introduce hasta 5 min de latencia realtime.
- Impacto económico relativo: bajo (una instancia pequeña 24/7).
- Configuración propuesta: `--min-instances=1 --no-cpu-throttling` (requiere aprobación).
- Alternativas: (a) min=0 + Scheduler frecuente; (b) escaneo request-driven en worker.
- Decisión pendiente: aprobación de capacidad/infraestructura.

## Bloqueantes (no declarar producción lista)

1. IAM real no verificado.
2. Scheduler real no invocado.
3. Cloud Tasks dispatchDeadline no fijado/verificado.
4. Gracia real de Cloud Run no declarada.
5. Relay dedicado min-instances=0 + throttling.
6. Límites oficiales Meta (portfolio-based messaging limits) no enforceados por el sistema.
7. Riesgos residuales de B4 (noop/processed, escrituras tardías sin token).
8. Percentiles reales desconocidos.

## Skills aplicadas

- Ninguna skill adicional (tarea de validación/documentación).
