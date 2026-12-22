# W4_QUERY_COST_ANALYSIS.md — Atribución de consultas PostgreSQL (W4.0-E/F)

**Estado:** W4.0 medición local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.  
**Herramienta:** `pg_stat_statements` (solo laboratorio; no se incorpora al proyecto).

## 1. Metodología

- Snapshots por `queryid` sobre la base `nexo_w40_bench` durante las 9 corridas del benchmark principal (3 escenarios × 3 repeticiones, 60 s) y las 3 corridas extra (reconciliador vacío, multi-tenant, media).
- Clasificación por tabla/origen (`classify()` del arnés): `realtime`, `inbox`, `outbox`, `bulk`, `export`, `media`, `campaigns`, `delivery`, `other`, `transaction`, `tenants`, `conversations`, `messages`.
- `EXPLAIN` / `EXPLAIN (ANALYZE, BUFFERS)` ejecutados únicamente en el laboratorio, sobre datos sintéticos. Las consultas mutables se inspeccionaron con `EXPLAIN` (sin ejecución) o mediante su `SELECT` interno.
- No se crearon índices ni migraciones.

## 2. Ranking combinado (9 corridas del benchmark principal)

### 2.1 Por número de ejecuciones

| # | Categoría | Consulta (resumen) | Calls | Exec ms | Mean ms |
|---:|---|---|---:|---:|---:|
| 1 | realtime | `WITH eligible AS (SELECT r.id,r.payload,r.attempts FROM realtime_outbox_events r WHERE …) UPDATE … FOR UPDATE SKIP LOCKED LIMIT 20` | 1.792 | 41,49 | 0,023 |
| 2 | realtime | `SELECT COUNT(*)::int, COALESCE(EXTRACT(EPOCH FROM (now()-MIN(created_at))),0) FROM realtime_outbox_events WHERE status IN (pending,publishing)` | 1.792 | 32,84 | 0,018 |
| 3 | outbox | `WITH eligible AS (SELECT oe.id,oe.tenant_id FROM outbox_events oe WHERE …) UPDATE … FOR UPDATE SKIP LOCKED LIMIT 20` | 540 | 13,38 | 0,025 |
| 4 | campaigns | `SELECT campaigns.id FROM campaigns WHERE status IN (scheduled,running) … LIMIT` | 540 | 9,14 | 0,017 |
| 5 | bulk | `UPDATE conversation_bulk_items SET status=… WHERE …` | 532 | 8,02 | 0,015 |
| 6 | inbox | `WITH eligible AS (SELECT ie.id,ie.tenant_id FROM inbox_events ie WHERE …) UPDATE … FOR UPDATE SKIP LOCKED LIMIT 10` | 270 | 6,75 | 0,025 |
| 7 | export | `SELECT export_jobs.id FROM export_jobs WHERE status='queued' … LIMIT 1` | 270 | 6,45 | 0,024 |
| 8 | bulk | `SELECT conversation_bulk_items.id,jobId,…` (descubrimiento) ×2 | 532 | 5,78 | 0,011 |
| 9 | bulk | `SELECT COUNT(*) FROM (SELECT conversation_bulk_items.id …)` | 532 | 5,78 | 0,011 |
| 10 | other | `SELECT pg_try_advisory_xact_lock($1)` (bulk) | 532 | 5,22 | 0,010 |
| 11 | other | `SELECT webhook_event_logs…` (delivery status) | 108 | 1,26 | 0,012 |
| 12 | media | `WITH eligible AS (SELECT a.id,a.tenant_id FROM attachments a WHERE …)` | 108 | 1,18 | 0,011 |
| 13 | media | `WITH eligible AS (… processing_state='processing' …)` (recovery) | 108 | 0,54 | 0,005 |
| 14 | media | `SELECT attachments…` | 108 | 0,56 | 0,005 |
| 15 | transaction | `BEGIN/COMMIT` | 1.064 | 1,47 | 0,001–0,002 |

### 2.2 Por tiempo acumulado (misma ventana)

| # | Categoría | Exec ms acumulado | % del total SQL |
|---:|---|---:|---:|
| 1 | realtime | 74,33 | 49,3 % |
| 2 | bulk | 24,22 | 16,1 % |
| 3 | outbox | 13,38 | 8,9 % |
| 4 | campaigns | 9,14 | 6,1 % |
| 5 | other | 7,71 | 5,1 % |
| 6 | inbox | 6,75 | 4,5 % |
| 7 | export | 6,45 | 4,3 % |
| 8 | media | 2,28 | 1,5 % |
| 9 | transaction | 1,47 | 1,0 % |
| — | **Total** | **≈150,7** | 100 % |

### 2.3 Por frecuencia (mayor frecuencia vs mayor coste)

La consulta más frecuente (realtime discovery, 1.792 calls en 9 min) **no** es la más costosa por ejecución (0,023 ms). El mayor coste por ejecución individual corresponde a inbox/outbox discovery (~0,025 ms) y a la agregación realtime de antigüedad (0,018 ms × 1.792 = 32,84 ms acumulados). La diferencia entre "más frecuente" y "más costosa" se mantiene: frecuencia alta × coste unitario bajo.

## 3. Análisis por procesador (W4.0-B)

| Responsabilidad | Disparador | Intervalo | Lote | Consultas/ciclo (vacío) | Consultas/min reposo | Condiciones de elegibilidad | Índices usados | Notas |
|---|---|---|---|---|---|---|---|---|
| Realtime relay | timer exclusivo | 250 ms | 20 (4 pub. paralelas) | ~2 (discovery UPDATE + COUNT antigüedad) | ~480 (desactivado) / ~120 (embebido) | status in (pending,failed,publishing vencido) | `realtime_outbox_events_status_next_retry_at_idx`, pkey | mayor consumidor individual (49 % del SQL total) |
| Inbox | timer exclusivo | 2 s | 10 | 1 (claim UPDATE) + IA posterior | ~9/min (270/30 min en 3 reps) | pending/failed con backoff/processing vencido | `inbox_events_status_created_at_idx`, pkey | FOR UPDATE SKIP LOCKED → Seq Scan sobre backlog |
| Outbox | timer exclusivo | 1 s | 20 | 1 (claim UPDATE) | ~18/min | pending/failed con backoff/processing vencido | `outbox_events_status_next_retry_at_idx`, pkey | similar a realtime |
| Campañas | timer (1 s tras tick) | 1 s (worker) | 10 campañas × 25 dest. | 1 (SELECT campaigns) | ~18/min | status in (scheduled,running) | `campaigns_status_created_at_idx` | sin destinatarios elegibles igual escanea |
| Bulk | timer exclusivo (1 s tras terminar) | 1 s | 10 (cron 100) | 4 (COUNT + SELECT×2 + advisory lock) | ~18/min | status pending/running, claim vencido | `conversation_bulk_items_status_claimedAt_idx` | advisory lock por tick |
| Export | timer exclusivo | 2 s (worker) | 1 por tick | 1 (SELECT queued) | ~9/min | status='queued' | `export_jobs_status_completed_at_idx` (no óptimo para queued) | watchdog 15 min |
| Media | timer exclusivo | 5 s | 5 (cron 30) | 3 (2 UPDATE + 1 SELECT) | ~3,6/min | processing_state pending/processing | `attachments_processing_state_next_attempt_at_idx` | bajo coste |
| Delivery status | webhook + timer | 5 s | 50 (cron 200) | 1 (SELECT webhook_event_logs) | ~3,6/min | pendientes con nextAttemptAt | `message_statuses_*` (por wamid) | bajo coste |
| Reconciliador | timer (vacío) / controlado | 1 s (laboratorio) / 5 min (GCP) | 50 por tipo, tope 250 | ~9/min (vacío) | 564/min (vacío) | pending en 5 familias | varios | mayor consumo en reposo relativo |
| Atención | timer | 1 h | 100 handoffs | 1 (por tenant) | ~0,017/min | handoffs >5 min | `conversations` (por tenant) | bajo |
| Export reconcile | timer | 1 h | 100 | 1 | ~0,017/min | expiresAt/updatedAt | `export_jobs_status_expires_at_idx` | bajo |
| Cuota WhatsApp | por operación | n/a | n/a | 2–4 (upsert + SELECT FOR UPDATE + UPDATE + INSERT) | depende de tráfico | token bucket por línea/tenant-línea/destinatario | PK `(scope,bucket_key,window_start)` | no hay purga automática |
| IA | dentro del turno inbox | n/a | n/a | n/a | depende de tráfico | por conversación (lease 120 s) | `conversations` | no medido en reposo |
| Rate limiter (IP) | por request | n/a | n/a | 1 upsert | depende de tráfico | ventana fija | PK `(scope,bucket_key,window_start)` | sin purga periódica implementada |

## 4. Diferencias Docker polling vs GCP request-driven

- Docker/dev: todos los timers anteriores activos (inbox 2 s, outbox 1 s, media/delivery 5 s, bulk inmediato, export/atención 1 h).
- GCP request-driven: sin timers internos (`DISABLE_INTERNAL_POLLING=true`); procesamiento por Cloud Tasks por ID; reconciliación por Scheduler cada 5 min (`/tasks/reconcile`); media/delivery/bulk/export/atención por jobs cron (`*/5`, `*/2`, horario). El relay dedicado sigue con timer 250 ms mientras exista instancia (min-instances=0 → no garantizado).
- Por tanto, el consumo continuo en GCP se reduce a: relay dedicado (si hay instancia) + reconciliación cada 5 min + jobs cron. El consumo "cuando recibe trabajo" domina.

## 5. Planes de ejecución (W4.0-F)

### 5.1 Índices existentes relevantes

- `inbox_events_status_created_at_idx (status, created_at)` — usado por el claim? En el plan observado el claim hace `Seq Scan` con filtro compuesto (OR de 3 ramas) y `Sort (created_at)`. El índice compuesto no cubre la rama `processing` con `locked_at`, ni el backoff de `failed`.
- `realtime_outbox_events_status_next_retry_at_idx (status, next_retry_at)` — usado por el COUNT de antigüedad (Bitmap Index Scan), pero el discovery UPDATE hace `Seq Scan` (filtro OR + `FOR UPDATE SKIP LOCKED` + `ORDER BY created_at`).
- `outbox_events_status_next_retry_at_idx (status, next_retry_at)` — análogo.
- `attachments_processing_state_next_attempt_at_idx (processing_state, next_attempt_at)` — usado por media.
- `campaigns_status_created_at_idx (status, created_at)` — usado.
- `conversation_bulk_items_status_claimedAt_idx (status, claimedAt)` — usado por bulk.
- `export_jobs_status_completed_at_idx (status, completed_at)` — **no** alineado con la consulta `WHERE status='queued'` (usa `completed_at`, no `created_at`).

### 5.2 EXPLAIN observados

| Consulta | Plan | Buffers | Observación |
|---|---|---|---|
| Inbox claim (450 filas) | Seq Scan + Sort top-N (heapsort, 25 kB) | shared hit 7–10 | Índice compuesto no aprovechable por el OR de 3 estados y `locked_at`/backoff |
| Realtime discovery UPDATE (vacío) | Seq Scan + Sort + LockRows | shared hit 4 | Con backlog crecerá linealmente; `FOR UPDATE SKIP LOCKED` impide index-only |
| Realtime COUNT antigüedad (vacío) | Bitmap Index Scan sobre `status_next_retry_at_idx` | shared hit 4 | eficiente |
| Outbox claim | (análogo a inbox) Seq Scan esperado | — | mismo patrón |
| Media reconcile | Index Scan sobre `processing_state_next_attempt_at_idx` | — | eficiente |

### 5.3 Índices candidatos (sin implementar)

| Candidato | Consulta beneficiada | DDL conceptual | Beneficio esperado | Coste/riesgo |
|---|---|---|---|---|
| `inbox_events (status, created_at) INCLUDE (tenant_id, locked_at, retry_count, last_error_at)` o índice parcial por estado | claim de inbox | `CREATE INDEX CONCURRENTLY inbox_events_claim_idx ON inbox_events (created_at) WHERE status IN ('pending','failed','processing')` | evitar Seq Scan + Sort bajo backlog | mantenimiento en escrituras de inbox (alta frecuencia); validar con ANALYZE bajo carga |
| `realtime_outbox_events (created_at) WHERE status IN ('pending','publishing','failed')` | discovery realtime | índice parcial | evitar Seq Scan + Sort | escrituras frecuentes; `FOR UPDATE SKIP LOCKED` sigue requiriendo heap |
| `outbox_events (created_at) WHERE status IN ('pending','processing','failed')` | discovery outbox | índice parcial | análogo | análogo |
| `export_jobs (status, created_at) WHERE status='queued'` (o cambiar índice existente) | descubrimiento de exports | `CREATE INDEX … ON export_jobs (created_at) WHERE status='queued'` | el índice actual usa `completed_at`, inútil para `queued` | bajo volumen; riesgo bajo |
| `campaigns (status, next_run_at?)` | campañas sin destinatarios elegibles | revisar si hay columna de programación | evitar scan de campañas `scheduled` | depende del schema real |
| `rate_limit_counters (scope, window_start)` ya existe; añadir limpieza por `window_start` (índice actual `scope, window_start`) | purga | ya indexado | purga eficiente | sin timer de purga implementado |

Cualquier índice requiere migración (W4.1/W5) con `CREATE INDEX CONCURRENTLY`, validación de bloqueo y rollback. No se implementó ninguno.

## 6. Garantías preservadas

No se desactivó ninguna garantía (fencing, claims, leases, ALS, Prisma fail-closed, incertidumbre, admission control, shutdown, cuota WhatsApp, adaptadores por ID, persistencia post-commit, reconciliación, seguridad IA, protección de artefactos). La eficiencia se evaluó junto con la seguridad. Las mediciones de carga (reconciliador multi-tenant) confirmaron 450/450 efectos, 0 pendientes, 0 duplicados observados y recuperación por tenant.