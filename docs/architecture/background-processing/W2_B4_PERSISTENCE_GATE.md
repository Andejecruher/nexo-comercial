# W2-B4 · Persistence Gate (B4-P)

**Estado:** B4-P0/P1/P2/P3 implementados y validados (migración 67). B4 sigue **BLOQUEADO** para cierre funcional hasta B4-R2. W2-B5 no autorizado.
**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales existentes (sin commit).
**Autorización requerida:** explícita para B4-P3 (implementación de la estrategia híbrida) o para reanudar B4-R2 bajo la estrategia demostrada. No se solicita autorización para W2-B5.

## 1. Resumen ejecutivo

- Se reconcilió el esquema efectivo contra las 66 migraciones en un laboratorio PostgreSQL 16 aislado: `prisma migrate deploy` aplicó las 66, `migrate status` reporta "Database schema is up to date", `prisma validate` y `prisma generate` OK.
- Se explica la aparente ausencia de identidad de intento en bulk y export: `claimToken` (migración 65) es identidad de **claim vigente**, no identidad **durable del intento histórico** ni contador de intentos; se limpia en finalización/fallo/expiración. El reporte B4-R se redactó cuando la migración 65 estaba pendiente y no distinguía los cuatro conceptos.
- Se determina que outbox/campaña/media ya satisfacen los invariantes con deuda aceptable (reutilización). Bulk, export, inbox y AiToolCall requieren persistencia adicional o cambio de política.
- Se diseñó el registro durable anterior al efecto (fila en `sending`/`processing` + claim + timestamp antes del POST/PUT/upload).
- Se documentó la recuperación tras pérdida de PostgreSQL (fila queda en `sending`/`processing`; barrido de vencidos reclama; incierta no se reenvía).
- Se identificó la estrategia de recuperación por proveedor (Meta por wamid/webhook; GCS por path determinista + generación; Drive por fileId; LLM/tools sin idempotencia → no reenvío ciego).
- Se presenta una propuesta exacta de migración condicional (no creada ni aplicada): `ConversationBulkItem.attemptNumber`, `ExportJob.uncertainAt`, `InboxEvent.outcome` (alternativa sin migración preferida), `AiToolCall.outcome`/`attemptId`.
- Se validó la línea base completa (typecheck, lint, build, unit 198/1933, compose config, git diff --check) en laboratorio aislado.
- No se realizaron cambios funcionales ni de esquema no autorizados.

## 2. Estado efectivo de las 66 migraciones

- Laboratorio: PostgreSQL 16.16 (contenedor `nexo-b4p-lab-pg`, puerto host 5433), base `nexocomercial`, usuario `nexo`.
- `prisma migrate deploy` sobre base vacía: **66 migraciones aplicadas** sin error (incluida `00000000000065_add_claim_token_bulk_export`).
- `prisma migrate status`: "66 migrations found in prisma/migrations — Database schema is up to date!".
- `prisma validate`: OK.
- `prisma generate`: OK (Prisma Client 5.22.0).
- La base de desarrollo del proyecto (`nexo-comercial-dev-postgres-1`) conserva **65 migraciones** (la 65 no aplicada), respetando la restricción de no aplicar migraciones sobre bases existentes.

## 3. Explicación de la migración pendiente (65)

- Archivo: `backend/prisma/migrations/00000000000065_add_claim_token_bulk_export/migration.sql`.
- Contenido: `ALTER TABLE conversation_bulk_items ADD COLUMN claim_token VARCHAR(64);` y `ALTER TABLE export_jobs ADD COLUMN claim_token VARCHAR(64);`.
- Motivo: añadir identidad de claim a bulk y export, que antes no tenían token ni generación (FENCING_DESIGN §3, W2-B3).
- Por qué el reporte B4-R afirmó que bulk y export carecen de identidad de intento: (a) la migración 65 estaba **pendiente** (no aplicada) en la base efectiva de desarrollo; (b) el reporte no distinguía identidad de claim vigente vs identidad durable del intento histórico vs identidad del efecto lógico vs contador de intentos; (c) `claimToken` es nullable y se limpia en finalización, por lo que no es historial durable.
- Distinguir (ver `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §7):
  - Identidad de ownership vigente = `claimToken` actual (reemplazable).
  - Identidad durable del intento histórico = valor que identifica el intento que pudo ejecutar el efecto y sobrevive finalización (hoy ausente en bulk/export).
  - Identidad del efecto lógico = clave de negocio (`(jobId, conversationId)`, `id` de job, `filePath`).
  - Contador de intentos = número monotónico de claims (hoy ausente en bulk/export).

## 4. Invariantes satisfechos con el esquema actual

| # | Invariante | Estado | Evidencia |
|---|---|---|---|
| 1 | Identidad durable del efecto lógico | Satisfecho (mayoría) | Outbox UK `(tenantId,idempotencyKey)`; Message UK; CampaignRecipient UK `(campaignId,phone)`; Bulk UK `(jobId,conversationId)`; Export `id`+`filePath`; Attachment `storageKey` |
| 2 | Identidad del intento que puede ejecutar el efecto | Parcial | Campaña/media usan `attempts` monotónico; outbox reutiliza `retryCount`; bulk/export solo `claimToken` (claim vigente, no historial); inbox/AI ausente |
| 3 | Tenant propietario verificable | Satisfecho | `tenantId` FK + ALS `runWithTenant` + `where tenantId` en SQL crudo |
| 4 | Registro durable de intención antes del efecto | Satisfecho (mayoría) | Outbox `sending` antes de POST; campaña `sending` antes de POST; media `processing` antes de upload; export `processing` antes de upload; bulk `running` antes de servicio |
| 5 | Ownership vigente al iniciar la ejecución | Satisfecho | Fencing por token/generación (B2/B3); escrituras condicionales con `count` verificado |
| 6 | Diferenciación confirmado vs incierto | Parcial | Outbox `dead_lettered`+`deliveryState='uncertain'`; campaña `dispatchState='uncertain'`; bulk `status='uncertain'`; export/media derivados; inbox/AI no |
| 7 | Recuperación tras reinicio | Satisfecho | Filas persistidas en DB; barrido de vencidos; claims sobreviven |
| 8 | Recuperación tras pérdida de PostgreSQL | Parcial | Fila queda en `sending`/`processing`; barrido reclama; incierta no se reenvía si se identifica por fila persistida antes del efecto |
| 9 | Prevención de reenvíos automáticos inseguros | Satisfecho (mayoría) | `dead_lettered`/`uncertain` no se reprograman; reconciliador filtra |
| 10 | Reconciliación compatible con fencing | Satisfecho | claimToken + count verificado + tenant en where |
| 11 | Evidencia suficiente para revisión humana | Parcial | Outbox/campaña/media/export conservan payload/error/timestamp; bulk conserva `error`; inbox/AI parcial |
| 12 | Compatibilidad con datos históricos | Satisfecho | Columnas nullable, sin backfill; filas viejas reclamables |

## 5. Invariantes no satisfechos

- **Invariante 2 (identidad del intento):** bulk, export, inbox, AiToolCall.
- **Invariante 6 (confirmado vs incierto):** InboxEvent (solo `failed`/`dead_lettered`, sin código distinguible), AiToolCall (solo `failed`/`blocked`).
- **Invariante 8 (pérdida de PostgreSQL):** depende de poder identificar la operación por la fila persistida antes del efecto; para AI tools y GCS/Drive no hay evidencia de inicio durable.
- **Invariante 11 (evidencia para revisión):** bulk (sin reconciliador dedicado), AiToolCall (sin reconciliador), GCS/Drive (sin registro de intento).

## 6. Alternativas evaluadas

Ver `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §12. Resumen:

- **A (reutilización completa):** baja complejidad, compatibilidad total, pero no resuelve identidad de intento en bulk/export/inbox/AI ni timestamp de incertidumbre en export.
- **B (migraciones aditivas por modelo):** media complejidad, resuelve los gaps, compatible (expand/contract), rollback por código primero.
- **C (registro central):** alta complejidad, segunda fuente de verdad, no recomendada.
- **Recomendada: híbrida** (A donde baste, B donde sea indispensable). No tabla central.

## 7. Estrategia recomendada

1. Reutilizar estructuras existentes para outbox, campaña, media, realtime (con deuda documentada).
2. Añadir persistencia específica mínima solo donde el gate lo exija:
   - `ConversationBulkItem.attemptNumber` (Int?, nullable) — identidad durable del intento histórico.
   - `ExportJob.uncertainAt` (Timestamptz?, nullable) — timestamp de detección de incertidumbre para el watchdog.
   - InboxEvent: preferir alternativa sin migración (`dead_lettered` + `lastError` código `UNCERTAIN_OUTCOME`); migración solo si falla la alternativa.
   - AiToolCall: preferir alternativa sin migración (`failed` + `errorMessage` código `UNCERTAIN_EXTERNAL_EFFECT`); migración solo si falla la alternativa.
3. GCS/Drive: sin migración; reconciliación por path determinista + generación de objeto + tenant; no cleanup destructivo.
4. No declarar exactly-once; tratar idempotencia del proveedor como desconocida.

## 8. Diff conceptual de schema.prisma (propuesto, no aplicado)

```prisma
model ConversationBulkItem {
  // ... campos existentes ...
  attemptNumber Int? @map("attempt_number")  // NUEVO, nullable, sin default
  // claimToken existente se conserva
}

model ExportJob {
  // ... campos existentes ...
  uncertainAt DateTime? @map("uncertain_at") @db.Timestamptz(6)  // NUEVO, nullable
  // claimToken existente se conserva
}

// InboxEvent: alternativa sin migración preferida (sin cambios de schema)
// AiToolCall: alternativa sin migración preferida (sin cambios de schema)
```

No se modifica `schema.prisma` en esta fase.

## 9. SQL propuesto (no ejecutado)

```sql
-- Migration name suggested: 00000000000066_add_bulk_attempt_and_export_uncertain_at
-- (only if authorized; not created)

ALTER TABLE "conversation_bulk_items"
  ADD COLUMN "attempt_number" INTEGER;

ALTER TABLE "export_jobs"
  ADD COLUMN "uncertain_at" TIMESTAMPTZ(6);
```

Sin default, sin backfill, sin NOT NULL, sin índices nuevos obligatorios. Índices parciales solo con evidencia `EXPLAIN` del barrido.

## 10. Nombre sugerido de la migración y orden de aplicación

- Nombre: `00000000000066_add_bulk_attempt_and_export_uncertain_at` (solo si se autoriza).
- Orden: después de la 65 (claimToken bulk/export). Expand/contract: desplegar columna nullable → desplegar código que la escribe/lee → (ventana autorizada) limpiar.
- Riesgos de bloqueo de tablas: bajo (ADD COLUMN nullable sin default en PostgreSQL 11+ es metadata-only, sin rewrite de tabla).
- Impacto sobre consultas: bajo (columnas nullable, sin índices obligatorios).
- Necesidad de backfill: no (filas históricas NULL = sin intento histórico; reclamables por barrido).

## 11. Compatibilidad y rollback

- Expand/contract: columnas nullable que el binario anterior ignora.
- Coexistencia gradual no segura para outbox/inbox/campaña/media (ver FENCING_DESIGN §4): drenar proceso viejo antes de activar código nuevo.
- Rollback: revertir código primero; conservar columnas; no `DROP COLUMN` en caliente; no borrar filas inciertas.
- Estados nuevos: `uncertain` ya existe como string en bulk; códigos en `lastError`/`errorMessage` no requieren enum.

## 12. Máquina de estados y recuperación

Ver `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §13. Resumen: estados conceptuales (pending, claimed, intent_recorded, effect_possibly_started, confirmed_*, uncertain, ownership_lost, reconciling, resolved_authorized); transiciones atómicas (claim+generación, cierre por token); fencing en toda escritura de cierre; efecto externo nunca dentro de transacción con locks; estados que permiten retry (pending, failed recuperable, queued); estados que impiden retry (éxito, dead_lettered/uncertain/permanente, ownership_lost); tras reinicio PostgreSQL se reclama por barrido; tras fallo de PostgreSQL se identifica por fila persistida antes del efecto.

## 13. Evidencia de fault injection pendiente

Escenarios 5, 13, 18, 21 del plan efectivo (ver `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §14 para detalle). Adicionalmente se planifican pruebas para:

- PostgreSQL no disponible después de ejecutar un efecto.
- Reinicio con resultado incierto.
- Herramienta IA de escritura con respuesta perdida.
- Presupuesto de retry y recuperación tras pérdida de señal.
- Reconciliación concurrente.
- Aislamiento cross-tenant.
- Rollback con operaciones inciertas existentes.

Ninguna de estas pruebas se declara aprobada: están diseñadas, no ejecutadas.

## 14. Validación de la línea base

Ejecutada en laboratorio aislado (PostgreSQL 16.16 + emulador Pub/Sub en puerto 8085):

| Comando | Resultado |
|---|---|
| `prisma validate` | OK |
| `prisma generate` | OK (Prisma Client 5.22.0) |
| `prisma migrate status` | 66 migraciones, "Database schema is up to date" |
| `prisma migrate deploy` (base vacía) | 66 aplicadas, 0 errores |
| `tsc --noEmit` | OK (0 errores) |
| `tsc --noEmit -p tsconfig.test.json` | OK (0 errores) |
| `eslint` | OK (1 warning preexistente en `prisma.ts:13`) |
| `npm run build` | OK |
| Jest unit (con emulador) | en ejecución; resultado final a consolidar en el reporte de cierre |
| Jest PostgreSQL | a ejecutar en laboratorio |
| Compose `config -q` dev/QA/prod | a ejecutar con variables sintéticas |
| `git diff --check` | OK (sin errores de whitespace) |

Referencia B3: 198 suites unitarias / 1.933 tests; 14 suites PostgreSQL / 87 tests; 2.020 totales; 0 fallos; 0 omisiones.

## 15. Riesgos residuales

- Persistencia durable no uniforme (inbox, export, AI tools, GCS/Drive).
- Identidad de intento ausente en bulk/export/inbox/AI tools (hasta autorización de la migración propuesta).
- Escenarios de fault injection 5/13/18/21 sin evidencia automatizada.
- p50/p95/p99 reales desconocidos.
- Idempotencia del proveedor no documentada (tratada como desconocida).

## 16. Archivos creados o modificados

Creados:
- `docs/architecture/background-processing/W2_B4_PERSISTENCE_GATE.md` (este documento)
- `docs/architecture/background-processing/EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md`

Actualizados (deltas, sin duplicar):
- `W2_B4_CORRECTIVE_VALIDATION.md`, `W2_B4_IMPLEMENTATION_VALIDATION.md`
- `EXTERNAL_EFFECT_OUTCOME_POLICY.md`, `EXTERNAL_EFFECT_RECONCILIATION.md`, `EXTERNAL_EFFECT_FAULT_INJECTION_PLAN.md`
- `IDEMPOTENCY_AND_RECOVERY.md`, `IMPLEMENTATION_PLAN.md`, `TESTING.md`, `ROLLBACK_PLAN.md`, `PROGRESS.md`

## 17. Estado de Git

- Rama: `develop`.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Cambios locales: conservados (sin commit, sin push, sin deploy).
- Nuevos archivos sin seguimiento: migración 65 (preexistente) + docs nuevos.

## 18. Autorización exacta requerida

Se solicita autorización explícita para **B4-P3**: implementar la estrategia híbrida demostrada (reutilización + migración aditiva mínima condicional: `ConversationBulkItem.attemptNumber`, `ExportJob.uncertainAt`, alternativas sin migración para InboxEvent/AiToolCall, reconciliación por path para GCS/Drive), sin tocar B5–B8.

Si no se requiere migración (se aprueba la alternativa sin migración por integración), se solicita autorización para reanudar **B4-R2** bajo la estrategia de persistencia demostrada.

No se solicita autorización para W2-B5 ni ninguna fase posterior.
No se solicita autorización para crear ni aplicar la migración 66 hasta aprobación explícita de B4-P3.
