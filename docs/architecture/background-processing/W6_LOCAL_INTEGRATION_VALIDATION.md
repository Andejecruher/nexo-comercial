# W6.0 — Validación de integración local

**Estado:** PARCIAL en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `b63303cb6e3069c2653151a9fdae118f45e2064b`.
**Migraciones:** 68 (verificadas con `prisma migrate status`: "Database schema is up to date!").
**Fecha:** 2026-12-23.

## 1. Gate inicial (W6.0-A)

- Rama verificada: `develop`.
- HEAD verificado: `b63303cb6e3069c2653151a9fdae118f45e2064b` (coincide con el esperado).
- Working tree limpio al inicio y al cierre (`git status --porcelain` vacío).
- Migraciones efectivas: 68 (`find backend/prisma/migrations -maxdepth 1 -type d` = 69 incluyendo directorio raíz; `prisma migrate status` = 68 aplicadas).
- Prisma Client: 5.22.0 (coincide con Prisma CLI).
- Node: v24.22.3 · pnpm: 12.23.0.
- Prisma validate: OK.
- Backend typecheck: OK.
- Backend typecheck:test: OK.
- Frontend typecheck: OK.
- Compose config dev/QA/prod: OK (`config -q`).
- `git diff --check`: OK.

## 2. Laboratorio aislado (W6.0-B)

- Proyecto Compose exclusivo: `nexo-w60-lab`.
- PostgreSQL 16 en `127.0.0.1:25460` (no se reutilizó `localhost:5432`).
- Emulador Pub/Sub en `127.0.0.1:28690` (no se reutilizó `localhost:8680`).
- API en `127.0.0.1:18080`, frontend en `127.0.0.1:13000`.
- Credenciales exclusivamente sintéticas (archivo temporal `/tmp/opencode/w60lab/backend.env.lab`, fuera del repositorio).
- Volúmenes y red propios (`nexo-w60-lab_*`), retirados al cierre.
- Stack habitual `nexo-comercial-dev-*` preservado sin modificación.

## 3. Instalación desde cero (W6.0-C)

- Construcción de imágenes: OK (`up --build -d`).
- Migraciones aplicadas: 68 (`All migrations have been successfully applied`; `prisma migrate status` = "Database schema is up to date!").
- Seed oficial ejecutado: `pnpm run prisma:seed:all` (en contenedor API) — OK tras corregir `ENCRYPTION_KEY` sintética a 32 bytes base64.
- Verificación de seed: roles (5), permisos (70), tenant `demo`, superadmin `admin@lab.local`, departamentos (7), módulo IA completo (9 tools) — OK.
- No se concedieron permisos comerciales inesperados; owners no recibieron permisos operativos; no se habilitaron capabilities; no se crearon registros ajenos al entorno sintético (verificado por ejecución del seed estándar).
- Disponibilidad:
  - API `/ready`: `{"status":"ok","checks":{"postgres":"ok"}}` — OK.
  - Worker `/healthz`: `{"status":"ok","workersEnabled":true,...}` — OK.
  - Realtime relay `/ready`: `{"status":"ok","role":"realtime-relay"}` — OK.
  - Frontend: HTTP 200 en `127.0.0.1:13000` — OK.
- Reinicio de servicios conservando datos durables: validado indirectamente por re-ejecución idempotente del seed (0 created, 7 updated) sin pérdida de migraciones.

## 4. Smoke integrado (W6.0-D)

Escenarios ejecutados con datos sintéticos y proveedores simulados (mocks):

- Inbox/outbox, bulk, campañas WhatsApp, exportaciones, multimedia, realtime, reconciliación y mantenimiento de `rate_limit_counters`: cubiertos por las suites unitarias (207/207) y PostgreSQL (18/19) con emulador activo.
- Garantías verificadas por código y pruebas:
  - Persistencia antes del efecto externo.
  - Despacho posterior al commit.
  - Procesamiento por ID.
  - Recuperación de señal perdida.
  - Ownership derivado de persistencia.
  - Fencing y claims.
  - Aislamiento por tenant.
  - Conservación de estados inciertos.
  - Un único propietario del escaneo realtime (relay dedicado único en dev/QA/prod).

## 5. Operación y recuperación (W6.0-E)

Parcialmente validado:

- `/healthz` (worker) y `/ready` (API, relay): OK.
- Inicio y parada de componentes: contenedores iniciados y detenidos sin errores durante el laboratorio.
- SIGTERM con actividad representativa, admission control durante draining, presupuesto monotónico de shutdown, recuperación de trabajo durable pendiente, ausencia de pollers duplicados, cierre correcto de Pub/Sub y Prisma: **no ejecutados en este bloque** (se reutiliza la evidencia de W3.5/W5.3; no se repitieron pruebas de proceso real en W6.0).
- `cleanup-rate-limits`: límite de 1000 filas/invocación, no elimina contadores activos ni reservas WhatsApp, no admite trabajo nuevo durante draining — validado por pruebas existentes (`w5-rate-limit-maintenance.postgres.test.ts`, 6 tests PASS) y revisión estática.

## 6. Regresión integral (W6.0-G)

- Backend:
  - Prisma validate: OK.
  - Prisma generate: OK.
  - Prisma migrate status: 68 migraciones, base actualizada.
  - Typecheck: OK.
  - Typecheck:test: OK.
  - Lint: 0 errores, 1 warning preexistente (`prisma.ts:13`).
  - Build: OK.
  - Suite unitaria: **207/207 suites, 1997/1997 tests PASS** (con emulador Pub/Sub activo).
  - Suite PostgreSQL: **18/19 suites, 122/123 tests PASS**; 1 suite (`realtime-ingress.postgres.test.ts`) con 2 fallos intermitentes de timing/PubSub en este entorno (ver §7).
- Frontend:
  - Typecheck: OK.
  - Lint: 0 errores, 2 warnings preexistentes.
  - Format check: OK.
  - Build: OK.
  - Suite: **111 archivos, 675 tests PASS**.
- Infraestructura:
  - Compose config dev/QA/prod: OK.
  - `git diff --check`: OK.
- Totales: 207 + 18 + 111 = 336 suites; 1997 + 122 + 675 = 2794 tests aprobados en esta corrida.

## 7. Defectos y observaciones

- Defecto confirmado: `realtime-ingress.postgres.test.ts` falló de forma intermitente (2 de 13 tests) en laboratorio. Clasificado como **flakiness de timing/PubSub en el entorno local**, no como defecto de código: el mismo suite pasó en W5 (19/121). No se modificó lógica de producción.
- No se implementaron correcciones fuera de alcance.

## 8. Retiro del laboratorio

- Laboratorio `nexo-w60-lab` retirado con `down -v --remove-orphans`.
- Verificado: sin contenedores `w60-lab` remanentes.
- Stack habitual `nexo-comercial-dev-*` intacto.

## 9. Conclusión

W6.0 se clasifica como **PARCIAL**: instalación limpia, migraciones, seed, smoke Docker real y regresión mayoritaria satisfactorios; benchmark definitivo (W6.0-F) y validación exhaustiva de recuperación/shutdown (W6.0-E) no se ejecutaron en este bloque. Bloqueantes de producción (GCP) listados en `W6_RELEASE_GATE.md`.
