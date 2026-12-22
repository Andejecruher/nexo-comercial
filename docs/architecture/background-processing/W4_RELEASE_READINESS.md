# W4_RELEASE_READINESS.md — Cierre técnico W4 (W4.4)

**Estado:** W4 cerrado en alcance local/versionado.  
**Rama:** `develop`.  
**Migraciones:** 68.  
**Tests:** backend 1992 PASS (2 skipped), frontend 675 PASS.  
**Optimización aplicada:** bulk polling 1→5 s (cooldown preservado).  
**Optimizaciones aplazadas:** campañas, media, export, índices, purgas, cuota.

## Compatibilidad

- Docker: Compose config dev/QA/prod OK.
- Make: sin cambios.
- .env: sin cambios.
- Seeders: sin cambios.

## Bloqueantes GCP

- Relay dedicado con min-instances=0 + cpu-throttling (no garantiza escaneo continuo).
- Gracia Cloud Run no declarada (SHUTDOWN_TIMEOUT_MS=15s puede excederla).

## Evidencia

- `W4_FINAL_VALIDATION.md`, `W4_BULK_OPTIMIZATION_VALIDATION.md`, `PERFORMANCE_BENCHMARK.md`, `TESTING.md`, `ROLLBACK_PLAN.md`.

## Checkpoint Git

Ver §10 del task W4.4. Commit local autorizado tras gates. Sin push/merge/despliegue.