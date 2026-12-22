# W4_SQL_OPTIMIZATION.md — Optimización SQL basada en evidencia (W4.1)

**Estado:** W4.1 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68 (sin cambios).  
**Fecha:** 2026-12-22.

## 1. Alcance y resultado

W4.1 autorizó análisis SQL, fixtures reproducibles, experimentos de índices en PostgreSQL desechable, optimizaciones funcionales de bajo riesgo y pruebas. No se autorizó crear migraciones ni modificar `schema.prisma`. **Resultado: no se modificó código funcional.** Todas las consultas analizadas se consideran adecuadas con el esquema actual; los beneficios medibles dependen de índices candidatos que requieren autorización posterior específica (ver `W4_INDEX_EXPERIMENTS.md`). No se declaran mejoras de SQL/min sobre la línea base W4.0.

## 2. Inventario de consultas analizadas

| Procesador | Consulta principal | Necesaria para ejecutar trabajo | Necesaria para recuperar | Observabilidad | Repetición sin valor nuevo | Veredicto |
|---|---|---|---|---|---|---|
| Realtime relay | `claimBatch` UPDATE…FOR UPDATE SKIP LOCKED (20) | Sí | Sí (publishing vencido) | No | No | Conservar |
| Realtime relay | `updateBacklogGauges` COUNT + MIN(created_at) | No | No | Sí (gauge) | Sí en cada ciclo vacío | Conservar (métrica); índice candidato |
| Inbox | `claimDbBatch` (pending/failed/processing) | Sí | Sí (lease vencido) | No | No | Conservar; índice candidato |
| Inbox | `claimInboxEvent` (por id) | Sí (adaptador) | No | No | No | Conservar |
| Outbox | `claim` análogo inbox | Sí | Sí | No | No | Conservar; índice candidato |
| Campañas | `findMany status IN (queued,running,needs_review)` | Sí | Sí | No | Sí cuando no hay elegibles | Conservar filtro; sin cambio de estado |
| Campañas | `processCampaign` recipients queued | Sí | No | No | No | Conservar |
| Bulk | `tick` (count running, latest claimedAt, findMany pending) | Sí | Sí (uncertain por lease) | No | Advisory lock por tick | Conservar (concurrencia) |
| Export | `findNextQueuedId` status='queued' | Sí | No | No | No | Conservar; índice candidato |
| Export | `reconcile` listExpired (OR) | Sí (rescate) | Sí | No | No | Conservar |
| Media | claim processing | Sí | Sí | No | No | Conservar (índice adecuado) |
| Reconciliador | barrido 5 familias | No (rescate) | Sí | No | Sí en reposo | Conservar (es el rescate) |

## 3. Decisiones funcionales

- No se eliminó ninguna consulta de COUNT/métrica sin confirmar consumidores: `updateBacklogGauges` alimenta `outbox_pending_count` y `outbox_oldest_pending_age_seconds`, consumidos por observabilidad/métricas. Se conserva.
- No se alteró orden contractual de publicación (`ORDER BY created_at` en realtime/outbox/inbox): se preserva at-least-once y fairidad por llegada.
- No se introdujo salida anticipada que omita trabajo: los early returns existentes (`rows.length === 0`) ya cubren el caso vacío sin pérdida.
- No se dividió/reescribió ningún claim: se mantuvo atomicidad `FOR UPDATE SKIP LOCKED` y fencing.

## 4. Consultas descartadas para cambio

- Reordenar `claimBatch` por `id` en lugar de `created_at`: rompería orden de publicación contractual. Descartado.
- Eliminar el COUNT de antigüedad del realtime: consumidores de métricas. Descartado.
- Saltar `updateBacklogGauges` cuando se reclamaron filas: el gauge debe reflejar el backlog residual. Descartado.
- Aumentar intervalos de polling: fuera de alcance (W4.2).

## 5. Separación de dependencias

- Optimizaciones que funcionan con el esquema actual: ninguna adicional (las consultas existentes ya son adecuadas).
- Optimizaciones que dependen de índice candidato: partial indexes de `realtime_outbox_events`, `inbox_events`, `outbox_events`, `export_jobs` (ver `W4_INDEX_EXPERIMENTS.md`). No se incorporó código que dependa de ellos.

## 6. Evidencia de equivalencia funcional

Al no modificarse código, la equivalencia funcional se mantiene por construcción: las consultas, planes de ejecución, estados y contratos son idénticos a W4.0. Las suites existentes (2777 tests) siguen siendo la evidencia de no regresión. Ver `W4_SQL_VALIDATION.md`.
