# W6 — Gate de liberación (actualizado)

**Estado:** W6.0 COMPLETADO en alcance local/versionado. W6.1 RECONVERTIDO a cierre documental. W6.2–W6.4 DIFERIDOS.

**Actualización:** 2026-12-23 — Por decisión del proyecto, no se desplegará en GCP por el momento. W6.1 se reconvierte en cierre documental y preparación de futuro despliegue. No se consultaron recursos GCP reales.
**Rama:** `develop` · **HEAD:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Migraciones:** 68.

## 1. Criterios de aceptación

| Criterio | Estado |
|---|---|
| Instalación limpia reproducible | PASS (laboratorio aislado, 68 migraciones) |
| Migraciones y seed correctamente ejecutados | PASS |
| Smoke Docker real satisfactorio | PASS |
| Componentes disponibles y responsables únicos | PASS (relay dedicado único; worker sin relay embebido en dev) |
| Garantías W2–W5 preservadas | PASS (regresión 207/1997 unit, 19/19 postgres, 111/675 frontend) |
| Regresión integral sin fallos ni omisiones | PASS (3 corridas consecutivas 19/19, 123/123) |
| Benchmark actual registrado | PASS (B01 mediana 456 SQL/min ×3; B02 mediana 814 SQL/min ×3; B03 90 items, 0 fallos) |
| Sin defectos críticos locales sin resolver | PASS (flakiness clasificada como ambiental, no código) |
| Bloqueantes de producción identificados | PASS (ver §3) |
| Laboratorio correctamente retirado | PASS |
| Stack habitual intacto | PASS |
| Vigencia de shutdown | PASS (evidencia W3.5/W5.3/W5.4 reutilizada; código sin cambios) |

## 2. Clasificación de limitaciones residuales

### Limitación aceptada en alcance local
- Actor original no persistido en outbox (sin columna `createdBy`/`actorId`).
- Autorización por actor en herramientas IA (sin revalidación por actor).
- Fairness no universal bajo saturación sostenida (sesgo temporal documentado).
- Índices candidatos W4.1 no implementados (DDL propuesto, sin migración).
- Retención de reservas WhatsApp conservadora (no purgadas).
- Relay dedicado con min-instances=0 y throttling (GCP).
- Bucket cuenta/portfolio no implementado.

### Bloqueante de producción (GCP)
- Scheduler de cleanup-rate-limits pendiente en GCP.
- Gracia efectiva de Cloud Run no verificada.
- IAM y autenticación interna no verificados.
- Cloud Tasks dispatchDeadline no configurado.
- Configuración y capacidad de Cloud SQL no verificadas.
- Límites efectivos de Meta no verificados.

### Evidencia disponible
- Benchmark definitivo actual: B01/B02 con 3 muestras × 60 s; B03 con 90 trabajos válidos.
- Validación exhaustiva de SIGTERM/recuperación: reutilizada de W3.5/W5.3/W5.4 (código sin cambios).

## 3. Preparación para W6.1 (validación GCP solo lectura)

Recursos y permisos de solo lectura requeridos:
- IAM: listar service accounts, roles y bindings de los servicios `nexo-api`, `nexo-worker`, `nexo-frontend`, jobs migrator/seeder.
- Cloud Scheduler: listar jobs y su estado (pausado/activo), targets (`/tasks/reconcile`, `/tasks/cron/*`).
- Cloud Tasks: listar colas (`background-tasks*`), tasas, concurrencia, reintentos, dispatchDeadline.
- Cloud Run: describir servicios (min/max instances, concurrency, timeout, CPU/memoria, throttling, gracia de terminación si está expuesta).
- Cloud SQL: describir instancia (versión, tier, conexiones máximas, backups, flags), sin modificar.
- Pub/Sub: listar topics/subscriptions y configuración de push.
- Secret Manager: verificar existencia de secretos (sin leer valores).
- Logs recientes (solo lectura) de API/worker/relay para inventario.

No se autorizan cambios de infraestructura, despliegues ni push/merge en este bloque.

## 4. Conclusión

W6.0 se clasifica como **COMPLETADO EN ALCANCE LOCAL**. No se declara producción lista.
