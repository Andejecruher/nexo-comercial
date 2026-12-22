# W4_INDEX_FINAL_EVALUATION.md — Validación final de índices (W4.3-D)

**Estado:** W4.3 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68 (sin cambios).  
**Laboratorio:** PostgreSQL 16 `127.0.0.1:25450`, DB `nexo_w43_bench`, 3 tenants, 10.000 filas por tabla (realtime_outbox_events, inbox_events, outbox_events, export_jobs), `pg_stat_statements` habilitado. Índices creados/eliminados solo en laboratorio (`CREATE/DROP INDEX CONCURRENTLY`); sin migración ni cambio de `schema.prisma`.

## 1. Reconfirmación de candidatos (schema real)

| Candidato | Tabla | Columnas | Predicado |
|---|---|---|---|
| P-W4.1-1 | `inbox_events` | `(created_at)` | `WHERE status IN ('pending','failed','processing')` |
| P-W4.1-2 | `realtime_outbox_events` | `(created_at)` | `WHERE status IN ('pending','failed')` |
| P-W4.1-3 | `export_jobs` | `(id)` | `WHERE status='queued'` |

## 2. Inbox — claim

- Consulta efectiva: OR de 3 ramas (pending / failed / processing vencido) `ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 10`.

| Métrica | Sin índice | Con `idx_lab_inbox_claim` | Δ |
|---|---:|---:|---:|
| Plan | Index Scan `inbox_events_created_at_idx` + Filter | Index Scan `idx_lab_inbox_claim` + Filter | parcial elegido |
| Buffers shared hit | 29 | 23 | −20,7 % |
| Rows Removed by Filter | 7 | 1 | −85,7 % |
| Execution (ms) | 0,350 | 0,164 | −53,1 % |
| Tamaño índice | — | 152 kB | — |

Veredicto: **Recomendado.**

## 3. Realtime — COUNT de antigüedad (observabilidad)

- Consulta efectiva: `COUNT(*)` + `MIN(created_at)` sobre `status IN ('pending','failed')` (gauge de backlog).

| Métrica | Sin índice (bitmap) | Con `idx_lab_rt_pending_failed` + VACUUM | Δ |
|---|---:|---:|---:|
| Plan | Bitmap Heap Scan `status_next_retry_at_idx` | Index Only Scan `idx_lab_rt_pending_failed`, Heap Fetches 0 | parcial elegible |
| Buffers shared hit | 78 | 13 | −83,3 % |
| Execution (ms) | 1,148 | 0,707 | −38,4 % |
| Tamaño índice | — | 104 kB | — |

Nota: sin VACUUM (visibility map no todo-visible) el planner prefiere el índice existente `status_next_retry_at_idx`. El beneficio se materializa tras `VACUUM` (operación normal de mantenimiento) y en consultas con `MIN(created_at)`. No se debilita ninguna garantía.

Veredicto: **Recomendado condicionado a cardinalidad/visibilidad.**

## 4. Export — discovery

- Consulta efectiva: `WHERE status='queued' ORDER BY id ASC LIMIT 1` (Prisma `findFirst`).

| Métrica | Sin índice | Con `idx_lab_export_queued_id` | Δ |
|---|---:|---:|---:|
| Plan | Index Scan `export_jobs_pkey` + Filter (Rows Removed 1) | Index Only Scan, Heap Fetches 0 | parcial elegido |
| Buffers shared hit | 4 | 3 | −25,0 % |
| Execution (ms) | 0,116 | 0,063 | −45,7 % |
| Tamaño índice | — | 80 kB (10.000 filas; W4.1 midió 32 kB con 2.000) | — |

Veredicto: **Recomendado.**

## 5. Impacto en escrituras y WAL

- Los tres índices son parciales y acotados a filas activas; el mantenimiento se limita a INSERT/UPDATE que cambian el estado hacia/desde el predicado.
- Inbox y realtime tienen alta frecuencia de escritura; el coste adicional se estima bajo (índice parcial pequeño: 104–152 kB a 10.000 filas).
- No se midió WAL de forma aislada; el tamaño del índice y el predicado acotado lo acotan. Pendiente de evidencia si se requiere cuantificación exacta en producción.

## 6. Solapamiento con índices existentes

- Inbox: `inbox_events_status_created_at_idx (status, created_at)` existente; el parcial es más pequeño y selectivo (152 kB vs índice compuesto completo).
- Realtime: `realtime_outbox_events_status_next_retry_at_idx` y `realtime_outbox_events_created_at_idx` existentes; el parcial es complementario para el COUNT.
- Export: `export_jobs_status_completed_at_idx (status, completed_at)` existente no sirve para `queued` (usa `completed_at`); el parcial es complementario.

## 7. Clasificación final

| Candidato | Clasificación |
|---|---|
| P-W4.1-1 `inbox_events_claim_idx` | **Recomendado** |
| P-W4.1-2 `realtime_outbox_events_pending_failed_idx` | **Recomendado condicionado a cardinalidad** |
| P-W4.1-3 `export_jobs_queued_id_idx` | **Recomendado** |
| P-W4.1-4 realtime claim parcial (pending,publishing,failed) | Descartado (no usado por el plan efectivo) |
| P-W4.1-5 outbox claim parcial | Descartado (no usado; requiere rediseño de consulta) |
| P-W4.1-6 export (created_at) queued | Descartado (no ayuda al orden por id) |

## 8. DDL exacto propuesto (pendiente de autorización)

```sql
CREATE INDEX CONCURRENTLY inbox_events_claim_idx
  ON inbox_events (created_at)
  WHERE status IN ('pending','failed','processing');

CREATE INDEX CONCURRENTLY realtime_outbox_events_pending_failed_idx
  ON realtime_outbox_events (created_at)
  WHERE status IN ('pending','failed');

CREATE INDEX CONCURRENTLY export_jobs_queued_id_idx
  ON export_jobs (id)
  WHERE status = 'queued';
```

Rollback: `DROP INDEX CONCURRENTLY <nombre>;`. Migración aditiva con `CREATE INDEX CONCURRENTLY` (bloqueo mínimo). No se creó migración ni se tocó `schema.prisma` en W4.3.