# W4_FINAL_VALIDATION.md — Validación definitiva W4 (W4.4)

**Estado:** W4.4 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD inicial:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.  
**Migraciones:** 68 (sin cambios).

## 1. Gate de scheduling bulk

Verificado en `backend/src/services/bulk/bulk-action-worker.service.ts`:
- `BULK_INTERVAL_MS = 1000` (cooldown entre lotes, sin cambios).
- `BULK_POLL_INTERVAL_MS = 5000` (polling en reposo, W4.3-R3).
- `setTimeout(run, BULK_POLL_INTERVAL_MS)` en `start()`.
- Cooldown preservado: `if (latest?.claimedAt && Date.now() - latest.claimedAt.getTime() < BULK_INTERVAL_MS) return [];`.
- `processJobById` intacto (usa `BULK_CRON_CHUNK_SIZE`).
- Shutdown: `clearTimeout(this.timer)` + `await this.inFlight`.

El nuevo intervalo controla exclusivamente el descubrimiento en reposo; el cooldown (1 s) preserva el throughput entre lotes.

Prueba focalizada: `bulk-scheduling.test.ts` (2/2 PASS).

## 2. Validación con carga real

Preflight bulk ejecutado: `processJobById` → `processed`, item `failed` (permisos), attemptNumber 1. Claim/fencing/tenant OK.

Benchmark definitivo:
- Worker autónomo: 454 SQL/min (453, 454, 455), realtime 120 SQL/min.
- Worker + relay dedicado: 818 SQL/min (821, 817, 817), realtime 480 SQL/min.

Referencias: W4.0 worker autónomo 783 SQL/min; worker + relay único 1143 SQL/min. Bulk candidato experimental 454 SQL/min (confirmado en código definitivo).

## 3. Decisión definitiva de bulk

**Opción A — Conservar.** Implementado en W4.3-R3. Criterios cumplidos: ahorro reproducible (−42 %), jobs procesados, sin degradación material del throughput entre lotes (cooldown preservado), claims/fencing/aislamiento intactos, sin duplicación, espera de descubrimiento cuantificada (+4 s).

## 4. Benchmark final

Ver §2. Medianas y rangos registrados. Tiempo SQL acumulado: ~15,5–18,2 ms (worker solo), ~19,2–38,9 ms (worker+relay).

## 5. Decisiones sobre otros candidatos

Aplazados (no implementados):
- Campañas 1→2 s, media 5→10 s, export 2→5 s.
- Índices inbox/realtime/export.
- Purga rate_limit_counters y reservas.
- Separación adicional de cuota por operación.
- Bucket cuenta/portfolio.

Conservados con configuración actual: delivery, realtime, inbox, outbox.

Motivos: beneficio marginal o requieren migración/autorización adicional.

## 6. Regresión integral

- Prisma validate: OK.
- Prisma generate: OK.
- Prisma migrate status: 68 migraciones, base actualizada.
- Backend typecheck: OK.
- Typecheck tests: OK.
- Backend lint: 0 errores, 1 warning preexistente.
- Backend build: OK.
- Suite backend unitaria: 204 suites, 1992 tests PASS, 2 skipped (postgres, sin DB).
- Suite frontend: 111 archivos, 675 tests PASS.
- Emulador Pub/Sub: activo en laboratorio.
- Frontend typecheck: OK.
- Frontend lint: 0 errores, 2 warnings preexistentes.
- Frontend format:check: OK.
- Frontend build: OK.
- Compose config dev: OK; QA/prod OK (con env).
- `git diff --check`: OK.
- 68 migraciones preservadas; `schema.prisma` sin cambios.

## 7. Garantías W2/W3 preservadas

Fencing, ALS, aislamiento multi-tenant, incertidumbre durable, admission control, shutdown, claims, leases, timeouts intactos. No se modificó código funcional salvo bulk polling (2 líneas). No se desactivó ninguna garantía.

## 8. Riesgos residuales

- Sesgo por orden de `id` en multi-tenant (W5).
- Relay GCP con min-instances=0 + throttling (bloqueante GCP).
- Gracia Cloud Run no verificada.
- Fairness por tenant (W5).
- Purga de contadores/reservas (W5).