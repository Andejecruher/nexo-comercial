# W4_OPTIMIZATION_BACKLOG.md — Backlog priorizado de optimizaciones (W4.0-K)

**Estado:** W4.0 medición + W4.1 ejecutado (sin cambios funcionales; índices experimentales retirados).  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.  
**Actualización W4.1:** los candidatos P1 #1 (realtime), #2 (export), #8 (inbox), #9 (outbox) se contrastaron en PostgreSQL desechable. Resultado: inbox, realtime COUNT y export queued-id recomendables; realtime claim y outbox claim no se usan por el planner en la consulta efectiva. Ver `W4_INDEX_EXPERIMENTS.md`.

**Actualización W4.2:** candidatos de intervalo P1 #3 (campañas 1→2 s), #4 (bulk 1→5 s), #5 (media/delivery 5→10 s), #7 (reconciliador, conservar) evaluados conceptualmente. Ningún default modificado; cambios con compromiso de latencia presentados para autorización. Ver `W4_POLLING_OPTIMIZATION.md`, `W4_LATENCY_TARGETS.md`.

**Actualización W4.3:** experimentos ejecutados. Bulk −42 % SQL/min (recomendado), campañas −4,1 %, media −3,1 %, export −2,2 %, delivery −0,8 % (descartado). Combinado −52,2 % (783 → 374 SQL/min). Índices: inbox y export recomendados, realtime condicionado. Ver `W4_INTERVAL_EXPERIMENTS.md`, `W4_INDEX_FINAL_EVALUATION.md`, `W4_OPTIMIZATION_DECISION_GATE.md`.

**Actualización W4.3-R3:** bulk implementado. Polling 1→5 s (`BULK_POLL_INTERVAL_MS`), cooldown preservado a 1 s (`BULK_INTERVAL_MS`). Validación: typecheck/test/build OK, tests bulk 11/11 PASS. Ver `W4_BULK_OPTIMIZATION_VALIDATION.md`. Demás candidatos sin cambios.

Cada propuesta incluye: problema demostrado, código afectado, evidencia cuantitativa, solución candidata, beneficio esperado, riesgo funcional, riesgo multi-tenant, impacto en latencia, necesidad de DDL, compatibilidad, pruebas requeridas, criterio de aceptación, rollback. Clasificación: bajo riesgo / requiere cambio funcional / índice con migración / cambio de configuración / cambio de política de cuota / W5 / bloqueante GCP.

## P1 (alta prioridad, bajo riesgo) — Reducir SQL inútil en reposo

### 1. Realtime relay: índice parcial para discovery
- **Problema:** discovery UPDATE hace Seq Scan + Sort sobre `realtime_outbox_events` (49 % del SQL total, 1.792 calls/9 min).
- **Código:** `backend/src/services/realtime/realtime-outbox-relay.service.ts` (claim batch), `backend/prisma/schema.prisma` (modelo RealtimeOutboxEvent).
- **Evidencia:** 74,33 ms acumulados/9 min; plan Seq Scan + Sort top-N.
- **Solución:** índice parcial `ON realtime_outbox_events (created_at) WHERE status IN ('pending','publishing','failed')`.
- **Beneficio:** O(log n) en lugar de O(n) por ciclo; mayor impacto bajo backlog.
- **Riesgo funcional:** bajo (solo lectura/orden).
- **Riesgo multi-tenant:** bajo (índice global, filtrado por tenant en query).
- **Latencia:** mejora bajo backlog; sin cambio en reposo (vacío).
- **DDL:** sí (migración con `CREATE INDEX CONCURRENTLY`).
- **Compatibilidad:** alta.
- **Pruebas:** PostgreSQL EXPLAIN ANALYZE antes/después; suites de reconciliación.
- **Aceptación:** plan usa Index Scan; sin regresión de claims.
- **Rollback:** `DROP INDEX CONCURRENTLY`.
- **Clasificación:** índice con migración (W4.1/W5).

### 2. Export jobs: corregir índice de descubrimiento
- **Problema:** `export_jobs_status_completed_at_idx (status, completed_at)` no sirve para `WHERE status='queued'` (usa `completed_at`).
- **Código:** `backend/src/services/exports/export-processor.service.ts`, schema.
- **Evidencia:** 6,45 ms/270 calls; Seq Scan esperado.
- **Solución:** índice parcial `ON export_jobs (created_at) WHERE status='queued'` (o reemplazar existente).
- **Beneficio:** discovery O(log n).
- **Riesgo:** bajo.
- **DDL:** sí.
- **Clasificación:** índice con migración.

### 3. Campañas: evitar scan cuando no hay destinatarios elegibles
- **Problema:** cada ciclo (1 s) escanea `campaigns WHERE status IN (scheduled,running)` aunque no haya destinatarios elegibles (9,14 ms/540 calls).
- **Código:** `backend/src/services/campaigns/campaign-worker.service.ts` (`processBatch`).
- **Solución candidata:** filtrar por `next_run_at`/`last_processed_at` o marcar campañas sin elegibles con backoff; o aumentar intervalo.
- **Beneficio:** ~50 % menos scans.
- **Riesgo funcional:** medio (cambio de semántica de programación).
- **Clasificación:** requiere cambio funcional (W4.2).

### 4. Bulk: reducir frecuencia de scan en worker
- **Problema:** bulk escanea cada 1 s aunque no haya trabajo (4 consultas/tick, advisory lock).
- **Código:** `backend/src/services/bulk/bulk-action-worker.service.ts`, `worker.ts` (start).
- **Solución:** aumentar intervalo a 5 s en worker; en GCP ya es cron cada 2 min.
- **Beneficio:** ~80 % menos scans de bulk en reposo.
- **Riesgo:** bajo (proceso batch, tolera 5 s).
- **Clasificación:** cambio de configuración (W4.2).

### 5. Media y delivery status: aumentar intervalo
- **Problema:** media (5 s) y delivery (5 s) escanean aunque no haya trabajo.
- **Código:** `backend/src/services/whatsapp/media-policy.ts` (`pollMs=5000`), `worker.ts`.
- **Solución:** `pollMs` 10 s (media) y delivery 10 s.
- **Beneficio:** ~50 % menos scans.
- **Riesgo:** bajo-medio (entrega multimedia y recibos toleran 10 s).
- **Clasificación:** cambio de configuración (W4.2).

### 6. Export reconcile / atención: ya a 1 h (sin cambio)

### 7. Reconciliador vacío: principal consumidor en reposo (564 SQL/min)
- **Problema:** el reconciliador vacío consume 564 SQL/min (9,4/s) aunque no haya trabajo, porque barre 5 familias cada ciclo.
- **Código:** `backend/src/services/tasks/background-task-reconciler.service.ts`, `reconcilePendingBackgroundTasks`.
- **Solución candidata:** (a) aumentar intervalo de rescate en Docker de 1 s (laboratorio) a 30–60 s para desarrollo; (b) en GCP ya es 5 min; (c) hacer el barrido condicional (skip si no hay filas candidatas por familia mediante COUNT rápido o marcas de actividad).
- **Beneficio:** reducción significativa del consumo base.
- **Riesgo funcional:** medio (el reconciliador es el mecanismo de rescate; no debe degradarse).
- **Clasificación:** cambio funcional/configuración (W4.2).

## P2 (media prioridad) — Índices y consultas

### 8. Inbox: índice parcial para claim
- **Problema:** claim hace Seq Scan + Sort sobre 3 ramas (pending/failed-backoff/processing-vencido).
- **Código:** `backend/src/services/events/inbox-processor.service.ts` (`claimDbBatch`).
- **Solución:** índice parcial `ON inbox_events (created_at) WHERE status IN ('pending','failed','processing')` (o separar por estado).
- **Beneficio:** O(log n) bajo backlog.
- **Riesgo:** mantenimiento en escrituras de inbox (alta frecuencia).
- **Clasificación:** índice con migración (W4.1).

### 9. Outbox: índice parcial para claim
- **Problema:** análogo a inbox.
- **Código:** `backend/src/services/events/outbox-processor.service.ts`.
- **Solución:** índice parcial `ON outbox_events (created_at) WHERE status IN ('pending','failed','processing')`.
- **Clasificación:** índice con migración (W4.1).

### 10. Realtime: índice parcial para claim (ya P1 #1)

### 11. Realtime COUNT de antigüedad: ya usa índice (sin cambio)

### 12. Media: índice ya adecuado (sin cambio)

## P3 (baja prioridad / mantenimiento)

### 13. Rate limit counters: programar purga
- **Problema:** `PostgresRateLimiter.prune()` existe pero no se programa; crecimiento ilimitado de `rate_limit_counters`.
- **Código:** `backend/src/services/postgres-rate-limiter.service.ts`, `worker.ts`.
- **Solución:** programar `prune` diario en el worker (timer unref) + índice ya existente `(scope, window_start)`.
- **Beneficio:** control de crecimiento.
- **Riesgo:** bajo; la purga no debe borrar ventanas activas (corte 24 h).
- **Clasificación:** cambio funcional (W4.2/W5).

### 14. Cuota WhatsApp: purga de reservas terminales
- **Problema:** `whatsapp_send_reservations` (consumed/released/uncertain) crece sin política de purga versionada.
- **Código:** `backend/src/services/whatsapp/whatsapp-quota.service.ts`.
- **Solución:** política de retención que preserve `uncertain` (auditoría) y purgue `consumed`/`released_pre_effect` antiguos.
- **Riesgo:** alto si se purga evidencia durable; requiere aprobación.
- **Clasificación:** cambio de política de cuota (W5).

### 15. Bulk: fairidad por tenant
- **Problema:** orden por `id` favorece tenants con IDs bajos (documentado W3).
- **Código:** reconciliador de bulk / `background-task-reconciler.service.ts`.
- **Solución:** paginación por tenant o round-robin.
- **Clasificación:** cambio funcional (W5).

### 16. Relay embebido vs dedicado: consolidar ownership
- **Problema:** topología con ambos escáneres activos duplica SQL (1.267 vs 1.143 SQL/min).
- **Solución:** mantener relay dedicado único (ya es el default en Docker dev/QA/prod); documentar que el embebido solo es para modo autónomo.
- **Clasificación:** configuración/documentación (W4.2).

## P4 (bloqueantes de infraestructura GCP)

### 17. Relay dedicado en GCP con min-instances=0 + throttling
- **Problema:** no garantiza escaneo continuo; scheduler cada 5 min es el rescate.
- **Solución:** aprobar min-instances≥1 + CPU always-allocated o aceptar degradación documentada.
- **Clasificación:** bloqueante GCP (W5).

### 18. Cloud Run termination grace no declarada
- **Problema:** sin gracia explícita; `SHUTDOWN_TIMEOUT_MS=15s` puede excederla.
- **Solución:** declarar y verificar gracia; alinear presupuesto.
- **Clasificación:** bloqueante GCP (W5).

## Resumen de priorización

| Prioridad | # propuestas | Tipo dominante | Beneficio esperado |
|---|---:|---|---|
| P1 | 7 | config/índice/funcional | mayor reducción de SQL en reposo |
| P2 | 3 | índice con migración | O(log n) bajo backlog |
| P3 | 4 | mantenimiento | control de crecimiento y fairidad |
| P4 | 2 | bloqueante GCP | operación en producción |

Ninguna propuesta se implementó en W4.0. Todas requieren autorización (W4.1/W4.2/W5) y pruebas específicas.