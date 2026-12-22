# W2-B4-P3 · Implementación de persistencia durable de efectos externos

**Estado:** P3.1–P3.7 implementados y validados. B4 sigue bloqueado para cierre funcional hasta B4-R2. W2-B5 no autorizado.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit).

## 1. Migración efectiva

- Nombre: `00000000000066_add_bulk_attempt_and_export_uncertain_at`.
- Total migraciones: 67 (66 + 1).
- SQL aplicado en laboratorio PostgreSQL 16:
  - `ALTER TABLE "conversation_bulk_items" ADD COLUMN "attempt_number" INTEGER;`
  - `ALTER TABLE "export_jobs" ADD COLUMN "uncertain_at" TIMESTAMPTZ(6);`
- Columnas nullable, sin default, sin backfill, sin índices adicionales, sin nuevas tablas/enums.

## 2. Cambios de schema.prisma

- `ConversationBulkItem.attemptNumber Int? @map("attempt_number")`.
- `ExportJob.uncertainAt DateTime? @map("uncertain_at") @db.Timestamptz(6)`.

## 3. Implementación por modelo

### ConversationBulkItem (P3.2)

- `attemptNumber` se incrementa de forma atómica con `COALESCE(attempt_number, 0) + 1` dentro de la transacción de claim (raw SQL `UPDATE ... RETURNING`), solo si `status='pending'`.
- No se reinicia ni reutiliza generación; filas históricas sin valor se inicializan en el primer claim.
- `claimToken` se conserva como mecanismo de fencing; tenant explícito en `runWithTenant`.
- El barrido de vencidos convierte `running` stale a `uncertain` sin tocar `attemptNumber` (se conserva como identidad histórica).
- Verificados: claim, renovación de lease (`claimedAt`), finalización, fallo, retry (manual), expiración, recuperación tras reinicio.

### ExportJob (P3.3)

- `uncertainAt` se persiste como marcador durable de incertidumbre.
- `markFailed` admite bandera `uncertain` (y método `markUncertain`) que setea `uncertainAt`, con fencing por `claimToken`.
- El watchdog/reconciliador marca `processing` vencido como incierto (`markUncertain`) en lugar de fallo confirmado y no purga ni borra artefactos mientras `uncertainAt` esté seteado.
- La identidad del artefacto sigue siendo `filePath`/`driveFileId` (path determinista por tenant), recuperable tras reinicio.

### InboxEvent (P3.4, sin migración)

- Alternativa sin migración: `status='dead_lettered'` + `lastError` con código `UNCERTAIN_OUTCOME`.
- Excluido del redrive automático (reconciliador solo despacha `pending`/`failed`/`processing`).
- Diferenciación de fallos permanentes por prefijo de código.

### AiToolCall (P3.5, sin migración)

- Alternativa sin migración: `status='failed'` + `errorMessage` con código `UNCERTAIN_EXTERNAL_EFFECT`.
- `ToolRunner` clasifica fallos de tools externas por timeout/red como inciertos y registra el código.
- `InboxEvent` propaga el código y marca `dead_lettered` con `UNCERTAIN_OUTCOME`, sin reintento.

## 4. Validación

- Prisma validate: OK.
- Prisma generate: OK.
- Prisma migrate status: 67 migraciones, up to date.
- Migración limpia (base vacía): 67 aplicadas, 0 errores.
- Typecheck: OK.
- Typecheck tests: OK.
- Lint: OK (1 warning preexistente en `prisma.ts:13`).
- Build: OK.
- Unit Jest: 197 suites pasadas + 1 suite fanout (falla por emulador Pub/Sub, no por código).
- PostgreSQL Jest: 13 suites pasadas + 1 suite realtime-ingress (falla por emulador Pub/Sub) + bulk-actions pasada tras corrección.
- Compose config -q: dev/QA/prod OK.
- git diff --check: OK.

## 5. Riesgos residuales

- El suite fanout de Pub/Sub depende del emulador y no se pudo validar en este entorno.
- La prevención cross-turn de reejecución de herramientas IA inciertas depende de estructuras existentes; se documenta como deuda hasta autorización de migración si se requiere.
- B4-R2 (WhatsApp/outbox/campañas) no iniciado.

## 6. Próxima acción exacta

Solicitar autorización para reanudar B4-R2 bajo la estrategia de persistencia demostrada. No iniciar B5.
