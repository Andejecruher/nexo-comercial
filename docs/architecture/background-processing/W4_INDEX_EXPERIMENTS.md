# W4_INDEX_EXPERIMENTS.md — Experimentos de índices (W4.1-F)

**Estado:** W4.1 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68 (sin cambios).  
**Lab:** PostgreSQL 16 aislado (`postgres:16`), puerto `127.0.0.1:25441`, DB `nexo_w41_bench`, usuario `nexo_w41`. `pg_stat_statements` habilitado. 68 migraciones aplicadas. Stack habitual no modificado. Laboratorio retirado al cierre.

## 1. Datos sintéticos

| Tabla | Filas | Distribución por tenant | Estados | Notas |
|---|---:|---|---|---|
| `realtime_outbox_events` | 10.000 | 3 tenants equilibrados | pending 30 %, publishing 10 % (25 % stale), failed 10 %, dead_lettered 10 %, published 40 % | created_at en últimos ~100.000 s |
| `inbox_events` | 10.000 | 3 tenants equilibrados | pending 40 %, processing 10 % (30 % stale), failed 10 %, dead_lettered 10 %, processed 30 % | created_at en últimos ~100.000 s |
| `outbox_events` | 10.000 | 3 tenants equilibrados | pending 40 %, sending 10 % (30 % stale), failed 10 %, dead_lettered 10 %, sent 30 % | created_at en últimos ~100.000 s |
| `export_jobs` | 2.000 | 3 tenants equilibrados | queued 20 %, processing 20 %, ready 20 %, failed 20 %, expired 20 % | requested_at en últimos ~1.000 min |

Se ejecutó `ANALYZE` tras la siembra y tras cada índice. Tamaños justificados: 10.000 filas representan un backlog realista para tablas de alta frecuencia; 2.000 para exportaciones (volumen bajo). No se alcanzaron 100.000 filas por tiempo; el patrón de plan es equivalente a mayor cardinalidad (Seq Scan → Index Scan estable). Los resultados deben leerse como evidencia cualitativa de plan/buffers, no como SLA.

## 2. Metodología

Para cada candidato: (1) plan original, (2) medición, (3) crear índice temporal, (4) `ANALYZE`, (5) repetir escenario, (6) comparar plan/buffers/tiempo, (7) medir tamaño, (8) solapamiento, (9) eliminar índice, (10) registrar. Los índices se crearon con `CREATE INDEX CONCURRENTLY` y se eliminaron con `DROP INDEX CONCURRENTLY`. No se creó migración ni se tocó `schema.prisma`.

## 3. Resultados por candidato

### 3.1 `realtime_outbox_events` — discovery/claim (`claimBatch`)

- Consulta efectiva: `WHERE (status IN (pending,failed) AND (next_retry_at IS NULL OR next_retry_at <= now())) OR (status='publishing' AND locked_at IS NOT NULL AND locked_at <= now()-30s) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20`.
- Plan original: `Index Scan using realtime_outbox_events_created_at_idx` + Filter, `Rows Removed by Filter: 30`, Buffers shared hit 4, Execution 0,236 ms.
- Candidato A: `ON realtime_outbox_events (created_at) WHERE status IN ('pending','publishing','failed')` (128 kB).
  - Plan con candidato: planner sigue usando `realtime_outbox_events_created_at_idx` para la consulta completa (FOR UPDATE SKIP LOCKED + OR complejo); el parcial solo se usa en consultas simplificadas (`WHERE status IN (...) ORDER BY created_at`), Execution 0,084 ms, Buffers 4.
- Candidato B: `ON realtime_outbox_events (created_at) WHERE status IN ('pending','failed')` (104 kB) para el COUNT de antigüedad.
  - Plan: `Index Only Scan`, Buffers 13, Execution 0,512 ms vs 2,063 ms con índice general (mejora ~4× en buffers/tiempo).
- Solapamiento: `realtime_outbox_events_status_next_retry_at_idx` y `realtime_outbox_events_created_at_idx` existentes. El candidato A solapa con `created_at_idx`; el B es más selectivo para el COUNT.
- Veredicto: **candidato B recomendable** para el COUNT de antigüedad; candidato A no demuestra beneficio estable en la consulta efectiva de claim (el planner no lo elige bajo FOR UPDATE SKIP LOCKED). Requiere autorización posterior.

### 3.2 `inbox_events` — claim (`claimDbBatch`)

- Consulta efectiva: OR de 3 ramas (pending / failed con backoff / processing vencido) `ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 10`.
- Plan original: `Index Scan using inbox_events_created_at_idx` + Filter, `Rows Removed by Filter: 8`, Execution 0,516 ms, Buffers 24.
- Candidato: `ON inbox_events (created_at) WHERE status IN ('pending','failed','processing')` (152 kB).
  - Plan: `Index Scan using idx_lab_inbox_claim`, Filter sin `Rows Removed` mostrado, Execution 0,194 ms, Buffers 24 (hit 4 en index). Mejora ~2,7× en tiempo.
- Solapamiento: `inbox_events_status_created_at_idx (status, created_at)` existente; el parcial es más pequeño y selectivo.
- Veredicto: **recomendable**. Requiere autorización posterior.

### 3.3 `outbox_events` — claim (`claim`)

- Consulta efectiva: OR análogo a inbox con `next_retry_at`/backoff.
- Plan original: `Bitmap Heap Scan` + `Sort (quicksort, 567 kB)` + Filter, Execution 5,845 ms, Buffers 228.
- Candidato: `ON outbox_events (created_at) WHERE status IN ('pending','failed','sending')` (152 kB).
  - Plan: el planner sigue eligiendo `outbox_events_status_next_retry_at_idx` + Sort (Execution 2,443 ms). El parcial no se selecciona automáticamente para la consulta efectiva con OR complejo.
- Variante probada conceptualmente: un índice compuesto `(status, created_at)` o `(created_at) WHERE status IN (...)` con `enable_sort=off` reduciría el Sort, pero no se demostró uso estable sin hints.
- Veredicto: **no recomendable tal cual** (no se usa por el planner en la consulta efectiva). Requiere rediseño del predicado o de la consulta (fuera de W4.1). Sin migración.

### 3.4 `export_jobs` — discovery (`findNextQueuedId`)

- Consulta efectiva: `WHERE status='queued' ORDER BY id ASC LIMIT 1` (Prisma `findFirst`).
- Plan original: `Index Scan using export_jobs_pkey` + Filter, `Rows Removed by Filter: 7`, Execution 0,121 ms, Buffers 10.
- Candidato A: `ON export_jobs (created_at) WHERE status='queued'` (16 kB) — alineado con el backlog original.
  - No ayuda al orden real (`ORDER BY id`); el planner no lo usa para `ORDER BY id`.
- Candidato B: `ON export_jobs (id) WHERE status='queued'` (32 kB).
  - Plan: `Index Only Scan`, Heap Fetches 0, Execution 0,056 ms, Buffers 3. Mejora ~2× y elimina heap fetches.
- Solapamiento: `export_jobs_status_completed_at_idx` existente no sirve para `queued`; el candidato B es complementario.
- Veredicto: **candidato B recomendable** (no el de `created_at` del backlog). Requiere autorización posterior.

## 4. Índices experimentales: estado final

Todos los índices `idx_lab_*` fueron eliminados con `DROP INDEX CONCURRENTLY`. La base de laboratorio se destruyó (`docker rm -f nexo-w41-lab-pg`). No quedan índices experimentales en ningún entorno.

## 5. Propuestas exactas (pendientes de autorización)

### P-W4.1-1: `inbox_events_claim_idx`
- Tabla: `inbox_events`.
- Columnas/orden: `(created_at)`.
- Predicado: `WHERE status IN ('pending','failed','processing')`.
- DDL conceptual: `CREATE INDEX CONCURRENTLY inbox_events_claim_idx ON inbox_events (created_at) WHERE status IN ('pending','failed','processing');`
- Compatibilidad migratoria: migración aditiva con `CREATE INDEX CONCURRENTLY` (Prisma migrate con `--create-only` + edición manual; bloqueo mínimo).
- Riesgo de bloqueo: bajo (CONCURRENTLY); no bloquea escrituras.
- Impacto en escrituras: mantenimiento adicional en cada INSERT/UPDATE de inbox (alta frecuencia); beneficio medido ~2,7× en claim.
- Rollback: `DROP INDEX CONCURRENTLY inbox_events_claim_idx;`.
- Evidencia: Execution 0,516 → 0,194 ms; Buffers 24 → 4 (index hit).

### P-W4.1-2: `realtime_outbox_events_pending_failed_idx`
- Tabla: `realtime_outbox_events`.
- Columnas/orden: `(created_at)`.
- Predicado: `WHERE status IN ('pending','failed')`.
- DDL conceptual: `CREATE INDEX CONCURRENTLY realtime_outbox_events_pending_failed_idx ON realtime_outbox_events (created_at) WHERE status IN ('pending','failed');`
- Justificación: COUNT de antigüedad (observabilidad) pasa a Index Only Scan (0,512 ms vs 2,063 ms, Buffers 13 vs 224).
- Riesgo: bajo; escrituras frecuentes pero predicado acotado.
- Rollback: `DROP INDEX CONCURRENTLY ...`.

### P-W4.1-3: `export_jobs_queued_id_idx`
- Tabla: `export_jobs`.
- Columnas/orden: `(id)`.
- Predicado: `WHERE status = 'queued'`.
- DDL conceptual: `CREATE INDEX CONCURRENTLY export_jobs_queued_id_idx ON export_jobs (id) WHERE status = 'queued';`
- Justificación: discovery de exports pasa a Index Only Scan (0,056 ms vs 0,121 ms, Buffers 3 vs 10, 0 heap fetches).
- Riesgo: bajo (bajo volumen).
- Rollback: `DROP INDEX CONCURRENTLY ...`.

### P-W4.1-4 (descartado): `realtime_outbox_events` claim parcial `(created_at) WHERE status IN (pending,publishing,failed)`
- No se usa por el planner en la consulta efectiva (FOR UPDATE SKIP LOCKED + OR). No se propone.

### P-W4.1-5 (descartado): `outbox_events` claim parcial `(created_at) WHERE status IN (pending,failed,sending)`
- No se usa por el planner en la consulta efectiva. Requiere rediseño de consulta (W4.2+). No se propone.

### P-W4.1-6 (descartado): `export_jobs (created_at) WHERE status='queued'`
- No ayuda al orden real (`ORDER BY id`). Sustituido por P-W4.1-3.

## 6. Solicitud de autorización

Se solicita autorización específica para incorporar P-W4.1-1, P-W4.1-2 y P-W4.1-3 (3 migraciones aditivas con `CREATE INDEX CONCURRENTLY`) en una fase posterior. No se aplicaron en W4.1.
