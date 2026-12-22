# W2-B0/B1 · Evidencia consolidada de laboratorio

**Estado:** W2-B0 y W2-B1 completados en laboratorio local; **W2-B2–B8 no autorizados**. Base: `develop` en `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`; se conservan todos los cambios locales previos de W0/W1/W1.1/W2-A y los de B0/B1, sin commits, push, despliegues, cambios de esquema, migraciones, dependencias, backfills ni credenciales reales. Próximo paso: detenerse y solicitar autorización explícita para B2.

## 1. Resumen ejecutivo

- **B0:** reconcilió la evidencia de pruebas en un laboratorio aislado con PostgreSQL 16.16 y emulador Pub/Sub: **197 suites / 1.896 tests unit** + **14 suites / 87 tests PostgreSQL** = **211 suites / 1.983 tests**, todos aprobados, 0 omitidos con el emulador activo. Repitió migraciones desde cero (65), typecheck, typecheck:test, lint, build y validación de Compose. El benchmark base (3 escenarios × 3 repeticiones × 60 s) confirmó la hipótesis realtime: 120 SQL/min con relay embebido del worker, ≈480–481 SQL/min con relay dedicado como único escáner y ≈600 SQL/min con ambos activos (compatible con las 602 SQL de W1.1).
- **B1:** corrigió la propiedad realtime en Docker dev/QA/prod (worker con `REALTIME_EMBEDDED_RELAY_ENABLED=false`, relay dedicado único); el entrypoint dedicado rechaza flags incompatibles con salida 1; `worker.started`/`realtime_relay.started` registran configuración efectiva; Compose fija `PORT=8000` en API/worker/relay y `stop_grace_period: 20s` en API/worker/relay. Validación en runtime: health en 8000, 0 SQL realtime del worker deshabilitado, ≈479 SQL/min con un solo dueño, recuperación de 3 filas pendientes/`publishing` vencidas tras reiniciar el relay, salida 1 ante flags incompatibles y modo autónomo conservado.
- **Alcance no cubierto:** no se ejecutó la imagen Docker completa ni Compose en runtime; el laboratorio usó Node v24.22.3 en host contra contenedores PostgreSQL 16 + emulador aislados. GCP/IAM/Scheduler/Cloud Tasks/Cloud Run reales no se consultaron ni modificaron. B5 (drenado real) sigue pendiente: la gracia Docker 20 s no es un apagado ordenado.

## 2. B0 · Evidencia de laboratorio

### 2.1 Aislamiento e identidad

- Rama `develop`, HEAD `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`; no se hicieron commits.
- Laboratorio desechable propio, sin tocar el stack dev `nexo-comercial-dev-*` ni usar secretos/`.env` reales:
  - Red Docker aislada y contenedores `w2b0-1797868013-pg` (PostgreSQL 16.16 Alpine, puerto host 55432, `pg_stat_statements` habilitado) y `w2b0-1797868013-pubsub` (emulador Pub/Sub, puerto host 58680).
  - Procesos Node del backend en host con entorno sintético y hook de aislamiento que restaura el entorno tras cada carga de módulo, porque el cliente Prisma generado intenta leer `backend/.env`. No se imprimieron ni copiaron secretos reales.
  - Node `v24.22.3`; base `nexocomercial` creada vacía y migrada con `prisma migrate deploy`.
- Validación de schema/migraciones sobre base vacía: `prisma validate` OK, `prisma generate` OK, `prisma migrate deploy` aplicó **65 migraciones**, `prisma migrate status` reportó schema actualizado.

### 2.2 Validaciones B0

| Comando | Resultado B0 | Nota |
|---|---|---|
| `pnpm --dir backend typecheck` | OK | Sin errores. |
| `pnpm --dir backend typecheck:test` | OK | Se ajustaron solo tipos en tres tests del árbol sucio (`background-task-reconciler.service.test.ts`, `bulk-action-worker-id.test.ts`, `message-media-id.test.ts`) sin cambiar comportamiento ni aserciones. |
| `pnpm --dir backend lint` | OK | 1 warning preexistente: `backend/src/database/prisma.ts:13` sin tipo de retorno. |
| `pnpm --dir backend build` | OK | `dist/` generado; copiados assets de email. |
| `pnpm --dir backend test` con emulador y JSON | OK | 197 suites / 1.896 tests; 0 fallos, 0 omitidas. Reporte `/tmp/opencode/w2b0/reports/unit.json` durante el laboratorio. |
| `pnpm --dir backend test:postgres` con emulador y JSON | OK | 14 suites / 87 tests; 0 fallos, 0 omitidas. Reporte `/tmp/opencode/w2b0/reports/postgres.json` durante el laboratorio. |
| `docker compose config -q` dev/QA/prod | OK | Dev tal cual; QA/prod con `DATABASE_URL` y `POSTGRES_PASSWORD` sintéticos en archivo temporal. |

### 2.3 Totales reconciliados y pruebas condicionadas

| Fuente | Suites | Tests | Estado |
|---|---:|---:|---|
| B0 unit (con `PUBSUB_EMULATOR_HOST`) | 197 | 1.896 | Todos aprobados; 0 omitidos/fallidos |
| B0 PostgreSQL (con `PUBSUB_EMULATOR_HOST`) | 14 | 87 | Todos aprobados; 0 omitidos/fallidos |
| **Total consolidado B0** | **211** | **1.983** | **0 fallos** |

Cifras históricas de W1/W1.1 (`1.968/208`, `1.881/194`, `1.882+86`, `1.892`) quedan **no consolidadas y reemplazadas** por el reporte JSON B0.

Pruebas que dependen de `PUBSUB_EMULATOR_HOST` y que en B0 **se ejecutaron** (no omitidas) con el emulador activo:

- `backend/src/__tests__/unit/realtime/websocket-gateway.adapter.fanout.test.ts`: 2 casos (`delivers a room emit...` y `delivers a namespace broadcast...`).
- `backend/src/__tests__/postgres/realtime-ingress.postgres.test.ts`: caso "delivers eager ingress through real Pub/Sub, the push handler and two Socket.IO replicas".

### 2.4 Benchmark B0 (pre-B1)

Protocolo: base `bench_b0` vacía recién migrada, 64 tablas, 0 tenants; dos instantáneas de `pg_stat_statements` separadas por 60 s (calentamiento ~6 s); 3 escenarios × 3 repeticiones; entorno sintético; `PORT=18010` worker, `PORT=18001` relay; build `dist/` previo a los cambios B1 (el log `worker.started` aún no incluía los campos de propiedad B1). El runner distingue el flag `REALTIME_EMBEDDED_RELAY_ENABLED` explícito (`true` por default cuando está ausente). Reporte crudo: `/tmp/opencode/w2b0/reports/b0-all.json`.

| Escenario | Procesos | Flags realtime relevantes | Realtime SQL/min mediana (rango) | Total SQL/min mediana (rango) | Tiempo SQL total mediana (rango) | Duración observada |
|---|---:|---|---:|---:|---:|---|
| Solo worker (autónomo) | 1 | Embebido ausente = default `true`; sin relay dedicado | **120** (120–120) | **878** (877–879) | 41,14 ms (38,38–43,91) | 60,0 s ×3 |
| Worker + relay dedicado, embebido activo | 2 | Embebido ausente = default `true`; relay dedicado 250 ms | **600** (576–600) | **1.360** (1.264,5–1.362 por min) | 32,20 ms (29,46–57,68) | 62,4 / 60,0 / 60,0 s |
| Worker + relay dedicado, embebido desactivado | 2 | `REALTIME_EMBEDDED_RELAY_ENABLED=false`; relay dedicado 250 ms | **481** (480–482) | **1.243** (1.243–1.266) | 81,84 ms (70,64–142,28) | 60,0 s ×3 |

Observaciones de medición B0:

- La r1 de "worker + relay embebido activo" tuvo una ventana de 62,4 s (576 llamadas realtime, 1.316 totales); por eso su tasa por minuto es menor. Las repeticiones r2/r3 con 60,0 s dieron 600 realtime y 1.360–1.362 totales.
- La r1 de "embebido desactivado" mostró más categoría `other` (109 vs 84–85) y mayor tiempo SQL; se atribuyó a consultas de introspección del catálogo Prisma al arranque/ventana, no a un segundo escáner realtime (realtime se mantuvo en 480–482).
- Las categorías estables de fondo no cambiaron sustancialmente entre escenarios: bulk ≈295, transacciones ≈166, outbox 60, campañas 60, media 36, inbox 30, export 30 SQL/min. La diferencia realtime es la que explica el salto total.
- La medición confirma la hipótesis de W2-A: el relay embebido del worker escanea a ~1 s (≈2 SQL/min por ciclo → ~120 SQL/min) y el dedicado a 250 ms (≈8 SQL/s → ~480 SQL/min). Dos escáneres activos ≈600 SQL/min, compatible con las 601 de W0 y 602 de W1.1. **La cifra 602 deja de ser inferencia.**

## 3. B1 · Propiedad realtime, health y gracia

### 3.1 Cambios aplicados

- `backend/src/services/realtime/realtime-runtime.factory.ts`: nuevos helpers puros `shouldStartWorkerEmbeddedRealtimeRelay` (arranca solo si bandera habilitada y relay disponible) y `dedicatedRealtimeRelayHazards` (`workers_disabled`, `realtime_durable_disabled`).
- `backend/src/worker.ts`: el timer del relay embebido usa el helper y solo arranca si corresponde; `worker.started` registra `realtimeDurableEnabled`, `realtimeEmbeddedRelayEnabled`, `realtimeEmbeddedRelayActive` y `realtimeEmbeddedRelayIntervalMs`. El relay se sigue construyendo para atender `/tasks/notifications` por ID; la bandera solo controla el escaneo periódico.
- `backend/src/realtime-relay.ts`: valida `WORKERS_ENABLED` y `REALTIME_DURABLE_ENABLED` antes de conectar Prisma; si hay hazards registra `realtime_relay.incompatible_config` con códigos y sale con `process.exitCode = 1`; si es válido registra `realtime_relay.started` con puerto, intervalo y flags al escuchar.
- `docker-compose.dev.yml`, `docker-compose.qa.yml`, `docker-compose.prod.yml`:
  - worker: `REALTIME_EMBEDDED_RELAY_ENABLED: false` (string `'false'` en dev, `"false"` en QA/prod).
  - API, worker y relay: `PORT: 8000` explícito para no depender de `.env` montado; healthchecks de API/worker consultan 8000 y QA/prod relay consultan `127.0.0.1:8000/ready`.
  - API, worker y relay: `stop_grace_period: 20s`.
  - Se retiró/omitió la bandera de relay embebido en el servicio `realtime-relay` (no la lee; su función no es esa).
- Tests:
  - `backend/src/__tests__/unit/realtime/realtime-runtime.factory.test.ts`: decisión del relay embebido (arranca/no arranca por bandera/relay) y hazards del dedicado.
  - `backend/src/__tests__/unit/realtime/realtime-durable-config.test.ts`: default `true` y parsing booleano falso (`false`, `0`, `no`, `off`).
  - `backend/src/__tests__/unit/deployment-config.test.ts` (nuevo): valida Compose dev/QA/prod (flag del worker, `PORT=8000` vs healthchecks, ausencia de bandera en relay, flags de arranque del relay, gracia ≥20 s en API/worker/relay).

No se introdujo `PROCESS_ROLE`, servicio nuevo, Redis/broker, cambio de esquema/migración ni dependencia. No se modificó `docs/deploy/deploy-gcp.yml`, `Makefile` ni infraestructura real. Se conservaron los cambios previos de W1/W1.1/W2-A en el árbol.

### 3.2 Configuración efectiva tras B1

| Entorno | API | Worker | Relay dedicado | Escáner realtime efectivo | Healthchecks / gracia |
|---|---|---|---|---|---|
| Docker dev | `WORKERS_ENABLED=false`, `PORT=8000`, WS sí | `REALTIME_EMBEDDED_RELAY_ENABLED=false`, `PORT=8000`, polling activo | `WORKERS_ENABLED=true`, `PORT=8000`, intervalo 250 ms | Solo relay dedicado | API/worker health en 8000; `stop_grace_period: 20s` |
| Docker QA | Igual que dev con `.env.qa`; pool API 5 | Igual que dev; pool worker 2 | Igual; health `/ready` en 8000; pool relay 2 | Solo relay dedicado | API/worker health en 8000; relay `/ready` 8000; gracia 20 s |
| Docker prod | Igual que dev con `.env`; pool API 5 | Igual que dev; pool worker 2 | Igual; health `/ready` en 8000; pool relay 2 | Solo relay dedicado | API/worker health en 8000; relay `/ready` 8000; gracia 20 s |
| GCP worker (sin cambios) | Cloud Run puerto 8080; `WORKERS_ENABLED=false`, WS sí | Cloud Run `PORT=8080`, `WORKER_HEALTH_PORT=8080`, `DISABLE_INTERNAL_POLLING=true`, backend `cloud_tasks`; embebido no corre por polling interno desactivado | No aplica | Sin escáner continuo; recuperación por Tasks/reconcile | Puerto 8080; gracia de terminación no declarada |
| GCP relay (sin cambios) | No aplica | No aplica | Cloud Run 8080, `node dist/realtime-relay.js`, `WORKERS_ENABLED=true`, `REALTIME_DURABLE_ENABLED=true`, `min-instances=0`, `max=2`, `concurrency=1`, `--timeout=300`, `--cpu-throttling` | Dedicado mientras exista instancia; `min=0` no garantiza escaneo continuo | Puerto 8080; gracia efectiva desconocida |

Modo autónomo (despliegue sin relay dedicado y sin variable explícita): `REALTIME_EMBEDDED_RELAY_ENABLED` conserva el default `true`; el worker sigue escaneando su propia outbox. Así se preserva compatibilidad y recuperación durable sin exigir un segundo proceso.

### 3.3 Evidencia runtime B1 en laboratorio

Ejecutada con `dist/` recién construido, PostgreSQL 16.16 de laboratorio, emulador Pub/Sub, base `b1_validate` vacía migrada (65 migraciones, extensión `pg_stat_statements`) y entorno sintético. Reporte: `/tmp/opencode/w2b0/reports/b1-runtime-validation.json`.

| Verificación | Resultado observado |
|---|---|
| Worker con `PORT=8000` y relay embebido `false` | `/healthz` 200 en 8000; 8010 `ECONNREFUSED`; `worker.started` con `workerHealthPort=8000`, `realtimeEmbeddedRelayEnabled=false`, `realtimeEmbeddedRelayActive=false`, `realtimeEmbeddedRelayIntervalMs=1000`. |
| Worker solo, embebido desactivado (~5,5 s) | **0 llamadas SQL realtime**; 68 SQL totales (736,7/min); 2,93 ms SQL acumulado. |
| Relay dedicado como único dueño (~30,4 s) | `/ready` 200; log `realtime_relay.started` con puerto 18001, intervalo 250 ms, flags `true/true`; **243 llamadas realtime = 479,3/min** (121 + 122 de dos `queryid`); 629 SQL totales (1.240,8/min). |
| Recuperación tras reinicio del relay | Se insertaron 3 filas en tenants A/B/C: 2 `pending` (0 intentos, sin lock) y 1 `publishing` vencida (`locked_by=dead-relay-before-restart`, 1 intento). Con solo worker deshabilitado durante 5,5 s quedaron intactas y con 0 SQL realtime. Tras reiniciar el relay dedicado, las 3 pasaron a `status=published`, `lockedBy=null`, `publishedAt` poblado (tenant C conservó `attempts=1`). |
| Flags incompatibles del relay dedicado | `WORKERS_ENABLED=false` → salida código 1, log `realtime_relay.incompatible_config` con `hazards=['workers_disabled']`, `/ready` no escucha. `REALTIME_DURABLE_ENABLED=false` → salida código 1, hazard `realtime_durable_disabled`, `/ready` no escucha. |
| Health del relay en puerto Compose | `PORT=8000` → `/ready` 200 y log `realtime_relay.started` con `port: 8000`, intervalo 250 ms. |
| Modo autónomo (bandera ausente/default) | `/healthz` 200; `worker.started` con `realtimeEmbeddedRelayEnabled=true`, `realtimeEmbeddedRelayActive=true`; ~5,3 s con **10 llamadas realtime (113,2/min)**, consistente con 2 SQL por ciclo de 1 s. |
| Apagado de procesos de prueba | Señales de parada terminaron con código 0 en 48–88 ms para relay/worker de laboratorio; esto **no** valida drenado B5 ni gracia real de contenedor. |

### 3.4 Healthchecks y puertos

- El worker elige `process.env.PORT ? env.PORT : env.WORKER_HEALTH_PORT`. Compose fijaba healthchecks a 8000 pero no fijaba `PORT`, dependiendo del `.env` montado; ahora Compose fija `PORT=8000` en API/worker/relay de dev/QA/prod, eliminando esa dependencia. No se cambió ningún puerto público ni contrato de red: worker no publica puerto y Caddy enruta API/web.
- En Cloud Run el servicio inyecta `PORT=8080` y el YAML/Makefile declaran `WORKER_HEALTH_PORT=8080`; el worker escucha 8080 y el relay dedicado también (`env.PORT`). No se tocó GCP.
- `.env` local tiene `PORT=8000`; no se imprimieron secretos. La corrección Compose evita que un `.env` distinto cambie el puerto sin actualizar healthchecks.
- Test estático `deployment-config.test.ts` y `docker compose config -q` dev/QA/prod validan la coherencia; el laboratorio confirmó el puerto efectivo 8000 en worker y relay.

### 3.5 Presupuesto de apagado: relaciones e inconsistencias

| Parámetro | Valor efectivo / declarado | Relación y estado |
|---|---|---|
| `SHUTDOWN_TIMEOUT_MS` | Default 15.000 ms, rango 1.000–60.000 | Timer de salida forzosa interno de worker y relay. |
| Docker Compose `stop_grace_period` | 20 s en API/worker/relay dev/QA/prod | Ahora es mayor que el timer interno (20 > 15 s), evitando SIGKILL de Docker antes del timer propio. No se añadió `stop_signal` ni `init`. |
| Worker drenado real | Sin cambios | Los handlers SIGTERM/SIGINT siguen registrándose tarde; el shutdown no espera la mayoría de promesas activas (inbox, outbox, campaña, export, media, delivery, reconcile); `/ready` no expresa draining. **B5 pendiente; no se afirma apagado ordenado resuelto.** |
| Relay dedicado | Espera `inFlight`, cierra servidor, dispose de transporte y Prisma dentro del timer; `/ready` no cambia a draining | Mejor que worker pero no cubre pausa de readiness ni presupuesto por entorno; sin cambios B5. |
| Cloud Run request timeout | API 3.600 s; worker 300 s; relay 300 s (referencia YAML) | Es timeout de solicitud, **no** gracia de terminación SIGTERM. No confundirlos. |
| Cloud Run termination grace | No declarado en `docs/deploy/deploy-gcp.yml` | **Desconocido**; verificar en proyecto real antes de fijar `SHUTDOWN_TIMEOUT_MS` o declarar gracia. |
| Cloud Tasks dispatch deadline | No fijado por `CloudTasksDispatcher`; `createTask` usa timeout 1.000 ms y `retry: null` | Deadline del handler **no configurado/desconocido**; las colas declaran 8 intentos, backoff 10–600 s, retry duration 3.600 s. No cambia por B1. |
| Cloud Scheduler reconcile | Job cada 5 min, `--attempt-deadline=300s`, 5 reintentos | Independiente del apagado local. No cambia por B1. |

Decisión B1: se aumentó la gracia Docker a 20 s en lugar de bajar `SHUTDOWN_TIMEOUT_MS` por debajo de 10 s, para no acortar el drenado futuro. Cualquier cambio de drenado/readiness o de gracia Cloud Run queda para B5 con validación en entorno autorizado.

## 4. Benchmark post-B1

Mismo protocolo que B0: `develop@1b3ebda` con los cambios locales B1 (sin commit), `dist/` reconstruido (hashes worker `ddec08f0…`, relay `f73252ee…`), PostgreSQL 16.16 en contenedor aislado, emulador Pub/Sub, base `bench_b0` vacía (65 migraciones aplicadas, 0 tenants), Node `v24.22.3` en host, variables sintéticas, calentamiento ~6 s, 3 escenarios × 3 repeticiones × ventana solicitada de 60 s, `PORT=18010` worker y `PORT=18001` relay. Reporte crudo: `/tmp/opencode/w2b0/reports/b1-all.json`. Los logs de proceso confirman la configuración efectiva: `worker.started` con `realtimeEmbeddedRelayActive=false` en el escenario desactivado y `true` con embebido ausente; `realtime_relay.started` con puerto 18001, intervalo 250 ms y flags `true/true`.

| Escenario | Procesos | Realtime SQL/min mediana (rango) | Total SQL/min mediana (rango) | Tiempo SQL total mediana (rango) | Tiempo SQL realtime mediana (rango) | Duración |
|---|---:|---:|---:|---:|---:|---|
| Solo worker autónomo (embebido default `true`) | 1 | **120** (120–122) | **879** (877–879) | 55,29 ms (52,53–57,91) | 9,65 ms (8,86–10,58) | 60,0 s ×3 |
| Worker + relay dedicado, embebido activo | 2 | **602** (514,8–604) | **1.365** (1.176,4–1.366) | 87,09 ms (75,41–90,34) | 40,70 ms (32,73–41,19) | 67,5 / 60,0 / 60,0 s |
| Worker + relay dedicado, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | 2 | **480** (479–482) | **1.243** (1.239–1.246) | 30,98 ms (30,34–34,29) | 13,09 ms (12,54–13,26) | 60,0 s ×3 |

- Categorías estables (medianas B1): bulk 295, transacciones 166, outbox 60, campañas 60, media 36, inbox 30, export 30, `other` 80–87. La diferencia entre escenarios es realtime.
- La r1 de "embebido activo" duró 67,5 s (579 realtime, 1.323 totales); r2/r3 duraron 60,0 s (602/604 realtime, 1.366/1.365 totales). La r1 del escenario desactivado dio 480 realtime/1.246 totales y las tres quedaron en 60 s.
- Salud: worker `/healthz` 200 y relay `/ready` 200 en todas las corridas que los levantaron.
- **Comparación:** worker-only B1 879/min vs W0 889/min (−1,1 %, dentro de ruido; B0 878); doble escáner B1 embebido activo 1.365/min vs W0 1.368 y W1.1 1.373; configuración corregida con un solo dueño 1.243/min (realtime 480/min) vs W0 worker+relay 1.368 (−9,1 %) y W1.1 1.373 (−9,5 %), y ≈−20 % en realtime frente a 601/602. No se buscó una reducción artificial: la caída total corresponde exactamente a eliminar el segundo escáner (~120 SQL/min). El total con un solo dueño coincide con B0 (1.243/min) y la propiedad única queda confirmada en los logs de los procesos del benchmark.

## 5. Validación final post-B1

Ejecutada después del benchmark, con el árbol final y el emulador Pub/Sub activo:

| Verificación | Resultado |
|---|---|
| Unit (`jest --runInBand`, JSON) | **198 suites / 1.931 tests aprobados**, 0 fallidos, 0 omitidos, 0 todo |
| PostgreSQL (`jest --config=jest.postgres.config.js --runInBand`, JSON) | **14 suites / 87 tests aprobados**, 0 fallidos, 0 omitidos |
| **Total consolidado post-B1** | **212 suites / 2.018 tests**, todos aprobados |
| Tests focalizados B1 | 3 suites / 68 tests aprobados (incluidos en el total unit) |
| `prisma`/migraciones | Sin cambios en B1; base de laboratorio con 65 migraciones; `bench_b0` con 0 tenants al cierre |
| `typecheck` / `typecheck:test` / `lint` / `build` | Todos OK; `lint` con 1 warning preexistente (`backend/src/database/prisma.ts:13` sin tipo de retorno) |
| `docker compose config -q` dev/QA/prod | OK con variables sintéticas |
| Pruebas dependientes de `PUBSUB_EMULATOR_HOST` | Ejecutadas: `websocket-gateway.adapter.fanout.test.ts` (2 casos) y caso Pub/Sub de `realtime-ingress.postgres.test.ts` |
| Runtime B1 | Reporte `b1-runtime-validation.json` con salida 0: health en 8000, 0 SQL realtime con worker deshabilitado, ≈479/min con relay único, recuperación de 3 filas tras reinicio, flags incompatibles salen 1, modo autónomo activo |
| Stack dev `nexo-comercial-dev-*` | Sin tocar; contenedores siguen como antes del laboratorio |

Reportes JSON finales: `/tmp/opencode/w2b0/reports/unit-final.json` y `/tmp/opencode/w2b0/reports/postgres-final.json` (artefactos de laboratorio desechable, no versionados). Los totales de B0 (197/1.896 + 14/87 = 211/1.983) quedan como la línea base previa a los 35 tests nuevos de B1.

## 6. Decisiones, compatibilidad y límites

- **Compatibilidad autónoma:** bandera con default `true`; solo Docker Compose la desactiva explícitamente porque allí existe relay dedicado. No se rompió el modo worker único.
- **Un solo dueño realtime en Docker:** el worker puede seguir atendiendo `/tasks/notifications` y recuperación por ID; lo que se desactiva es su escaneo periódico. El relay dedicado sigue siendo el escáner continuo de 250 ms.
- **Flags explícitos:** `realtime-relay.ts` falla rápido (código 1) en vez de advertir y continuar, porque un proceso dedicado que ignora `REALTIME_DURABLE_ENABLED=false` o `WORKERS_ENABLED=false` seguiría consumiendo DB y publicando fuera del contrato declarado. El contrato de GCP conserva ambos en `true`.
- **Compose/entorno:** `PORT=8000` explícito y gracia 20 s solo en configuración local/QA/prod Docker; no se tocan puertos públicos, Caddy, Make ni `.env` real. La validación de `docker-compose*.yml` se hizo con `config -q`; no se levantó el stack completo.
- **Multi-tenant:** B1 no modificó la resolución de tenant, ALS ni el fail-closed de la extensión Prisma. La prueba de recuperación insertó filas de tres tenants distintos y el relay las publicó preservando `tenantId` de cada fila; no se añadieron consultas de dominio sin contexto. Los cambios previos de W1 sobre `runWithTenant`/`runAsSystem` en reconciliación de atención se conservaron sin debilitarlos.
- **GCP:** sin cambios reales ni de archivos de despliegue. Siguen documentados: `min-instances=0` con `--cpu-throttling` en relay dedicado (no garantiza escaneo continuo), ausencia de gracia de terminación declarada y ausencia de jobs versionados para cinco rutas cron (B7).
- **Límites:** benchmarks con tablas vacías, entorno sintético y Node host; no miden tráfico real, latencias p50/p95/p99, proveedores Meta/GCS/IA, contención multi-worker ni CPU/RSS de imagen Docker. No se ejecutó la imagen Docker/Compose completa. GCP/IAM/Cloud Run/Cloud Tasks reales no se verificaron. No se implementaron B2–B8.

## 7. Archivos modificados y preservación

### B0

- Sin cambios de código productivo. Se ajustaron solo tipos en tres tests preexistentes del árbol sucio (`background-task-reconciler.service.test.ts`, `bulk-action-worker-id.test.ts`, `message-media-id.test.ts`) para que `typecheck:test` pasara sin cambiar aserciones; se documentó evidencia y se conservaron los cambios previos.
- Documentación actualizada en este bloque: este archivo y los documentos enlazados en §8.

### B1 (código/configuración en el árbol de trabajo, sin commit)

- `backend/src/services/realtime/realtime-runtime.factory.ts`
- `backend/src/worker.ts`
- `backend/src/realtime-relay.ts`
- `docker-compose.dev.yml`
- `docker-compose.qa.yml`
- `docker-compose.prod.yml`
- `backend/src/__tests__/unit/realtime/realtime-runtime.factory.test.ts`
- `backend/src/__tests__/unit/realtime/realtime-durable-config.test.ts`
- `backend/src/__tests__/unit/deployment-config.test.ts` (nuevo)

### Cambios previos conservados (W0/W1/W1.1/W2-A)

El árbol ya tenía 18 archivos rastreados modificados y tests/untracked de W0/W1/W1.1/W2-A (por ejemplo `env.config.ts` con la bandera ya existente antes de B1, `worker-app.ts`, procesadores, tests por ID y `docs/architecture/background-processing/`). No se revirtió ni sobrescribió ninguno; el resumen de validación no debe atribuir esos cambios a B0/B1. La lista completa está en `git status --short` al cierre.

### Documentación actualizada

- [PROGRESS.md](PROGRESS.md)
- [W1_VALIDATION_GATE.md](W1_VALIDATION_GATE.md)
- [W2_DESIGN_GATE.md](W2_DESIGN_GATE.md)
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
- [EXECUTION_MODES.md](EXECUTION_MODES.md)
- [EXECUTION_BUDGET.md](EXECUTION_BUDGET.md)
- [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md)
- [TESTING.md](TESTING.md)
- [RESPONSIBILITY_MATRIX.md](RESPONSIBILITY_MATRIX.md)
- [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md)
- Este documento `W2_B0_B1_VALIDATION.md`

## 8. Comandos reproducibles

Laboratorio aislado (los scripts de orquestación del laboratorio fueron desechables y no se versionaron; los nombres `w2b0-*` y el directorio `/tmp/opencode/w2b0` corresponden a la corrida):

```bash
# PostgreSQL 16 aislado con pg_stat_statements y emulador Pub/Sub en red propia
docker network create w2b0-1797868013
docker run -d --name w2b0-1797868013-pg --network w2b0-1797868013 \
  -e POSTGRES_USER=nexo -e POSTGRES_PASSWORD=secret -e POSTGRES_DB=nexocomercial \
  -p 55432:5432 postgres:16-alpine \
  -c shared_preload_libraries=pg_stat_statements
docker run -d --name w2b0-1797868013-pubsub --network w2b0-1797868013 \
  -p 58680:8680 gcr.io/google.com/cloudsdktool/cloud-sdk:emulators \
  gcloud beta emulators pubsub start --host-port=0.0.0.0:8680 --project=nexo-local

# Schema y app (DATABASE_URL y variables sintéticas; nunca .env real)
export DATABASE_URL=postgresql://nexo:secret@localhost:55432/nexocomercial
export PUBSUB_EMULATOR_HOST=localhost:58680
pnpm --dir backend exec prisma validate
pnpm --dir backend exec prisma generate
pnpm --dir backend exec prisma migrate deploy
pnpm --dir backend exec prisma migrate status
pnpm --dir backend typecheck
pnpm --dir backend typecheck:test
pnpm --dir backend lint
pnpm --dir backend build

# Suites con emulador y reportes JSON
pnpm --dir backend test -- --json --outputFile=/tmp/w2b0-unit.json
pnpm --dir backend test:postgres -- --json --outputFile=/tmp/w2b0-postgres.json

# Compose dev/QA/prod (QA/prod requieren variables sintéticas)
docker compose --env-file /tmp/w2b0-synthetic.env -f docker-compose.dev.yml config -q
docker compose --env-file /tmp/w2b0-synthetic.env -f docker-compose.qa.yml config -q
docker compose --env-file /tmp/w2b0-synthetic.env -f docker-compose.prod.yml config -q
```

Benchmark B0/B1: base vacía `bench_b0`/`bench_b1` recién migrada, extensión `pg_stat_statements`, dos snapshots de 60 s con calentamiento ~6 s, 3 repeticiones por escenario; variables sintéticas y `PORT`/`WORKER_HEALTH_PORT` de laboratorio; el runner de laboratorio no se versionó (ver protocolo en [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md)). Validación runtime B1: `node dist/worker.js` y `node dist/realtime-relay.js` con base `b1_validate` migrada, `PUBSUB_EMULATOR_HOST`, flags explícitos y comprobaciones de `/healthz`, `/ready`, `pg_stat_statements`, filas de recuperación e incompatibilidad de flags.

## 9. Riesgos residuales y no verificado

- B2/B3: escrituras tardías sin token/generación en outbox, inbox individual, campaña, bulk, export y media.
- B4: `noop`/`processed` en 200 suprimen reintentos de Cloud Tasks; error manejado de media no pide reintento.
- B5: worker sin drenado de promesas activas, handlers tardíos, `/ready` sin draining; gracia Docker 20 s solo alinea el reloj externo.
- B6: sin compuerta común de cuota WhatsApp; límites oficiales Meta no verificados.
- B7: cinco rutas cron siguen sin jobs versionados; GCP relay `min-instances=0` + throttling.
- GCP/IAM/Scheduler/Cloud Tasks/Cloud Run no verificados; gracia efectiva Cloud Run y dispatch deadline desconocidos.
- Latencias p50/p95/p99 reales y límites proveedor: desconocidos.
- Benchmark en tablas vacías, no tráfico real; no se ejecutó la imagen Docker completa ni Compose en runtime.

## 10. Recomendación siguiente bloque

**B2 (fencing con columnas existentes)**, solo tras autorización explícita: empezar por outbox/inbox individual/campaña/media/realtime usando `lockedBy`/`attempts` existentes y reloj de base de datos, con pruebas PostgreSQL reales de dos conexiones; no crear migraciones ni tocar cuota/apagado todavía. No avanzar a B3–B8 sin autorización separada.
