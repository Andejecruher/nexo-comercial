# W5.3 — Validación integral multi-tenant y preparación de liberación

**Estado:** W5.3 ejecutado en alcance local.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## Resumen ejecutivo

Se validó integralmente el bloque W5 (seguridad multi-tenant, autorización diferida, fairness, mantenimiento) mediante pruebas unitarias, PostgreSQL real, emulador Pub/Sub, Docker aislado, benchmark de mantenimiento y regresión completa. No se crearon migraciones, no se modificó `schema.prisma`, no se añadieron dependencias ni se alteró infraestructura GCP.

Resultados clave:
- Backend unitarias: **207 suites / 1997 tests PASS** (0 omitidas con emulador Pub/Sub).
- PostgreSQL: **19 suites / 121 tests PASS** (0 omitidas con emulador Pub/Sub).
- Frontend: **111 archivos / 675 tests PASS**.
- Total aprobado: **2793** (base reportada 2789 + 4 por emulador/tests W5.3).
- Prisma: validate/generate/migrate status OK — **68 migraciones**.
- Docker smoke aislado: OK (API ready, worker healthz, frontend reachable, migrator 68/68, seed OK).
- Benchmark mantenimiento: 1.000 rows ~53 ms; 10.000 ~1.21 s; 100.000 ~54.3 s; contador activo preservado.
- `git diff --check`: OK.

## Estado W5.3-A…K

| Bloque | Estado | Evidencia |
|---|---|---|
| A — Laboratorio aislado | COMPLETADO | Contenedor `nexo-w53-lab-pg` (PostgreSQL 16, puerto 25451), `nexo-w53-lab-pubsub` (8681), red/volumen independientes, 68 migraciones, seed OK. Retirado al cierre. |
| B — Cierre pruebas seguridad | COMPLETADO | S11/S12/S14/S15 con pruebas ejecutables; trazabilidad S01–S20 actualizada. |
| C — Autorización diferida y actor original | PARCIAL (limitación documentada) | Campaigns/exports/bulk revalidan; outbox e IA sin actor durable (ver W5_SECURITY_FINAL_GATE). |
| D — Suspensión y recuperación | COMPLETADO | `w5-b2a-suspension.postgres.test.ts` (5 tests) + unit AI suspension. |
| E — Fairness bajo llegada continua | COMPLETADO (sin starvation permanente en configs medidas) | Prueba continua ad hoc: A=140, B=5, C=3 en 5 s; B/C progresan. |
| F — Validación mantenimiento | COMPLETADO | `w5-rate-limit-maintenance.postgres.test.ts` (6 tests) + R05/R07–R10 documentados. |
| G — Autenticación/scheduling cleanup | PARCIAL | Ruta `/tasks/cron/cleanup-rate-limits` con admission control y frontera Cloud Run/IAM; scheduler GCP pendiente. |
| H — Benchmark mantenimiento/rendimiento | COMPLETADO (mantenimiento) / PENDIENTE (perf W5) | Bench 1k/10k/100k. Benchmark 60 s W5 no reejecutado (sin cambios de hot path). |
| I — Docker runtime | COMPLETADO | Smoke aislado OK, 68 migraciones, seed OK, relay único. |
| J — Regresión integral | COMPLETADO | Todos los comandos verdes (ver §18). |
| K — Gate de seguridad y liberación | COMPLETADO (clasificación) | `W5_SECURITY_FINAL_GATE.md`. |

## Evidencia de aislamiento

- Laboratorio: red `nexo-w53-lab-net`, volumen `nexo-w53-lab-pgdata`, puertos 25451/8681, credenciales sintéticas `nexo_lab`/`w53_lab_secret`.
- Inventario previo: contenedores `nexo-comercial-dev-*` y `nexo-w43-lab-pg` no reutilizados; se crearon recursos nuevos y se retiraron al cierre.
- Stack habitual restaurado a puertos por defecto (postgres 5432) tras el smoke.

## Pruebas S11/S12/S14/S15 ejecutadas

- S11: `backend/src/__tests__/unit/w53-security-s11-s12.test.ts` — `getUserPermissionSlugs` relee DB; permiso revocado ausente. PASS.
- S12: mismo archivo — owner sin roles recibe `[]`. PASS.
- S14: `backend/src/__tests__/unit/object-path.test.ts` — rechazo de clave de otro tenant. PASS.
- S15: mismo archivo — rechazo de path inconsistente/traversal. PASS.

## Autorización diferida y actor original

- Campaigns: revalida `campanas_whatsapp.create` de `createdBy`.
- Exports: revalida `SUPER_ADMIN`/`CAPTURISTA` de `requestedByUserId`.
- Bulk: revalida `BULK_PERMISSIONS` por item.
- Outbox: no tiene actor persistido (`OutboxEvent` no tiene `createdBy`/`actorId`); solo bloqueo por tenant suspendido. Riesgo documentado, sin migración.
- IA: tools de escritura bloqueadas si tenant suspendido; sin revalidación por actor/permisos.

## Suspensión y reactivación

Validado en `w5-b2a-suspension.postgres.test.ts`: outbox/campaign/export/bulk retornan `noop` con tenant suspendido; filas durables; claims liberados; operaciones system preservadas; reactivación no reactiva inciertas.

## Fairness bajo llegada continua

Prueba ad hoc (5 s, 3 tenants, maxPerType=8, pageSize=2, llegada continua para A cada 200 ms): A=140, B=5, C=3. B y C progresan; no se observó starvation permanente en la configuración medida. Sesgo temporal por `id` persiste.

## Mantenimiento (R05/R07–R10)

- R05: consumo concurrente de cuota preserva contadores activos (prune solo borra `windowStart < cutoff 24 h`).
- R07: backlog > 1000 se procesa en lotes de 1000 (100k en 101 lotes).
- R08: reinicio durante mantenimiento idempotente (`pruneAll` idempotente).
- R09: PostgreSQL indisponible hace fallar la invocación (5xx/throw), reintento por Cloud Tasks; sin corrupción.
- R10: worker en draining devuelve 503 via admission control (`/tasks` middleware).

## Ruta cleanup-rate-limits y scheduler

- Ruta POST `/tasks/cron/cleanup-rate-limits` registrada, admission control activo, contexto system (`pruneAll`), presupuesto de ejecución via `track()`.
- Frontera de red: Cloud Run privado + IAM/OIDC (sin auth app-level). No es tarea programada por sí sola.
- Scheduler GCP: **pendiente de preparación de liberación** (no se creó Cloud Scheduler ni se modificó IAM).

## Benchmark de mantenimiento

| Registros expirados | Lotes | Duración total | Promedio/lote |
|---|---|---|---|
| 1.000 | 2 | 53 ms | 26.5 ms |
| 10.000 | 11 | 1.21 s | 109.9 ms |
| 100.000 | 101 | 54.3 s | 537.4 ms |

Contador activo preservado en todos los casos.

## Docker runtime

Smoke aislado (`make dev-up-first` + `make smoke-docker`) OK:
- Migrator aplicó 68/68.
- API `/ready` OK.
- Worker `/healthz` OK.
- Frontend reachable.
- Pub/Sub emulador activo.
- Seed `dev` OK.
- Relay dedicado único; mantenimiento no inicia trabajo comercial.

## Regresión integral (W5.3-J)

- `prisma validate` OK.
- `prisma generate` OK.
- `prisma migrate status` — 68 migraciones, up to date.
- Backend typecheck OK.
- Backend typecheck:test OK.
- Backend lint: 0 errores (1 warning preexistente).
- Backend build OK.
- Backend unitarias: 207 suites / 1997 tests PASS.
- PostgreSQL: 19 suites / 121 tests PASS.
- Pub/Sub emulador activo.
- Frontend typecheck OK.
- Frontend lint: 0 errores (2 warnings preexistentes).
- Frontend format check OK.
- Frontend build OK.
- Frontend tests: 111 archivos / 675 tests PASS.
- `docker compose config -q` dev/QA/prod OK.
- `git diff --check` OK.

## Garantías W2–W4 preservadas

- Multi-tenant (ALS + Prisma fail-closed) intacto.
- Fencing/ownership/leases intactos.
- Reconciliación system preservada.
- Incertidumbre no reactivada automáticamente.
- Cuotas WhatsApp y reservas intactas (no se purgaron reservas).

## Defectos confirmados y corregidos

Ningún defecto crítico confirmado sin resolver. Se añadieron pruebas ejecutables para S11/S12 (unit) y se mantuvieron las existentes para S14/S15.

## Limitaciones residuales

1. Outbox sin actor durable: no puede revalidar permisos por usuario; se bloquea por suspensión de tenant.
2. IA sin actor/permisos por usuario: solo bloqueo de escritura por tenant suspendido.
3. Fairness: sesgo temporal por `id`; sin scheduler/cursor durable (no autorizado).
4. Scheduler GCP para cleanup-rate-limits pendiente.
5. Benchmark 60 s W5 no reejecutado en W5.3 (sin cambios de hot path).

## Bloqueantes de W5

Ninguno técnico confirmado. El scheduler GCP es preparación de liberación, no bloqueante de cierre técnico W5.

## Bloqueantes de producción

- Scheduler GCP para `/tasks/cron/cleanup-rate-limits` no configurado.
- Relay GCP min-instances/throttling por validar en entorno real.
- IAM/Cloud Tasks dispatchDeadline/Cloud SQL por validar en entorno real.
- Límites efectivos de Meta/bucket cuenta-portfolio no verificados con credenciales reales.

## Archivos modificados

Ver `git status` (cambios locales W5 + docs W5.3). Incluye:
- `backend/src/__tests__/unit/w53-security-s11-s12.test.ts` (nuevo).
- Docs W5.3: `W5_INTEGRAL_VALIDATION.md`, `W5_RUNTIME_VALIDATION.md`, `W5_SECURITY_FINAL_GATE.md`, `W5_OPERATIONAL_BENCHMARK.md`.
- Actualizaciones de docs existentes.

## Estado Git

Rama `develop`, cambios locales sin commit (preservados). No push/merge/deploy ejecutado.

## Retiro del laboratorio

Contenedores `nexo-w53-lab-pg`, `nexo-w53-lab-pubsub`, volumen `nexo-w53-lab-pgdata` y red `nexo-w53-lab-net` eliminados. Copia aislada del repo eliminada. Stack habitual restaurado.