# W5.1-B2-B — Benchmark de fairness

**Estado:** B2-B ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Nota sobre referencias W4

Las cifras de referencia W4 (worker autónomo 454 SQL/min, worker + relay 818 SQL/min) no se reutilizan como resultados actuales. No se ejecutó un benchmark comparable nuevo en B2-B (no se modificó código de fairness).

## 2. Costo SQL del reconciliador (observado en tests)

- Inbox: 1 query SELECT + N dispatch (maxPerType, pageSize).
- Outbox/Realtime/Export/Campaign/Bulk/Media: 1 query SELECT por tipo.
- Batch windows: 1 query raw SQL con UNION ALL.
- Total por reconciliación: ~8-9 queries SELECT + dispatch.

## 3. Conclusión

No se implementó optimización de fairness. El comportamiento actual se conserva. No se requiere benchmark antes/después porque no hubo cambio de código. Las garantías W2-W4 se preservan (ver regresión integral).