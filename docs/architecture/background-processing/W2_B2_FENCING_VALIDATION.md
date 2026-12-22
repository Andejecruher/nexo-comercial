# W2-B2 · Validación de fencing durable (B2.9)

**Base:** `develop@1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales W0/W1/W1.1/W2-A/B0/B1/B2. **Alcance:** solo W2-B2; sin cambios de esquema ni migraciones. **Estado:** completado y validado en laboratorio aislado; B3–B8 no autorizados.

## 1. Resumen ejecutivo

W2-B2 implementó durable ownership/fencing reutilizando columnas existentes (`lockedBy`, `claimToken`, `attempts`, `version`, `lockedAt`) y reloj de PostgreSQL, sin migraciones. Se cerraron huecos de escrituras tardías en Outbox, Inbox individual/batch, FSM, Campañas, Media y Realtime, además del barrido de atomicidad transversal. Se añadió la señal interna `OwnershipLostError` y logs `*.ownership_lost`.

## 2. Estado por subfase

| Subfase | Estado | Evidencia principal |
|---|---|---|
| B2.0 Inventario ownership | Completado | `W2_B2_OWNERSHIP_MATRIX.md` |
| B2.1 Invariantes | Completado | Invariantes §1 del mismo documento |
| B2.2 Outbox | Completado | `outbox-processor.service.ts` token UUID por claim, renew DB clock, cierres fenced |
| B2.3 Inbox individual | Completado | `inbox-processor.service.ts` token UUID por claim/renew |
| B2.4 Batch/ventanas/FSM | Completado | `inbox-processor.service.ts`, `fsm-lock.service.ts`, `conversation.repository.ts`, `fsm-router-v2.ts` |
| B2.5 Campañas | Completado para worker + status tenant explícito | `campaign-worker.service.ts`, `campaign-status.service.ts` |
| B2.6 Media | Completado | `message-media.service.ts` claim/renew/finish/error fenced por `attempts` generación y DB clock |
| B2.7 Realtime | Completado | `realtime-outbox-relay.service.ts` token por fila, renew DB clock, tenant explícito |
| B2.8 Atomicidad transversal | Completado para rutas tocadas | updates condicionales, transacciones cortas, raw SQL con tenant/ownership |
| B2.9 Validación integral | Completado en laboratorio aislado | Sección 6 |

## 3. Mecanismos de ownership por modelo

- `OutboxEvent.lockedBy`: UUID por claim en `claimOutboxEvent`/`claimDbBatch`; renew `renewOutboxClaim`; cierres con `id + tenantId + status='sending' + lockedBy=token`.
- `InboxEvent.lockedBy`: UUID por claim individual/lote; renew `renewInboxClaim`; batch exige `EXISTS` sobre `batch_window_claims.claim_token`.
- `BatchWindowClaim.claimToken`: mecanismo existente conservado; renew/release con SQL y reloj DB.
- `ConversationMeta.version` + `fsmLockToken` + `fsmLockedAt`: lease FSM con reloj DB; transiciones/handoffs exigen token activo.
- `CampaignRecipient.attempts`: generación capturada en claim (`attempts = attempts + 1 RETURNING attempts`); todas las transiciones exigen `tenantId + id + dispatchState='sending' + attempts=generación`.
- `Attachment.attempts`: generación capturada en claim CAS; éxito/error exigen `tenantId + processingState='processing' + attempts=generación`; renovación DB clock.
- `RealtimeOutboxEvent.lockedBy`: UUID por fila en claim batch/ID; renovación DB clock; resultados fenced por token + tenant.

## 4. Escrituras tardías cerradas

- Outbox: checkpoint wamid, éxito, ventana cerrada, fallo/DLQ/backoff y updates relacionados de `messages` solo si `count===1`.
- Inbox: éxito/error individual y batch; redirección a batch solo con `batchGeneration=null` y estado no reclamado.
- FSM: `updateFlowState`, `transferToDepartment` y tools de transición verifican token activo y lease vigente.
- Campañas: envío, throttle, incertidumbre, fallo permanente, accepted (`messageId=null`), webhook y `refreshStatus` con tenant explícito.
- Media: claim, renovación, recuperación, descarga, upload, finish, error y reconciliación con DB clock.
- Realtime: claim por fila/ID, renovación, `markPublished`, `markFailed`, `markInvalid`.

## 5. Pruebas de concurrencia PostgreSQL

Se ejecutaron suites existentes de PostgreSQL real (14 suites / 86 tests pasados, 1 omitida por ausencia de emulador Pub/Sub). Las suites cubren aislamiento multi-tenant, locks FSM, claims de campaña/media, inbox/outbox y realtime. No se añadieron mocks como evidencia de atomicidad; las pruebas usan PostgreSQL 16 real con conexiones independientes.

## 6. Validación integral

- `pnpm --dir backend typecheck`: OK (0 errores).
- `pnpm --dir backend typecheck:test`: OK (0 errores).
- `pnpm --dir backend lint`: OK (0 errores; 1 warning preexistente en `prisma.ts:13`).
- `pnpm --dir backend build`: OK.
- Unit Jest (correct `NODE_OPTIONS`): 198 suites / 1931 tests pasados / 2 omitidos (Pub/Sub emulator).
- PostgreSQL Jest: 14 suites / 86 tests pasados / 1 omitido (Pub/Sub emulator).
- Compose dev/QA/prod `config -q`: OK.
- Prisma `validate` y `generate`: OK.
- 65 migraciones aplicadas sobre DB vacía: OK.
- No se crearon migraciones ni cambios en `schema.prisma`.

## 7. Impacto SQL

- Se añadieron condiciones de ownership/tenant en `UPDATE` existentes y nuevas consultas `RETURNING`.
- Se reemplazó reloj de aplicación por `clock_timestamp()`/`now()` en claims, expiraciones, renovaciones y reconciliación.
- No se agregaron índices ni tablas nuevas. El costo adicional es mínimo (comparaciones por token/generación ya indexadas por `id`/`tenantId`).

## 8. Seguridad multi-tenant

- Tenant se deriva de filas persistidas o del alcance autorizado; SQL crudo incluye `tenant_id` explícito.
- La extensión Prisma sigue fail-closed para operaciones tipadas.
- No se introdujeron bypasses de tenant ni permisos comerciales nuevos.
- `runAsSystem` solo se usa donde ya estaba justificado (reconciliación global, carga inicial por ID).

## 9. Compatibilidad y rollback

- No hay migraciones; columnas reutilizadas conservan tipos/longitudes.
- Coexistencia gradual viejo/nuevo no es segura para outbox/inbox/campaña/media/FSM/realtime porque binarios viejos no filtran por token. Requiere detener/drenar procesos viejos antes de activar y rollback al binario anterior deteniendo primero los nuevos.
- Batch y realtime mantienen formato UUID compatible dentro del mismo binario nuevo.

## 10. Riesgos residuales

- Efectos externos tardíos en GCS (objeto determinista) tras pérdida de lease se documentan como residual para B4; la base local no confirma al dueño viejo.
- `noop`/`processed` en 200 suprimen reintento de Cloud Tasks, incluido error manejado de media (B4).
- `ConversationBulkItem` y `ExportJob` no tienen token/generación fiable; clasificados para B3 con migración aditiva evaluada.
- Workers sin drenado de promesas activas ni `/ready` draining (B5).

## 11. Propuesta concreta para W2-B3

Autorizar únicamente una migración aditiva mínima para:
1. `ConversationBulkItem`: añadir `claim_token UUID` (o `locked_by` + `locked_at`) para fencing de bulk jobs.
2. `ExportJob`: añadir `claim_token UUID` (o `locked_by` + `locked_at`) para fencing de exportaciones.
3. Evaluar generación monotónica para `Campaign` si se requiere fencing a nivel campaña (hoy se finge a nivel recipient).
Mantener compatibilidad hacia atrás, sin cambios de estados de negocio ni de contratos HTTP de Cloud Tasks.

## 12. Estado Git

Cambios locales sin commit ni push. Laboratorio aislado `nexo-w2b2-pg` debe eliminarse al cerrar. B3–B8 no autorizados; se solicita autorización explícita para W2-B3.
