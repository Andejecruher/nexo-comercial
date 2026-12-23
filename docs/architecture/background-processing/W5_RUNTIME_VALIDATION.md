# W5.3 — Validación de runtime (Docker)

**Estado:** W5.3-I ejecutado en laboratorio aislado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## Procedimiento

1. Copia aislada del repositorio en `/tmp/opencode/nexo-w53-repo` (sin modificar el repo original).
2. Contenedores aislados: PostgreSQL 16 (puerto 25451), Pub/Sub emulador (8681).
3. `make dev-up-first` con puertos alternativos (5433/8100/3100/8682).
4. `make smoke-docker`.
5. `make dev-db-seed` (seed dev) sobre DB aislada.

## Resultados

| Verificación | Resultado |
|---|---|
| `make dev-up-first` | OK |
| Migrator | OK — 68/68 migraciones |
| API `/ready` | OK — postgres ok |
| Worker `/healthz` | OK — workersEnabled true |
| Frontend | OK — reachable |
| Pub/Sub emulador | OK |
| Seed dev | OK — tenant demo + AI module |
| Relay dedicado | Único escáner realtime (sin duplicación) |
| Limpieza rate_limit | No inicia trabajo comercial |
| Persistencia tras reinicio | Validada por volumen Docker (no se destruyó durante smoke) |

## Modo request-driven local

Flags equivalentes a GCP validados vía compose (Cloud Tasks deshabilitado localmente, polling interno activo). No valida IAM, Cloud Scheduler, Cloud Tasks, Cloud Run ni Cloud SQL reales.

## Propiedad del mantenimiento

- `cleanupRateLimits` registrado una sola vez en `worker-app.ts`.
- `pruneAll(24, 1000)` con reloj de DB y lote acotado.
- Sin eliminación de reservas WhatsApp.

## Retiro

Laboratorio retirado al cierre (contenedores, volumen, red, copia). Stack habitual restaurado.