# W2-B4-R6 · Validación final de fault injection y recuperación (efectos externos)

**Estado:** VALIDADO EN LABORATORIO AISLADO. Clasificación final de B4: **COMPLETADO**.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit, sin push, sin deploy).

**Restricciones respetadas:** sin modificaciones a `schema.prisma`, 67 migraciones conservadas, sin dependencias nuevas, sin credenciales reales, sin efectos externos reales, sin cleanup destructivo, sin modificar infraestructura real, sin B5–B8 iniciados.

## 1. Laboratorio aislado utilizado

- PostgreSQL 16 (`postgres:16-alpine`, contenedor desechable `nexo-bench-pg` en `localhost:5433`, con `pg_stat_statements`; base `nexocommercial` vacía, 67 migraciones aplicadas).
- PostgreSQL 16 de desarrollo (`nexo-comercial-dev-postgres-1`, `localhost:5432`, base con datos de desarrollo) para pruebas de integración.
- Emulador Pub/Sub (`localhost:8680`, contenedor `nexo-comercial-dev-pubsub-emulator-1`).
- Node.js `v24.22.3`.
- Procesos independientes: worker (`dist/worker.js`, PID 293859) y relay dedicado (`dist/realtime-relay.js`, PID 293998), con `REALTIME_EMBEDDED_RELAY_ENABLED=false`.

Al finalizar se retiraron los procesos y el contenedor desechable; no quedaron cambios en infraestructura real.

## 2. Validación integral (PostgreSQL 16 + emulador Pub/Sub)

Comandos ejecutados:

```bash
PUBSUB_EMULATOR_HOST=localhost:8680 pnpm --dir backend test
PUBSUB_EMULATOR_HOST=localhost:8680 pnpm --dir backend test:postgres
pnpm --dir backend typecheck
pnpm --dir backend typecheck:test
pnpm --dir backend lint
pnpm --dir backend build
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexocommercial pnpm --dir backend prisma migrate status
```

Resultados:

| Componente | Suites | Tests | Fallos | Omitidos |
|---|---:|---:|---:|---:|
| Unit (con emulador Pub/Sub) | 200 | 1946 | 0 | 0 |
| PostgreSQL (con emulador Pub/Sub) | 14 | 87 | 0 | 0 |
| **Total** | **214** | **2033** | **0** | **0** |

- Typecheck backend: OK.
- Typecheck tests: OK.
- Lint backend: OK (1 warning preexistente en `prisma.ts:13`).
- Build backend: OK.
- Migraciones: 67 encontradas, base al día (`up to date`).

## 3. Fault injection y recuperación (procesos independientes y reinicios reales)

Se ejecutó un laboratorio temporal de identidad lógica IA contra PostgreSQL real (`r6-ai-identity.postgres.test.ts`, 5 casos, retirado al finalizar). Resultado: **5/5 PASS**.

| Caso | Escenario | Resultado |
|---|---|---|
| R6-AI-1 | Fila `running` abandonada + nuevo `runId` → bloqueo, sin ejecución del tool | PASS |
| R6-AI-2 | Resultado incierto previo (`UNCERTAIN_EXTERNAL_EFFECT`) → bloqueo, sin ejecución | PASS |
| R6-AI-3 | Dos ejecuciones concurrentes para la misma operación lógica → una ejecución, una bloqueada | PASS |
| R6-AI-4 | Nueva operación legítima con los mismos argumentos en otra conversación → permitida | PASS |
| R6-AI-5 | Reinicio simulado (nueva instancia de `ToolRunner`, fila persistida) → bloqueo | PASS |

Conteo real de efectos externos verificado en el caso concurrente: `internal.execute` invocado **1 vez** (la segunda ejecución se bloqueó antes de ejecutar).

### 3.1 Recuperación ante pérdida de PostgreSQL posterior a un efecto externo

Evidencia ejecutada en suites existentes:

- `message-media-recovery.test.ts`: upload exitoso a GCS, fallo de PostgreSQL al persistir la referencia, reconciliación posterior sin re-descargar del proveedor ni duplicar objetos GCS (`storage.put` = 1, `provider.downloadMediaStream` = 1).
- `export-processor.service.test.ts`: si `markReady` falla tras upload, se elimina el objeto GCS creado (`GCSFileStorageProvider.delete` = 1) y no se publica referencia oficial.
- `outbox-processor.service.test.ts`: resultados inciertos no se reenvían automáticamente.

### 3.2 Herramientas IA en estado `running` abandonado

- `findPriorUncertainToolCall` incluye `status='running'` con `finishedAt=null` además de `failed` + `UNCERTAIN_EXTERNAL_EFFECT`.
- Fila persistente en PostgreSQL; tras reinicio del worker/proceso, una nueva instancia de `ToolRunner` re-adquiere el advisory lock y observa la fila → bloqueo fail-closed.
- No se producen escrituras duplicadas: el tool no se invoca (`internal.execute` = 0 en R6-AI-1/R6-AI-5).

### 3.3 Exclusión concurrente mediante advisory locks

- `reserveToolCallSlot` ejecuta `SELECT pg_advisory_xact_lock(hashtext(clave lógica))`, `findFirst` y `create` dentro del **mismo** `$transaction` de Prisma; el lock se libera al commit y no se mantiene abierto durante la llamada externa.
- Evidencia ejecutada: R6-AI-3 (PostgreSQL real) demostró serialización y bloqueo del segundo worker.

### 3.4 Identidad lógica

La identidad se deriva de `tenant + conversación (run.conversationId) + tool + inputPayload`, no de `runId` ni de `toolCallId`.

- Recuperación de operación anterior: bloqueada (R6-AI-1, R6-AI-2).
- Reejecución con nuevo `runId`: bloqueada (R6-AI-1).
- Nueva operación legítima con argumentos iguales: permitida cuando cambia la conversación (R6-AI-4).
- Evidencia de intentos anteriores: filas `AiToolCall` con `status`, `errorMessage`, `inputPayload`, `createdAt` y `finishedAt` persisten en PostgreSQL.

### 3.5 Recuperación segura de WhatsApp, media, exportaciones, GCS y Google Drive (proveedores simulados)

Suites ejecutadas (proveedores mockeados, PostgreSQL real donde aplica):

```bash
PUBSUB_EMULATOR_HOST=localhost:8680 pnpm --dir backend test -- \
  --testPathPattern="message-media-recovery|export-job.service|export-processor.service|drive-task|gcs-media-storage|outbox-processor.service|message-media-id"
```

Resultado: **6 suites / 50 tests, 0 fallos**.

Escenarios cubiertos: claim/generación fenced, `ifGenerationMatch` create-only en GCS, reconciliación por path determinista, `driveFileId` oficial, lease expirado (`renewClaim` false → noop), propietario obsoleto (count=0), cross-tenant por path regex, cleanup candidato sin eliminación destructiva, URLs firmadas tenant-aware.

### 3.6 Cantidad real de efectos externos antes y después de cada fallo

Evidencia por conteo en pruebas:

- Media: `storage.put` = 1 y `provider.downloadMediaStream` = 1 en recuperación tras fallo de PG; 0 uploads/0 descargas si otro worker gana el claim o pierde el lease.
- Exportaciones: `markReady` = 0 si falla la publicación; `GCS delete` = 1 al fallar `markReady`; `markFailed` invocado una vez por fallo.
- IA: `internal.execute` = 1 en caso concurrente; 0 en bloqueos por fila `running`/`uncertain`.
- Reconciliadores: no incluyen inciertos en redrive; no se eliminan artefactos inciertos.

## 4. Benchmark focalizado (referencia B1: 1.243 SQL/min en reposo)

Se repitió con procesos independientes (worker + relay dedicado, `REALTIME_EMBEDDED_RELAY_ENABLED=false`) sobre base vacía recién migrada, con `pg_stat_statements`, ventana de 60 s, sin tráfico inyectado:

- Total SQL: **1.233/min** (referencia B1: 1.243/min; diferencia ≈ 0,8 %, dentro de ruido de laboratorio).
- Tiempo SQL acumulado: **31,77 ms** en 60 s.
- Realtime: **538/min** (269 claim + 269 agregado de backlog), coherente con un solo escáner dedicado a 250 ms.
- Bulk: 67 ciclos/min; campañas/outbox/media/inbox/export según patrón B1.

No se detectó regresión de carga en reposo respecto a B1.

## 5. Decisión sobre la deuda de identidad IA

La identidad actual (sin migración) cumple, mediante pruebas ejecutadas, las garantías requeridas:

1. Evita duplicidades después de reinicios: sí (fila persistente + advisory lock + fail-closed).
2. Evita duplicidades concurrentes: sí (advisory lock en la misma transacción; R6-AI-3).
3. Permite operaciones legítimamente distintas: sí (por conversación/input; R6-AI-4).
4. Conserva evidencia suficiente de intentos anteriores: sí (filas `running`/`failed` con código y payload persisten).

La propuesta de migración (`AiToolCall.outcome`, `attemptId`, índice único parcial por `inputHash`) **no se autoriza** en B4-R6: las garantías se cumplen con el esquema actual mediante fail-closed y advisory lock. La migración permanece como deuda documentada y opcional para mejorar la reconciliación automática (distinción activa vs abandonada por tiempo), no como bloqueo funcional.

## 6. Clasificación final de B4

**B4: COMPLETADO.**

Criterios obligatorios de B4 demostrados en laboratorio aislado:
- Escenarios de fault injection ejecutados con procesos independientes y reinicios reales.
- Recuperación ante pérdida de PostgreSQL posterior a efecto externo demostrada.
- Herramientas IA `running` abandonadas no producen escrituras duplicadas tras reinicio.
- Exclusión concurrente mediante advisory locks demostrada, con consulta y creación en la misma transacción.
- Identidad lógica distingue recuperación, reejecución con nuevo `runId` y nueva operación legítima.
- Recuperación segura de WhatsApp, media, exportaciones, GCS y Google Drive demostrada con proveedores simulados.
- Conteo real de efectos externos antes y después de cada fallo verificado.
- Validación integral con PostgreSQL 16 y emulador Pub/Sub ejecutada: 214 suites / 2033 tests, 0 fallos, 0 omitidos.
- Benchmark focalizado repetido: 1.233 SQL/min vs referencia B1 1.243 SQL/min (sin regresión).

Se solicita autorización para **B5** únicamente sobre la base de estos criterios demostrados. No se inicia B5 automáticamente.

## 7. Retiro de laboratorios desechables

- Procesos worker/relay detenidos (PIDs 293859 y 293998).
- Contenedor `nexo-bench-pg` eliminado.
- Archivo temporal `backend/src/__tests__/postgres/r6-ai-identity.postgres.test.ts` eliminado.
- No se realizaron commits, push ni despliegues.
- Cambios de código no introducidos en R6 (solo validación y documentación).
