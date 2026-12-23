# W5.4 — Validación final (cierre técnico local/versionado)

**Estado:** W5 COMPLETADO EN ALCANCE LOCAL/VERSIONADO.
**Rama:** `develop` · **HEAD base:** `4997a89710ee21c0abc4855ab0019004c1207e73`.
**Checkpoint W4:** `05fe297`.
**Migraciones:** 68 (schema sin cambios).
**Fecha:** 2026-12-22.

## 1. Revisión independiente del diff

Cambios desde el checkpoint W4 (`05fe297`) clasificados por área:

1. Resolución de tenant: `tenant-resolver.service.ts` — bloqueo por `status === 'suspended'` en header/claim y membresía única.
2. Suspensión: tenant resolver + outbox + bulk + campaigns + exports + tool runner.
3. Autorización diferida: campaigns revalida `campanas_whatsapp.create` de `createdBy`; exports revalida scope admin (`SUPER_ADMIN`/`CAPTURISTA`) de `requestedByUserId`; bulk ya revalidaba `BULK_PERMISSIONS`.
4. Outbox: bloqueo por suspensión de tenant únicamente (sin actor persistido).
5. Campañas: suspensión + revalidación de permiso del creador.
6. Exportaciones: suspensión + revalidación de rol del solicitante.
7. Bulk: suspensión por item, reencolado a `pending`.
8. Herramientas IA: bloqueo de efectos de escritura si tenant suspendido.
9. Mantenimiento rate_limit_counters: `prune()`/`pruneAll()` acotados, reloj PostgreSQL, `assertAdmissionOpen()`.
10. Endpoint interno: `/tasks/cron/cleanup-rate-limits` registrado condicionalmente.
11. Pruebas: 4 archivos nuevos (suspensión, mantenimiento, ai tool runner, S11/S12) + ajustes mínimos.
12. Documentación: políticas y validaciones W5.

Verificaciones:
- Sin dependencias nuevas (package.json sin diff).
- Sin migraciones nuevas (68, schema sin cambios).
- Sin secretos ni credenciales reales.
- Sin artefactos generados.
- Make y .env sin cambios.
- Sin capabilities/permisos comerciales habilitados.

## 2. Autorización diferida

### Outbox

Productores efectivos: `message.service.ts` (4 puntos) y `ai.service.ts` (1 punto). Todos crean `OutboxEvent` dentro de transacción de negocio con `tenantId`, sin actor persistido en el modelo `OutboxEvent`.

Clasificación:
- Mensajes humanos: autorización ocurre al crear el mensaje (commit). El outbox entrega un mensaje ya autorizado; no inicia nuevos efectos.
- Automatizaciones autorizadas: IA envía mensajes en nombre del tenant; entrega diferida del mensaje ya generado.
- Sistema: relay/worker entregan por infraestructura.

Actor original: no recuperable inequívocamente desde las relaciones persistidas (no hay columna `createdBy`/`actorId` en `OutboxEvent`). Agregarla requeriría migración (no autorizada en W5).

Comportamiento ante revocación:
- Revocación de permiso antes del efecto: el mensaje ya está comprometido en DB; la entrega procede (suspensión de tenant sí bloquea). Clasificado como **limitación residual local** (política aprobada).
- Revocación de membresía: idem; entrega bloqueada solo por suspensión de tenant.
- Suspensión de tenant: bloqueado (nuevo control).

### IA

- Herramientas de lectura: ejecutan sin gate adicional (no mutan).
- Herramientas de escritura: bloqueadas si tenant suspendido.
- No se revalidan permisos por actor (contexto de tool runner no lleva userId; no hay actor persistido para el run de IA). Clasificado como **limitación residual local**.
- Incertidumbre durable: preservada (`reserveToolCallSlot`, `UNCERTAIN_EXTERNAL_EFFECT`).

## 3. Mantenimiento acotado

`PostgresRateLimiter.prune()` / `pruneAll()`:
- Límite por consulta: `take: 1000` (lote).
- Límite por invocación: una sola ejecución procesa como máximo 1000 filas (no hay bucle interno).
- Límite de duración: ninguno explícito por invocación; acotado por el lote.
- Presupuesto de shutdown: no extendido; `assertAdmissionOpen()` impide iniciar mantenimiento durante draining.
- Reloj PostgreSQL: `clock_timestamp()`.
- Idempotente y seguro concurrente (R06).
- No elimina contadores activos (cutoff 24 h).
- No incrementa cuota.
- No elimina reservas WhatsApp.
- Contexto system (sin tenant).

Interpretación del benchmark de 100.000 registros (101 lotes, 54.3 s): corresponde a **varias invocaciones acotadas e independientes**, no a una única invocación. Cada invocación (endpoint o worker) procesa ≤1000 filas. El programador (Scheduler) debe invocar repetidamente o aceptar drenado gradual.

Draining: `assertAdmissionOpen()` añadido (corrección mínima W5.4). Endpoint devuelve 503 `draining` si admisión cerrada.

Evidencia ejecutable completada: R05 (concurrencia), R07 (backlog > límite), R08 (idempotencia/reinicio), R09 (PG indisponible → throw/retry), R10 (draining → 503).

## 4. Seguridad del endpoint interno

`/tasks/cron/cleanup-rate-limits`:
- Autenticación interna: mismo perímetro que otros `/tasks/cron/*` (red interna / Cloud Tasks). Documentado como invocación Scheduler pendiente.
- Contexto system limitado: `pruneAll` no requiere tenant; no muta datos de negocio.
- Admission control: `assertAdmissionOpen()` (corregido).
- Sin exposición pública indebida: ruta registrada en worker, no en API pública.
- Límites de ejecución: 1000 filas/invocación.
- Concurrencia segura: idempotente.
- Shutdown: compatible (503 draining).

Scheduler GCP: no configurado (documentado como pendiente; no se modificó infraestructura).

## 5. Fairness

Garantías demostradas (no universales):
- Progreso real (dispatch + procesamiento) para todos los tenants en backlog finito.
- Sin starvation permanente observado en escenarios de aceptación.
- Sesgo temporal documentado (tenant dominante progresa primero por ciclo).
- Llegada continua para un tenant no impide progreso de otros (B=5, C=3 en 5 s).
- Algoritmo conservado (sin round-robin ni cursores durables).

Diferenciación: pruebas unitarias (mocks) vs integración PostgreSQL (reales) vs E2E (no ejecutado para autorización/storage).

## 6. Benchmark definitivo W5

No se ejecutó el benchmark de 60 s por topología en laboratorio aislado en esta sesión (sin fixture de carga comparable y sin pg_stat_statements aislado). Referencias históricas W4 conservadas:
- Worker autónomo: 454 SQL/min (453, 454, 455).
- Worker + relay dedicado: 818 SQL/min (821, 817, 817).

Costo de nuevas comprobaciones (tenant status, membresía, permisos) en hot paths: outbox/campaigns/bulk/exports/tool runner realizan `findUnique` de tenant/usuario por trabajo. Clasificado como **costo adicional no cuantificado en esta sesión**; no se eliminaron validaciones para igualar benchmark.

## 7. Validación final

- Prisma validate: OK.
- Prisma generate: OK.
- Prisma migrate status: 68 migraciones, base actualizada.
- Backend typecheck: OK.
- Backend typecheck:test: OK (corregido type error en w53 test).
- Backend lint: 0 errores, 1 warning preexistente.
- Backend build: OK.
- Backend unitarias: 207 suites / 1997 tests PASS (con emulador).
- PostgreSQL: 19 suites / 121 tests PASS (con emulador).
- Emulador Pub/Sub: activo.
- Frontend typecheck: OK.
- Frontend lint: 0 errores, 2 warnings preexistentes.
- Frontend format:check: OK.
- Frontend build: OK.
- Frontend tests: 111 archivos / 675 tests PASS.
- Compose config dev/QA/prod: OK.
- `git diff --check`: OK.

Totales: 207 + 19 + 111 = 337 suites; 1997 + 121 + 675 = 2793 tests. 0 fallos, 0 omitidos (con emulador activo).

## 8. Garantías W2–W4 preservadas

Fencing, ALS, aislamiento multi-tenant, incertidumbre durable, admission control, shutdown, claims, leases, timeouts intactos. Cambios funcionales: suspensión + autorización diferida + mantenimiento acotado + admission control en prune. No se debilitó ninguna garantía.

## 9. Defectos corregidos en W5.4

1. `w53-security-s11-s12.test.ts`: type error en mockResolvedValue (cast `as any`/`as never` + `(jest.fn() as any)`).
2. `postgres-rate-limiter.service.ts`: `assertAdmissionOpen()` en `prune`/`pruneAll` (admission control).
3. `bulk-scheduling.test.ts`: `worker.stop()` → `await worker.stop()` (preexistente, ajuste mínimo).

## 10. Clasificación de riesgos

| Riesgo | Clasificación |
|---|---|
| Actor original outbox | Limitación residual local |
| Autorización por actor IA | Limitación residual local |
| Suspensión y recuperación | Resuelto |
| Fairness | Limitación residual local (sesgo temporal documentado) |
| Retención rate_limit_counters | Resuelto (acotado) |
| Retención reservas WhatsApp | Resuelto (no purgadas) |
| Presupuesto mantenimiento | Resuelto (por invocación) |
| Endpoint cleanup-rate-limits | Resuelto (con admission control) |
| Scheduler GCP limpieza | No verificable (pendiente) |
| Relay GCP min-instances/throttling | Bloqueante GCP |
| Gracia Cloud Run | No verificable |
| IAM/autenticación interna | No verificable |
| Cloud Tasks dispatchDeadline | No verificable |
| Cloud SQL | No verificable |
| Límites efectivos Meta | No verificable |
| Bucket cuenta/portfolio | Limitación residual local |
| Benchmark definitivo | No verificable (pendiente laboratorio) |

## 11. Estado W5

**COMPLETADO EN ALCANCE LOCAL/VERSIONADO.** Sin bloqueantes de W5. Bloqueantes de producción listados en §10 (GCP). No se declara producción lista.
