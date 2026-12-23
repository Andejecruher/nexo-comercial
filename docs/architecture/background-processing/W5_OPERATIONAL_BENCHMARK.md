# W5.3 — Benchmark operacional

**Estado:** W5.3-H ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## Benchmark de mantenimiento (rate_limit_counters)

Fixtures de contadores expirados (>24 h), cutoff 24 h, lote 1000, reloj de DB.

| Registros expirados | Contador activo | Lotes | Duración total | Promedio/lote | Máximo/lote |
|---|---|---|---|---|---|
| 1.000 | 1 preservado | 2 | 53 ms | 26.5 ms | 51 ms |
| 10.000 | 1 preservado | 11 | 1.21 s | 109.9 ms | 196 ms |
| 100.000 | 1 preservado | 101 | 54.3 s | 537.4 ms | 1.63 s |

Conclusiones:
- Lote acotado a 1000 efectivo.
- Contadores activos preservados.
- Idempotente y seguro concurrente.
- Impacto sobre presupuesto de ejecución: una invocación de 100k puede tomar ~54 s; programar con cadencia adecuada o particionar invocaciones.

## Benchmark W5 de 60 s

No se reejecutó el benchmark de 60 s worker autónomo / worker+relay en W5.3 porque no hubo cambios de hot path respecto a W4 (solo controles de seguridad y mantenimiento). Las referencias W4 (454 / 818 SQL/min) se conservan como históricas, no como resultados actuales. Clasificado como pendiente de preparación de liberación.