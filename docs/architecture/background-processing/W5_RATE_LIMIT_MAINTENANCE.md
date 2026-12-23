# W5.2 — Mantenimiento de rate_limit_counters

**Estado:** W5.2 ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Método prune() existente

`PostgresRateLimiter.prune(scope, olderThanHours = 24)` y `pruneAll(olderThanHours = 24, limit = 1000)`.

- **Scope:** por scope o todos los scopes.
- **Cutoff:** 24 h (ampliamente superior a la ventana máxima de ~15 min).
- **Reloj:** `clock_timestamp()` de PostgreSQL (evita desfase de reloj).
- **Lote:** 1000 registros por ejecución.
- **Idempotente:** sí. Re-ejecutar no causa errores.
- **Concurrente:** seguro. Dos ejecuciones concurrentes eliminan el mismo conjunto sin duplicación.

## 2. Owner del mantenimiento

- **Worker** (`worker.ts`): `cleanupRateLimits: () => rateLimiter.pruneAll(24, 1000)`.
- Registrado en `worker-app.ts` como ruta `/tasks/cron/cleanup-rate-limits`.
- No se introdujo scheduler nuevo ni polling frecuente.
- Reutiliza el mecanismo existente de cron routes.

## 3. Condiciones de eliminación

Un contador es elegible para eliminación si `windowStart < now - 24h`. Esto garantiza que la ventana ya expiró (máxima ventana ~15 min << 24 h).

## 4. Validación

- R01: contador activo permanece. PASS.
- R02/R03: contador expirado eliminado, frontera determinista. PASS.
- R04: múltiples scopes manejados independientemente. PASS.
- R06: dos ejecuciones concurrentes idempotentes. PASS.
- R15: re-ejecución sobre conjunto vacío retorna 0. PASS.
- R16: usa contexto system (sin tenant). PASS.