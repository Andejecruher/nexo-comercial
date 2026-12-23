# Rollback · preservar trabajos, ownership e incertidumbre

**Decisión:** revertir código nunca justifica borrar colas, resetear estados inciertos, hacer backfill ni reenviar efectos externos dudosos. Ante riesgo de duplicates o pérdida de ownership, primero se corta admisión del trabajo afectado y se conserva el estado durable para revisión. Este documento es diseño para W2-B/W6; W2-B1 ya aplicó configuración local (sin despliegue). No son instrucciones de despliegue autorizadas.

**Estado W2-B0/B1:** evidencia, archivos modificados, comandos de reproducción y validación de laboratorio en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). B0 no tuvo cambios funcionales; B1 solo tocó Compose, `worker.ts`, `realtime-relay.ts`, factory de runtime y tests. El rollback de B1 no requiere migraciones ni pérdida de datos.

## 1. Matriz W2-B por cambio

| Cambio | Señal de retroceso | Contención y rollback propuesto | Comprobación antes de reabrir |
|---|---|---|---|
| W2-B1 Configuración/ownership/gracia | **Aplicado y validado en laboratorio**; sin despliegue. Doble escáner, healthchecks fallando, apagado demasiado corto o largo | Revertir solo el archivo de configuración/entrypoint manteniendo un único consumidor; si se había activado un relay extra, retirar su admisión o su instancia antes de reactivar el anterior. No dejar `WORKERS_ENABLED` y relay dedicado ambiguos sin verificar proceso real. En Docker, volver `REALTIME_EMBEDDED_RELAY_ENABLED=false` → quitar la bandera reactiva el relay embebido del worker: hacerlo solo si se detiene antes el proceso dedicado. | Un solo owner por tipo; healthz/ready responden en puerto efectivo (8000 Compose); presupuesto de apagado interno (15 s) < gracia Docker (20 s); logs `worker.started`/`realtime_relay.started` sin duplicación. Cloud Run sigue sin gracia declarada. |
| W2-B2 Fencing con columnas existentes | Escrituras rechazadas de más, trabajos atascados, claims que no avanzan | Detener admisión del tipo afectado; esperar leases vigentes o expirar de forma controlada; volver al binario previo solo tras drenar. Conservar estados. El binario previo no respeta tokens: aceptar solo con consumidor único y ventana controlada, o mantener el binario con fencing. | Pruebas T1–T4/T13 en verde; backlog y edad bajan; no hay doble efecto; estados `processing/sending` no quedan huérfanos sin política. |
| W2-B3 Migración `claimToken` bulk/export | Migración no compatible, jobs viejos atascados, watchdog/worker compitiendo | **Expand/contract:** detener claims de bulk/export, aplicar/habilitar columna nullable, desplegar código nuevo, luego reanudar. En retroceso, detener claims, volver a binario previo (ignora columna), no hacer `DROP COLUMN` en caliente; conservar valores. Jobs con token `NULL` deben ser tratados por código nuevo como reclamables; no convertirlos a `uncertain` masivamente. | Migración probada en copia con datos; rollback lógico probado en laboratorio; T2/T3/T13 verdes; sin objetos/columnas rotos. |
| W2-B4 Política de incertidumbre/resultados | Aumento de reintentos, tareas que no cierran, UI/ops sin visibilidad de estados | Pausar admisión de la cola/clase afectada; conservar filas y trazas; volver a binario previo solo si no reinterpreta peor los estados nuevos. Si un estado nuevo no es entendido por el binario viejo, no revertir binario: corregir hacia adelante o dejar la cola detenida. Nunca mapear `uncertain` a `pending`. | Matriz de estados compatible; ningún incierto fue reintentado; T6–T8/T15 verdes; reconciliación no duplica efectos. |
| W2-B5 Apagado/drenado | Apagones cortan trabajo o exceden gracia; tareas rechazadas en exceso | Si el rechazo de admisión causa tormenta de reintentos, ajustar/retirar solo el gate de admisión manteniendo `SHUTDOWN_TIMEOUT_MS` dentro de la gracia; revertir código de drenado solo con presupuesto conservador y monitoreo. No liberar claims con efectos en vuelo. | T9/T10 verdes; logs `draining_timeout` acotados; reinicio no duplica; gracia Docker/Cloud Run documentada. |
| W2-B6 Compuerta de cuota WhatsApp | Cupo insuficiente, bloqueo de líneas, deadlock, errores de reserva | **Feature flag de lectura/escritura** para volver a la ruta anterior sin borrar tablas nuevas; al volver, pausar campañas/bulk y limitar concurrencia porque el limitador viejo tiene los huecos documentados. Conservar reservas/buckets para auditoría; no borrar reservas `reserved`/`uncertain` ni hacer backfill de cupo. Un rollback de esquema (drop tables) queda prohibido en caliente. | T11–T14 verdes en laboratorio; cupo no superado; equidad definida; sin locks durante HTTP; tablas ignoradas por binario viejo no rompen operación. |
| W2-B7 Jobs cron versionados | Job duplicado, frecuencia excesiva, permisos fallidos | Pausar o eliminar **solo** los jobs creados e identificados por nombre de esa corrida; no borrar colas, topics, handlers ni datos. Si `/tasks/reconcile` sigue, verificar que no asume trabajo exclusivo. | Inventario de jobs coincide con rutas aprobadas; sin trabajo huérfano; logs de autenticación correctos; no hay doble disparo inseguro. |
| W2-B8 Verificación/benchmark | Regresión de latencia/SQL o rollback fallido | Restaurar flags/intervalos previos documentados, no optimizaciones a medio camino; repetir medición comparable con [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md). | Métricas comparables y estados drenados; sin fallos críticos abiertos. |

## 2. Reglas de compatibilidad de datos

- Preferir migraciones aditivas (columnas nullable o tablas nuevas) que el binario anterior pueda ignorar sin error. No usar valores de enum nuevos sin plan de compatibilidad o migración explícita.
- Antes de retroceder un binario, verificar que interpreta cualquier estado nuevo sin reenviar operaciones inciertas. Si no, detener esos envíos y corregir hacia adelante.
- No revertir migraciones aplicadas en caliente, no borrar colas ni tablas, no hacer backfill ni debilitar scopes para recuperar disponibilidad.
- Preservar siempre `tenantId`, claves de idempotencia, intentos, payload mínimo, timestamps y motivo de error de filas inciertas; la política de retención requiere aprobación de negocio.
- Si un rollback deja tablas/columnas nuevas sin uso, documentarlo y limpiarlas en una ventana autorizada posterior, nunca como reacción a un incidente.
- **B4-R:** el retiro de `'uncertain'` de `BackgroundTaskResult` y del branch HTTP 200 no requiere migración ni rollback de datos; revertir los dos archivos de código es suficiente.
- **B4-P:** rollback de migración aditiva propuesta (si se autoriza) en `W2_B4_PERSISTENCE_GATE.md` §11 y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §16. Revertir código primero, conservar columnas, no `DROP COLUMN` en caliente.

## 3. Checklist de rollback operativo (para W6 autorizado)

1. Identificar el cambio y los propietarios afectados; cortar admisión nueva de esa clase (no matar trabajo en vuelo).
2. Verificar backlog, leases vigentes, reservas y estados inciertos; registrar evidencia sin payloads sensibles.
3. Aplicar el rollback de código/configuración con un solo dueño por trabajo; esperar drenado o vencimiento dentro de gracia.
4. Conservar datos y tablas; no reintentar efectos inciertos; no reenviar correos/mensajes dudosos.
5. Repetir las pruebas de aceptación del cambio y comparar backlog/latencia/errores contra la línea base antes de reabrir.
6. Registrar decisión y pendientes en [PROGRESS.md](PROGRESS.md).

## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

- Rollback de código primero; conservar filas `AiToolCall` con código `UNCERTAIN_EXTERNAL_EFFECT`.
- Herramientas inciertas no se convierten en reintentables automáticamente al revertir.
- Orden seguro: detener workers antiguos → desplegar versión anterior → reconciliar.
- El rollback no elimina la clasificación de herramientas (metadatos en código); la versión anterior ignora `effectClass`.

## B4-R3

Rollback seguro: revertir código primero; conservar columnas `attempt_number` y `uncertain_at` (y las de B3/B4-P3). Orden: detener workers antiguos → revertir → reconciliar. Workers antiguos que solo conocen `processed`/`noop`/`not_found` siguen funcionando (resultados internos aditivos). Ver `W2_B4_R3_TASK_OUTCOME_VALIDATION.md` §11.

## B5

Rollback de código primero; conservar estado durable. Revertir worker/relay/worker-app/utils. No hay migraciones.

## B4-R5

Rollback: revertir código primero; conservar columnas nullable y objetos externos (no borrar artefactos inciertos/huérfanos). No se crearon migraciones. Workers antiguos ignoran la guardia mejorada (pueden re-ejecutar herramientas IA inciertas) → detener workers antiguos antes de revertir. Orden: detener workers antiguos → revertir → reconciliar. Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md` §8.

## B8 — Ensayo de rollback (2026-12-21)

- Rollback de código conserva columnas/tablas aditivas (no drop en caliente); no elimina datos.
- Rollback de cuota (B6): feature flag al limitador previo sin borrar tablas/reservas; no borrar reservas inciertas.
- Rollback de Scheduler (B7): pausar/eliminar solo jobs creados identificados.
- Limitación explícita: no se declara seguro el rollback hacia un consumidor que puede repetir efectos inciertos sin conservar las protecciones nuevas (fencing + incertidumbre).
- Detalle: [W2_FINAL_VALIDATION.md](W2_FINAL_VALIDATION.md) §12–13 y [W2_RELEASE_READINESS.md](W2_RELEASE_READINESS.md).

## W3.2

Coordinación de inicialización/ciclo de vida extraída a `backend/src/utils/early-signal-capture.ts` + uso temprano de `ProcessLifecycle` en entrypoints. Señales registradas antes de `prisma.connect()`; readiness solo tras `markReady()`; apagado reutiliza el presupuesto monotónico W2-B5. Validación: `W3_LIFECYCLE_VALIDATION.md`.

## W3.5

- No se crearon migraciones ni se modificó `schema.prisma`; el rollback es de código/configuración primero.
- Revertir la corrección de keyset (`id > cursor` y batch windows por tupla) solo si se demuestra necesidad, conservando filas durables y sin borrar colas.
- Revertir el dispatch post-commit de media en `sendMedia` conservando el attachment durable; el reconciliador sigue recuperando trabajo pendiente.
- Revertir cambios de lifecycle/activación solo con captura temprana y presupuesto conservador; no liberar claims con efectos en vuelo.
- No se modificaron seeders de producción, permisos comerciales, topología Docker/GCP ni Make.
- Laboratorio aislado retirado al cierre; solo se eliminaron recursos `nexo-w35-9f3a-lab-*`; inventario en `/tmp/opencode/w35lab/inventory-final.txt`.
- Validación: [W3_RUNTIME_VALIDATION.md](W3_RUNTIME_VALIDATION.md), [W3_DOCKER_SMOKE_VALIDATION.md](W3_DOCKER_SMOKE_VALIDATION.md), [W3_CONCURRENCY_VALIDATION.md](W3_CONCURRENCY_VALIDATION.md), [W3_RUNTIME_BENCHMARK.md](W3_RUNTIME_BENCHMARK.md).

## W4.1

- No se modificó código funcional ni se crearon migraciones. Rollback trivial: no hay cambios que revertir.
- Índices experimentales (6) creados y eliminados en PostgreSQL desechable; ninguno aplicado a bases existentes. Si se autorizaran P-W4.1-1/2/3, su rollback es `DROP INDEX CONCURRENTLY <nombre>;` (documentado en `W4_INDEX_EXPERIMENTS.md`).
- Laboratorio aislado `nexo-w41-lab-pg` retirado al cierre (`docker rm -f`). Stack habitual no modificado.
- Validación: `W4_SQL_VALIDATION.md`.

## W4.2

- No se modificó código funcional ni intervalos. Rollback trivial.
- Si se autorizaran cambios de intervalo (campañas/bulk/export/media/delivery), su rollback es revertir la constante/configuración; sin migraciones.
- Laboratorio aislado `nexo-w42-lab-pg` retirado al cierre.
- Validación: `W4_POLLING_VALIDATION.md`.

## W4.3

- No se modificó código funcional versionado ni se crearon migraciones. Rollback trivial.
- Intervalos candidatos no aplicados: si se autorizaran, rollback = revertir constante/config (sin migración).
- Índices experimentales creados y eliminados solo en laboratorio; si se autorizaran P-W4.1-1/2/3, rollback = `DROP INDEX CONCURRENTLY <nombre>;`.
- Laboratorio aislado `nexo-w43-lab-pg` y `nexo-w43-lab-pubsub` retirados al cierre. Stack habitual no modificado.
- Validación: `W4_OPTIMIZATION_DECISION_GATE.md`.

## W4.3-R3

- Se modificó código funcional: bulk polling 1→5 s (cooldown preservado a 1 s). Rollback: revertir 2 líneas en `backend/src/services/bulk/bulk-action-worker.service.ts` (restaurar `setTimeout(run, BULK_INTERVAL_MS)`).
- Sin migraciones, sin cambios de schema.
- Validación: typecheck, typecheck:test, lint, build OK; tests bulk 11/11 PASS; `git diff --check` OK.

## W5.0
- No se realizaron cambios funcionales, migraciones ni configuración. Rollback no aplica.
- Laboratorio aislado retirado (`nexo-w50-lab-pg`). Stack habitual intacto.

## W5.1-A
- No se realizaron cambios funcionales, migraciones ni configuración. Rollback no aplica.

## W5.1-B1
- Código funcional modificado. Rollback: revertir cambios de suspensión/autorización en resolver, outbox, campaigns, bulk, exports, tool runner. Sin migraciones.

## W5.1-B2
- Código funcional: nuevo test `w5-b2a-suspension.postgres.test.ts` y `ai-tool-runner-suspension.test.ts`. Sin cambios de producción adicionales a W5.1-B1.
- Rollback: eliminar tests nuevos. Sin migraciones. Fairness: sin cambios de código.

## W5.2
- Código funcional modificado: `postgres-rate-limiter.service.ts` (pruneAll), `worker.ts` (cleanupRateLimits), `worker-app.ts` (ruta cron).
- Rollback: revertir cambios de pruneAll, cleanupRateLimits y ruta cron. Sin migraciones. Reservas WhatsApp no tocadas. Nuevo test `w5-rate-limit-maintenance.postgres.test.ts` eliminable.

## W6.0
Sin cambios de rollback. Laboratorio aislado retirado sin afectar producción ni stack habitual.

## W6.1 (reconvertido)

Despliegue GCP diferido por decisión del proyecto. Estrategia de rollback documentada en `ROLLBACK_PLAN.md` y `GCP_DEPLOYMENT_READINESS.md` §16. Guía de reanudación en `GCP_DEPLOYMENT_RESUME_GUIDE.md`.
