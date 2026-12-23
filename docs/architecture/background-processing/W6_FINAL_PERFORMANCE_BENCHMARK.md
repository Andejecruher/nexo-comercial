# W6.0-F — Benchmark definitivo

**Estado:** EJECUTADO en alcance local.
**Rama:** `develop` · **HEAD:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Laboratorio:** `nexo-w6r2-lab` (PostgreSQL 16 `127.0.0.1:25480`, Pub/Sub `127.0.0.1:28720`, `pg_stat_statements`, 68 migraciones). Retirado al cierre.
**Fecha:** 2026-12-23.

## 1. B01 — Worker autónomo (reposo)

3 muestras de 60 s, embebido activo, tablas vacías.

| Muestra | SQL/min | SQL acumulado (ms) | Realtime SQL/min | CPU (ticks) | RSS (MB) |
|---:|---:|---:|---:|---:|---:|
| 1 | 456 | 41,73 | 122 | 158 | ~161 |
| 2 | 454 | 47,12 | 120 | 124 | ~161 |
| 3 | 457 | 16,45 | 120 | 56 | ~162 |
| Mediana | 456 | 41,73 | 120 | — | ~161 |

Categorías (medianas): bulk 48, campaigns 60, outbox 60, media 36, export 30, realtime 120, transactions 24, other 76.

## 2. B02 — Worker + relay dedicado (reposo, embebido deshabilitado)

3 muestras de 60 s, relay dedicado único escáner.

| Muestra | SQL/min | SQL acumulado (ms) | Realtime SQL/min | CPU worker/relay (ticks) | RSS worker/relay (MB) |
|---:|---:|---:|---:|---:|---:|
| 1 | 820 | 68,90 | 481 | 124 / 163 | ~206 / ~156 |
| 2 | 813 | 50,22 | 478 | 127 / 139 | ~161 / ~128 |
| 3 | 814 | 25,66 | 478 | 59 / 52 | ~161 / ~129 |
| Mediana | 814 | 50,22 | 478 | — | ~161 / ~128 |

Categorías (medianas): bulk 48, campaigns 60, outbox 60, media 36, export 30, realtime 478, transactions 24, other 78.

Explicación de la diferencia entre escenarios: B02 añade el escáner dedicado de realtime (~478 SQL/min) sobre B01 (~120 SQL/min embebido). El incremento total (+358 SQL/min) corresponde al relay dedicado descontando el embebido del worker que deja de ejecutarse. El resto de categorías (bulk, campaigns, outbox, media, export, transactions) se mantiene equivalente entre escenarios.

## 3. Comparación con referencias

| Escenario | W0 | W4 | W6.0-R preliminar | W6.0-R2 |
|---|---:|---:|---:|---:|
| Worker autónomo | 889 | 454 | 343 (1 muestra) | 456 (mediana, 3 muestras) |
| Worker + relay dedicado | 1368 | 818 | 818 (1 muestra) | 814 (mediana, 3 muestras) |

B01 (456) coherente con W4 (454) tras la optimización de bulk polling 1→5 s. B02 (814) coherente con W4 (818). No se implementaron nuevas optimizaciones.

## 4. B03 — Carga activa (procesador bulk)

Benchmark de procesador (integración con PostgreSQL real), no E2E Docker.

Preflight (C01): 1 tenant, 1 actor autorizado, 1 item. Claim adquirido, operación de dominio ejecutada, autorización diferida ejercitada, resultado exitoso persistido (`status=succeeded`). PASS.

Carga (C02): 3 tenants × 30 items (90 items), `BulkActionWorker` real, dobles solo en fronteras externas.

- Items finalizados exitosamente: 90 (+1 preflight).
- Items fallidos: 0. Backlog restante: 0 (pending 0, running 0, uncertain 0).
- Ticks: 18. Duración: 12,289 s. Throughput: 7,32 items/s.
- Progreso por tenant: 30/30, 30/30, 30/30.
- Latencias (n=91): p50 6,808 s, p95 12,288 s, p99 12,288 s (dominadas por cooldown de 1 s entre lotes).

Nota: n=91 incluye el item de preflight (C01: 1 tenant, 1 actor, 1 item) además de los 90 items de carga (C02: 3 tenants × 30). Los 90 items de carga finalizaron exitosamente (90/90). No se alteraron resultados originales.
- Autorización diferida ejercitada por item (`AuthorizationService.getUserPermissionSlugs`).

Costo de comprobaciones W5: las validaciones de suspensión/membresía/permisos en hot paths (outbox, campaigns, bulk, exports, tool runner) realizan `findUnique` adicionales por trabajo; no se eliminaron para igualar el benchmark. Bulk revalida permisos por item (`BULK_PERMISSIONS`).

## 5. Conclusión

Benchmark definitivo actual registrado con muestras suficientes. Sin cambios funcionales. Sin nuevas optimizaciones.
