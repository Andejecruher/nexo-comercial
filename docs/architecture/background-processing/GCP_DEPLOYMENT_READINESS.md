# Preparación de despliegue GCP — Checklist diferido

**Estado:** DIFERIDO POR DECISIÓN DEL PROYECTO. No cancelado.
**Rama:** `develop` · **HEAD:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Migraciones:** 68.

Este documento consolida los pendientes de despliegue futuro. Ningún punto se resuelve ahora. Cada punto se clasifica según su estado actual.

## Clasificación

- **VL** = Verificado localmente.
- **VC** = Verificado en configuración versionada.
- **PR** = Pendiente de verificación real.
- **PI** = Pendiente de implementación.
- **DN** = Requiere decisión de negocio.

## 1. Proyecto GCP y región autorizados

- **Estado:** PR. No se ha identificado ni autorizado un proyecto GCP para Nexo Comercial.
- **Evidencia:** gcloud activo apunta a `voz-ciudadana-505319` (proyecto distinto). No existe configuración gcloud para Nexo Comercial.
- **Acción futura:** confirmar Project ID, región y entorno con autorización explícita.

## 2. IAM y autenticación interna

- **Estado:** PR/VC. Configuración versionada en `deploy-infrastructure.sh` y `docs/deploy/deploy-gcp.yml`.
- **Versionado:** Service accounts para invocador de Tasks/Scheduler, push de Pub/Sub, runtime de API/worker. Roles: `roles/run.invoker`, `roles/cloudtasks.enqueuer`, `roles/iam.serviceAccountUser`, `roles/pubsub.publisher`, custom role `socketioPubsubAdapter`.
- **Pendiente real:** verificar identidades efectivas, permisos, mínimo privilegio, acceso no autenticado, bindings excesivos, cuentas por defecto.

## 3. Configuración Cloud Run

- **Estado:** VC. Referencia en `docs/deploy/deploy-gcp.yml`.
- **Versionado:**
  - API: min 0, max 5, concurrency 80, timeout 3600 s, 1 CPU, 1 GiB, throttling.
  - Worker: min 0, max 5, concurrency 50, timeout 300 s, 1 CPU, 1 GiB, throttling, `DISABLE_INTERNAL_POLLING=true`.
  - Relay: min 0, max 2, concurrency 1, timeout 300 s, 1 CPU, 1 GiB, throttling.
  - Frontend: min 0, max 10, concurrency 80, timeout 300 s, 1 CPU, 512 MiB.
- **Pendiente real:** verificar revisiones efectivas, distribución de tráfico, probes, ingress, service accounts, variables.

## 4. Capacidad y continuidad del relay dedicado

- **Estado:** PR/PI. Documentado con min-instances=0 y CPU throttling (incompatible con escaneo continuo).
- **Alternativas documentadas:**
  - A. Relay dedicado permanentemente disponible (min-instances=1, CPU always allocated).
  - B. Relay activado mediante señales durables.
  - C. Otra modalidad compatible con servicios administrados.
- **Pendiente:** decisión de capacidad/costo; justificar garantías durables, latencia, recuperación, complejidad, recursos, costo, compatibilidad Docker, rollback.

## 5. Gracia de terminación de Cloud Run

- **Estado:** PR. Sin campo declarado en YAML. Gracia efectiva desconocida.
- **Versionado:** `SHUTDOWN_TIMEOUT_MS=15000` (default). Docker gracia 20 s.
- **Pendiente real:** verificar gracia soportada por la revisión usada; alinear presupuesto.

## 6. Compatibilidad con presupuesto de shutdown

- **Estado:** VL (local). Presupuesto monotónico validado en laboratorio.
- **Pendiente real:** validar en Cloud Run con gracia efectiva verificada.

## 7. Cloud Tasks dispatchDeadline

- **Estado:** PR/PI. Dispatcher no fija `dispatchDeadline`. Valor efectivo desconocido.
- **Versionado:** 4 colas (`background-tasks`, `-ai`, `-delivery`, `-documents`): 20/s, 10 simultáneas, 8 intentos, backoff 10–600 s, 5 doblajes, 3600 s reintentos.
- **Pendiente real:** verificar configuración efectiva de colas, backlog, antigüedad, identidad OIDC, worker receptor.

## 8. Concurrencia y retries de Cloud Tasks

- **Estado:** VC/PR. Valores versionados; efectivos no verificados.

## 9. Scheduler y cobertura de tareas cron

- **Estado:** VC/PR. 6 jobs versionados: `background-tasks-reconcile` (`/tasks/reconcile`, */5), `sync-media` (`/tasks/cron/sync-media`, */5), `sync-delivery-status` (`/tasks/cron/sync-delivery-status`, */5), `process-bulk-actions` (`/tasks/cron/process-bulk-actions`, */2), `cleanup-exports` (`/tasks/cron/cleanup-exports`, 0 * * * *), `reconcile-care-mode` (`/tasks/cron/reconcile-care-mode`, 0 * * * *). Deadline 300 s, OIDC con invoker SA, audience = URL base.
- **Pendiente real:** verificar existencia, estado, frecuencia, destino, método, identidad, retry, última ejecución. Identificar rutas cron sin invocador y jobs obsoletos.

## 10. Programación de cleanup-rate-limits

- **Estado:** PI/PR. Ruta `/tasks/cron/cleanup-rate-limits` implementada. Sin job de Scheduler versionado.
- **Límites:** máximo 1000 filas por invocación, cutoff 24 h, no elimina reservas WhatsApp, respeta admission control.
- **Pendiente:** crear job de Scheduler (requiere autorización) y verificar frecuencia acorde a capacidad.

## 11. Cloud SQL y presupuesto de conexiones

- **Estado:** PR/VC.
- **Versionado:** peor caso 39 conexiones (api 25 + worker 10 + relay 4) + 1 migrator = 40.
- **Pendiente real:** versión PostgreSQL, CPU/RAM, almacenamiento, conexiones, backups, PITR, disponibilidad, conectividad, límites, métricas.

## 12. Pub/Sub y observabilidad

- **Estado:** VC/PR.
- **Versionado:** 3 topics (`realtime-events`, `ai-stream`, `socketio-adapter`), 2 push subscriptions con ack deadline 60 s, ordering habilitado.
- **Pendiente real:** verificar topics, subscriptions, tipo de entrega, ack deadline, retry, dead-letter, retención, IAM, métricas de backlog.

## 13. Límites oficiales y efectivos de Meta

- **Estado:** PR/PI. Dimensiones implementadas: line, tenant_line, recipient. Bucket cuenta/portfolio no implementado.
- **Pendiente:** revisar documentación oficial de Meta para límites aplicables a la modalidad real. Determinar necesidad de bucket adicional por cuenta/portfolio, mapeo persistido entre líneas y cuenta, coordinación de reservas entre dimensiones.

## 14. Necesidad de bucket cuenta/portfolio

- **Estado:** PI. Propuesta no implementada. Requiere decisión de negocio y migración.

## 15. Validación de autorización diferida aplicable

- **Estado:** VL. Validada localmente (suspensión, revocación, permisos vigentes). Aplicable a operaciones que se pretendan habilitar en producción.

## 16. Estrategia de rollback

- **Estado:** VL. Documentada en `ROLLBACK_PLAN.md`. Procedimiento por cambio, compatibilidad de datos, checklist operativo.

## 17. Smoke posterior al despliegue

- **Estado:** PI. Checklist de verificación post-despliegue pendiente de ejecución real.

## 18. Activación comercial controlada

- **Estado:** DN. No otorgada por este bloque. Requiere autorización independiente, sin capabilities concedidas por defecto.

## Resumen de clasificación

| Punto | Clasificación |
|---|---|
| 1. Proyecto GCP y región | PR |
| 2. IAM y autenticación interna | PR/VC |
| 3. Configuración Cloud Run | VC/PR |
| 4. Capacidad y continuidad del relay | PR/PI |
| 5. Gracia de terminación | PR |
| 6. Compatibilidad shutdown | VL/PR |
| 7. Cloud Tasks dispatchDeadline | PR/PI |
| 8. Concurrencia y retries | VC/PR |
| 9. Scheduler y cobertura cron | VC/PR |
| 10. Programación cleanup-rate-limits | PI/PR |
| 11. Cloud SQL y conexiones | PR/VC |
| 12. Pub/Sub y observabilidad | VC/PR |
| 13. Límites oficiales Meta | PR/PI |
| 14. Bucket cuenta/portfolio | PI/DN |
| 15. Autorización diferida | VL |
| 16. Estrategia de rollback | VL |
| 17. Smoke post-despliegue | PI |
| 18. Activación comercial | DN |