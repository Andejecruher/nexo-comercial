# W3_DOCKER_SMOKE_VALIDATION.md — Validación Docker, Make y bootstrap (W3.5-A/B/C)

**Estado:** W3.5 COMPLETADO en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb`
**Fecha:** 2026-12-22.

## 1. Laboratorio aislado (W3.5-A)

### Inventario previo y proyecto independiente

- Proyecto Compose de laboratorio: `nexo-w35-9f3a-lab`.
- Contenedores propios: `nexo-w35-9f3a-lab-postgres-1` (PostgreSQL 16, `127.0.0.1:25432`) y `nexo-w35-9f3a-lab-pubsub-emulator-1` (`127.0.0.1:28680`).
- Red propia: `nexo-w35-9f3a-lab_default`; volumen propio: `nexo-w35-9f3a-lab_w35_9f3a_postgres_data`.
- Bases independientes: `nexo_w35`, `nexo_w35_tests`, `nexo_w35_bench`, `nexo_w35_fault` (migraciones aplicadas: 68).
- Credenciales sintéticas (`nexo_w35` / `w35syntheticpass`, tokens/JWT/WhatsApp sintéticos, ADC sintético). No se usaron credenciales reales ni se modificó el `.env` habitual del repositorio.
- Puertos `127.0.0.1:25432` y `127.0.0.1:28680` no colisionan con el stack habitual (`5432`/`8680`). No se reutilizaron `localhost:5432` ni `localhost:8680`.
- Inventarios de control (no versionados): `/tmp/opencode/w35lab/inventory-pre-{containers,images,networks,volumes}.txt`.

El stack habitual permaneció intacto durante la validación: `nexo-comercial-dev-api-1`, `nexo-comercial-dev-worker-1`, `nexo-comercial-dev-frontend-1`, `nexo-comercial-dev-migrator-1`, `nexo-comercial-dev-pubsub-init-1` seguían en el mismo estado (`Exited (0)`), `nexo-comercial-dev-postgres-1` (`healthy`), `nexo-comercial-dev-pubsub-emulator-1` y `nexo-comercial-dev-realtime-relay-1` (`Up`); el contenedor preexistente `nexo-pg` (`Created`) no se tocó. El proyecto Compose configurado para el stack habitual sigue siendo `nexo-comercial-dev` con `docker-compose.dev.yml`.

### Retiro del laboratorio y evidencia final

Al cerrar la validación se retiraron únicamente los recursos creados por W3.5 (`nexo-w35-9f3a-lab-*`: contenedores, red, volumen e imágenes asociadas si las hubo), sin ejecutar `docker system prune` ni comandos destructivos globales. La evidencia final de inventario post-retiro se registra en §6.

## 2. W3.5-B · Validación Docker y Make real

Se trabajó sobre una copia aislada del repositorio en `/tmp/opencode/w35lab/dev-copy-2`, con proyecto Compose `nexo-w35-9f3a-smoke`, `.env` sintético en la copia y archivos Compose versionados sin modificar. Los logs crudos están en `/tmp/opencode/w35lab/smoke-*.log`.

### Secuencia ejecutada

1. `make dev-up-first` → `docker compose -f docker-compose.dev.yml up --build -d`.
   - Construyó las imágenes reales: `nexo-w35-9f3a-smoke-api`, `-worker`, `-realtime-relay`, `-frontend`, `-migrator`, `-pubsub-init`.
   - Creó red y volúmenes aislados; PostgreSQL 16 quedó `Healthy`.
   - `migrator` aplicó las 68 migraciones sobre una base vacía; `pubsub-init` terminó (`Exited`), API quedó `Healthy`, worker/relay/frontend arrancaron.
   - **Confirmado:** `make dev-up-first` **no ejecuta seeders**.
2. Verificación de servicios:
   - API: `GET /ready` → 200 `{"status":"ok","checks":{"postgres":"ok"}}`.
   - Worker: `GET /healthz` → 200 `{"status":"ok","workersEnabled":true,"internalPollingDisabled":false,"backgroundExecutionBackend":"polling"}`.
   - Frontend accesible por HTTP 200; relay con `/ready` OK (verificado en el smoke; no se guardó cuerpo completo en log versionable).
3. Reinicio de contenedores (`docker compose restart` sobre api/worker/relay/frontend): los cuatro contenedores volvieron a `Started`; healthchecks y readiness se restablecieron.
4. `make dev-db-seed` (flujo explícito de seeders):
   - Levanta PostgreSQL, ejecuta `compose run --rm migrator` (sin pendientes) y `compose run --rm api pnpm run prisma:seed:all`.
   - Datos sintéticos generados: 837 colonias, 5 roles (`SUPER_ADMIN`, `COORDINADOR`, `CAPTURISTA`, `OPERADOR_CHAT`, `LIDER`), 70 permisos, 141 asignaciones rol-permiso, 1 tenant de prueba, 7 departamentos y 1 superadmin sintético.
   - Conteos post-seed: `tenants=1 roles=5 permissions=70 role_permissions=141 neighborhoods=837 departments=7 users=1`.
5. `make smoke`: `docker compose config -q` dev/QA/prod OK + `test -f deploy/Caddyfile` OK, exit 0.
6. Persistencia entre ciclos: `make dev-down` (`docker compose down`, conserva volúmenes) y segundo `make dev-up-first`; el migrador reportó `No pending migrations to apply` y los datos sembrados persistieron (matrícula de los conteos anteriormente citados). No se modificó la semántica de Make ni los seeders.
7. Limpieza total del smoke: `docker compose -p nexo-w35-9f3a-smoke ... down -v --remove-orphans` y retiro de imágenes `nexo-w35-9f3a-smoke-*`; inventario post demuestra ausencia de contenedores, redes, volúmenes e imágenes del smoke y conservación del stack habitual.

### Brecha de bootstrap documentada (sin cambio de Make)

- `make dev-up-first` construye y levanta el stack, y el servicio `migrator` aplica migraciones; **no ejecuta seeders**.
- Los seeders existentes se ejecutan explícitamente mediante `make dev-db-seed` (o el flujo `dev-db-reset-seed`), que corre el migrador y `pnpm run prisma:seed:all` en el contenedor `api`.
- Esta separación se documenta y conserva; no se cambió automáticamente la semántica de Make ni se añadieron seeders de producción.

## 3. W3.5-C · Migraciones y bootstrap

- `pnpm --dir backend exec prisma validate` → OK.
- `pnpm --dir backend exec prisma generate` → OK.
- `pnpm --dir backend exec prisma migrate status` (lab `nexo_w35`) → 68 migraciones, `Database schema is up to date!`.
- Instalación limpia de las 68 migraciones sobre PostgreSQL 16 vacío en el smoke: OK.
- `prisma migrate status` tras `make dev-up` / sin pendientes: OK.
- Seeders existentes ejecutados solo con datos sintéticos; integridad de conteos verificada; persistencia tras `dev-down`/`dev-up-first` verificada.
- Sin migraciones nuevas, sin cambios a `schema.prisma`, sin backfills ni cambios a seeders de producción.

## 4. Matriz de cobertura W3.5-B

| Requisito | Resultado | Evidencia |
|---|---|---|
| Instalación de dependencias y build de imágenes reales | OK | Logs `smoke-make-up*.log`; 6 imágenes Built |
| Migraciones sobre PostgreSQL vacío | OK (68) | `smoke-make-up.log`, `smoke-seed.log` |
| Orden de dependencias / healthchecks | OK | Postgres Healthy → migrator/pubsub-init Exited → API Healthy → frontend Started |
| Readiness API/worker/relay | OK | `/ready` API 200 con postgres ok; `/healthz` worker 200; relay `/ready` OK |
| API accesible | OK | `GET /ready` 200 vía red Compose |
| Frontend accesible | OK | HTTP 200 en el smoke |
| Comunicación entre servicios y Pub/Sub | OK | Arranque API/worker/relay con emulador aislado; `pubsub-init` completa |
| Arranque compatible mediante Make | OK | `make dev-up-first`, `make dev-db-seed`, `make smoke` exit 0 |
| Reinicio de contenedores | OK | `smoke-restart.log`; servicios reinician y quedan listos |
| Semántica Make preservada | OK | Sin cambios a `Makefile`; brecha de seed documentada |
| Aislamiento y limpieza | OK | Inventarios pre/post; stack habitual intacto |

## 5. Limitaciones

- Smoke local/versionado con credenciales sintéticas y proveedores simulados; no demuestra despliegue real en GCP, Caddy productivo, IAM ni Cloud Run.
- El frontend se validó por arranque/accesibilidad HTTP; la suite y build de frontend se validan en `W3_VALIDATION.md` y `TESTING.md`.
- No se ejecutaron seeders de producción nuevos ni se cambió `.env` como origen.

## 6. Evidencia final de retiro

Al cierre de W3.5 se ejecutó el retiro exclusivo de los recursos del proyecto de laboratorio `nexo-w35-9f3a-lab` y se capturó el inventario final en `/tmp/opencode/w35lab/inventory-final-*.txt`. El inventario final se resume en el reporte de cierre de `W3_VALIDATION.md` y confirma que no quedan contenedores, redes, volúmenes ni imágenes de `nexo-w35-9f3a-lab` o `nexo-w35-9f3a-smoke`, mientras el stack habitual `nexo-comercial-dev-*` y `nexo-pg` permanecen intactos.

## 7. Clasificación

**W3.5-A, W3.5-B y W3.5-C: COMPLETADOS** en alcance local/versionado. Sin cambios a Docker/Compose versionado, Make, `.env` de origen, migraciones, schema o seeders.
