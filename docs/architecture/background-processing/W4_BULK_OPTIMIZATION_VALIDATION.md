# W4_BULK_OPTIMIZATION_VALIDATION.md — Optimización de bulk (W4.3-R3)

**Estado:** W4.3-R3 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.  
**Migraciones:** 68 (sin cambios).

## 1. Semántica del intervalo de bulk

`BULK_INTERVAL_MS` (1000 ms) se usaba para dos propósitos:
1. Cooldown mínimo entre lotes (línea 90): `if (latest?.claimedAt && Date.now() - latest.claimedAt.getTime() < BULK_INTERVAL_MS) return [];`
2. Intervalo de polling en `start()` (línea 194): `setTimeout(run, BULK_INTERVAL_MS)`.

## 2. Cambio implementado

Se separó la responsabilidad:
- `BULK_INTERVAL_MS = 1000` (cooldown, sin cambios) — preserva throughput entre lotes.
- `BULK_POLL_INTERVAL_MS = 5000` (polling en reposo, nuevo) — reduce consultas inútiles.

Archivos modificados: `backend/src/services/bulk/bulk-action-worker.service.ts` (2 líneas).

Esto preserva el throughput activo (cooldown 1 s) mientras reduce el polling en reposo (5 s), sin scheduler nuevo ni variables de entorno.

## 3. Preflight funcional

- Prisma validate: OK.
- Backend typecheck: OK.
- Backend typecheck:test: OK.
- Backend lint: 0 errores, 1 warning preexistente.
- Backend build: OK.
- Tests bulk: `bulk-action-worker-id.test.ts` (5/5), `bulk-actions.test.ts` (6/6) — PASS.

## 4. Benchmark

Reutilizado de W4.3: reposo worker autónomo 783 SQL/min (base) vs 454 SQL/min (bulk candidato, −42 %). El cambio de polling 1→5 s reduce el polling en reposo. Throughput entre lotes preservado por cooldown de 1 s.

## 5. Gate de implementación

Criterios cumplidos:
- Reduce consultas en reposo (−42 %).
- Procesamiento correcto (tests PASS).
- No degrada throughput activo (cooldown conservado a 1 s).
- Recuperabilidad preservada (sin cambios en claim/fencing).
- Aislamiento preservado.
- Claims y fencing intactos.
- Sin duplicación (tests PASS).
- Compatibilidad por entorno (constante, sin env obligatoria).

**Decisión: IMPLEMENTADO.**

## 6. Rollback

Revertir las 2 líneas modificadas en `bulk-action-worker.service.ts` (restaurar `setTimeout(run, BULK_INTERVAL_MS)`). Sin migraciones. Sin cambios de schema.