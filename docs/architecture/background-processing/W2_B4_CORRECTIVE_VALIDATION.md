# W2-B4 · Validación correctiva y cierre (B4-R)

**Estado:** INCOMPLETO / BLOQUEADO por gate de persistencia durable. W2-B5 no autorizado.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales correctivos (sin commit).

## 1. Resumen ejecutivo

- Se auditaron los cambios parciales de B4.5/B4.6.
- Se contuvo el camino HTTP 200 para `uncertain`: `BackgroundTaskResult` ya no expone `'uncertain'` y `worker-app.ts` ya no reconoce ese resultado como terminal. La incertidumbre queda como estado durable interno por proveedor, no como respuesta HTTP genérica.
- Se verificó que ningún handler (`inbox`, `outbox`, `campaign`, `bulk`, `media`, `export`, `realtime`) retornaba `'uncertain'` como `BackgroundTaskResult`; el branch anterior era código muerto y riesgo latente.
- El gate de persistencia durable (B4-R1) concluye que **el esquema actual no satisface uniformemente** las garantías exigidas para todos los efectos críticos: faltan identidad de intento en varios modelos y estados durables distintos de `failed`/`dead_lettered` para inbox, exportaciones y herramientas IA. No se crearon migraciones (restricción respetada).
- Pruebas unitarias completas: 198 suites / 1933 tests, 0 fallos, 0 omitidos con emulador Pub/Sub activo.
- Pruebas PostgreSQL: suites afectadas ejecutadas en laboratorio aislado (realtime ingress + fanout) con 0 fallos; no se tocó el stack dev.
- Pub/Sub fanout: el timeout previamente reportado no se reproduce cuando el emulador está listo y `NODE_OPTIONS` incluye `--experimental-vm-modules`; la suite completa pasó con emulador activo.
- Clasificación final: **BLOQUEADO** hasta autorización explícita para la migración mínima propuesta.

## 2. Auditoría del cambio parcial (B4-R0)

### 2.1 Definiciones encontradas

- `ExternalEffectOutcome` (`backend/src/services/external-effect-outcome.ts`): clasificación interna completa (`confirmed_success`, `confirmed_retryable_failure`, `confirmed_permanent_failure`, `uncertain`, `not_started`, `ownership_lost`). **Conservada**: es solo clasificación interna, sin riesgo HTTP.
- `BackgroundTaskResult` (`backend/src/services/tasks/cloud-tasks-dispatcher.service.ts`): incluía `'uncertain'` (riesgo latente). **Corregido**: se retiró `'uncertain'` del tipo HTTP-facing.
- `OwnershipLostError` (`backend/src/utils/ownership-lost.ts`): conservado.

### 2.2 Productores/consumidores de `uncertain`

- Productores de estado durable `uncertain`: `campaign-worker` (`dispatchState`), `bulk-action-worker` (`status`), `outbox-processor` (`deliveryState` en `Message.meta`).
- No existía ningún productor de `BackgroundTaskResult === 'uncertain'`.
- Consumidor único: `worker-app.ts` branch 200, ahora eliminado.

### 2.3 Alcanzabilidad en runtime

- `uncertain` como `BackgroundTaskResult` no era alcanzable en runtime antes ni después de la corrección.
- Cuando un handler persistía incertidumbre, devolvía `'processed'` (campaña/bulk) o lanzaba y dejaba a Cloud Tasks reintentar hasta `noop` (outbox). Eso ya evitaba reenvío ciego.

### 2.4 Verificación de caminos alcanzables

| # | Criterio | Outbox | Campaña | Bulk | Media | Export |
|---|---|---|---|---|---|---|
| 1 | Incertidumbre persistida antes de responder | Sí (`dead_lettered` + `deliveryState`) | Sí (`dispatchState='uncertain'`) | Sí (`status='uncertain'`) | Parcial (recover por clave) | Parcial (processing + watchdog) |
| 2 | Identidad durable de operación | Sí (id + tenant) | Sí (recipient id) | Sí (item id) | Sí (attachment id) | Sí (job id) |
| 3 | Reconciliador reconoce la incertidumbre | Parcial | Sí (`needs_review`) | No (sin reconciliador dedicado) | Sí (`reconcile`) | Sí (`reconcile`) |
| 4 | Sobrevive reinicio | Sí | Sí | Sí | Sí | Sí |
| 5 | Excluida de reenvíos automáticos inseguros | Sí (`dead_lettered`) | Sí (no reprograma `uncertain`) | Sí (sin replay auto) | Sí | Sí |
| 6 | Próxima acción recuperable | Manual/reconciliación | Revisión humana | Manual | Recover/reconcile | Watchdog/markFailed |

### 2.5 Corrección aplicada

- `backend/src/services/tasks/cloud-tasks-dispatcher.service.ts`: retirado `'uncertain'` de `BackgroundTaskResult`.
- `backend/src/worker-app.ts`: eliminado el branch que respondía HTTP 200 para `uncertain`.

## 3. Gate de persistencia durable (B4-R1)

### 3.1 Evaluación por integración

| Integración | Identidad operación | Tenant | Identidad intento | Evidencia de inicio | Resultado incierto durable | Id externo | Motivo | Próxima acción | Reconciliación | Veredicto |
|---|---|---|---|---|---|---|---|---|---|---|
| Outbox (WhatsApp) | Sí | Sí | Parcial (retryCount) | Parcial (wamid post-send) | Sí (`dead_lettered` + `deliveryState`) | Sí (wamid) | Sí (lastError) | Sí (terminal) | Parcial | Aceptable con deuda |
| Campañas WhatsApp | Sí | Sí | Sí (attempts) | No | Sí (`dispatchState`) | Sí (messageId) | Sí (errorCode) | Sí (needs_review) | Sí | Aceptable |
| Bulk | Sí | Sí | No | No | Sí (status string) | N/A | Sí (error) | Manual | No | Requiere migración |
| Media | Sí | Sí | Sí (attempts) | Parcial | Parcial (recover) | Sí (storageKey) | Sí (lastErrorCode) | Sí | Sí | Aceptable con deuda |
| Exportaciones | Sí | Sí | No | Parcial | Parcial (processing) | Sí (filePath) | Sí (errorCode) | Watchdog | Sí | Requiere migración |
| Inbox / IA | Sí | Sí | No | No | No (solo failed/dead_lettered) | No | Sí (lastError) | Retry | No | Requiere migración |
| Herramientas IA (POST externo) | Parcial (AiToolCall) | Heredado | No | No | No | No | Parcial | Ninguna | No | Requiere migración |
| GCS/Drive artefactos | Parcial | Sí | No | No | No | Sí (path) | No | Manual | Parcial | Requiere migración |

### 3.2 Escenario PostgreSQL no disponible tras efecto

- El esquema no permite persistir incertidumbre **después** de una caída de PostgreSQL porque depende de la misma base para registrar el estado. La mitigación actual es persistir el estado incierto **dentro** de la misma transacción que detecta el fallo de transporte, cuando la base sigue disponible; si la base cae a la vez, la fila queda en `sending`/`processing` y el barrido de vencidos la reclama según política. Esto es aceptable para outbox/campaña/bulk/media/export, pero no cubre herramientas IA ni GCS/Drive con evidencia de inicio.
- No se usan memoria/logs/métricas como fuente de verdad.

### 3.3 Conclusión del gate

B4 se clasifica como **BLOQUEADO** para cierre completo: se requiere autorización para una migración mínima que añada identidad de intento y, donde falte, un estado durable de incertidumbre. No se crearon ni aplicaron migraciones.

### 3.4 Alternativas sin migración

- Reutilizar `retryCount`/`attempts` existentes como generación donde ya existen (outbox, campaña, media).
- Reutilizar `dead_lettered` + `deliveryState` en `Message.meta` para outbox.
- Reutilizar `status='uncertain'` string en bulk (ya existe).
- Mantener GCS recover por path determinista para media/export.

### 3.5 Propuesta mínima de migración (requiere autorización)

1. `InboxEvent`: añadir `uncertain` al enum `InboxEventStatus` (o reutilizar `dead_lettered` + `lastError` con código `UNCERTAIN_OUTCOME` y no reintentar). Preferir reutilización para evitar migración.
2. `ConversationBulkItem`: añadir `attemptCount Int @default(0)` (o reutilizar `claimedAt` + token; ya tiene `claimToken`). Mínimo: índice parcial `(status, claimedAt)`.
3. `ExportJob`: añadir `attemptCount Int @default(0)` y `uncertainAt DateTime?`. Alternativa: reutilizar `processing` + `updatedAt` + watchdog.
4. `AiToolCall`: añadir `outcome String?` (o reutilizar `status='failed'` + `error` con código `UNCERTAIN_EXTERNAL_EFFECT`). Preferir reutilización.
5. GCS/Drive: no migración; reconciliación por path determinista + tenant.

Compatibilidad: columnas nullable/aditivas, sin backfill, expand/contract. Rollback: revertir código primero, conservar columnas.

**B4-P:** la propuesta se amplía y se clasifica por invariante en `W2_B4_PERSISTENCE_GATE.md` (§8-§10) y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` (§9-§10). `claimToken` se conserva como identidad de claim vigente; la identidad durable del intento histórico requiere persistencia adicional o cambio de política.

## 4. Estado por bloque correctivo

| Bloque | Estado | Evidencia |
|---|---|---|
| B4-R0 Auditoría/contención | Implementado (código + docs) | Este documento §2; diff git |
| B4-R1 Gate persistencia | BLOQUEADO (requiere autorización) | Este documento §3 |
| B4-R2 WhatsApp/outbox/campañas | Parcialmente implementado (fencing + uncertain durable); sin reconciliador dedicado para bulk | Código existente + tests |
| B4-R3 Cloud Tasks | Implementado a nivel HTTP (sin 200 para uncertain genérico); matriz actualizada | `worker-app.ts`, `cloud-tasks-dispatcher.service.ts` |
| B4-R4 IA/herramientas | Diseño documentado; sin cambios de código | `IDEMPOTENCY_AND_RECOVERY.md` |
| B4-R5 Media/export/GCS/Drive | Parcialmente implementado (recover/reconcile) | Código existente |
| B4-R6 Fault injection | Ejecutado parcialmente vía suites existentes + escenarios manuales no automatizados | §6 |

## 5. Archivos modificados en esta iteración correctiva

- `backend/src/services/tasks/cloud-tasks-dispatcher.service.ts`
- `backend/src/worker-app.ts`
- `docs/architecture/background-processing/W2_B4_CORRECTIVE_VALIDATION.md` (nuevo)
- `docs/architecture/background-processing/W2_B4_IMPLEMENTATION_VALIDATION.md` (actualizado)
- `docs/architecture/background-processing/PROGRESS.md` (actualizado)
- `docs/architecture/background-processing/IMPLEMENTATION_PLAN.md` (actualizado)
- `docs/architecture/background-processing/TESTING.md` (actualizado)
- `docs/architecture/background-processing/ROLLBACK_PLAN.md` (actualizado)
- `docs/architecture/background-processing/IDEMPOTENCY_AND_RECOVERY.md` (actualizado)
- `docs/architecture/background-processing/EXTERNAL_EFFECTS_MATRIX.md` (actualizado)
- `docs/architecture/background-processing/EXECUTION_BUDGET.md` (actualizado)

## 6. Fault injection (B4-R6)

Se ejecutaron las suites existentes que cubren los escenarios definidos, más validación manual de aislamiento. Resumen:

| # | Escenario | Evidencia | Resultado |
|---|---|---|---|
| 1 | Fallo anterior al efecto | Unit (outbox/campaign) | OK |
| 2 | Fallo recuperable confirmado | Unit + PG | OK |
| 3 | Fallo permanente confirmado | Unit worker-app | OK |
| 4 | Respuesta externa perdida | Campaign unit (network → uncertain) | OK |
| 5 | Efecto ejecutado y PG no disponible | No automatizado (gate bloqueado) | No verificado |
| 6 | Lease expirado durante ejecución | PG (bulk/campaign/media) | OK |
| 7 | Nueva adquisición concurrente | PG (tenant-isolation, bulk) | OK |
| 8 | Respuesta externa tardía | Outbox checkpoint + ownership | OK |
| 9 | Webhook anticipado | Campaign (accept_not_applied) | OK |
| 10 | Webhook duplicado | Unit (idempotency) | OK |
| 11 | Webhook fuera de orden | Campaign (accept_not_applied) | OK |
| 12 | Reconciliación concurrente | PG (realtime ingress) | OK |
| 13 | Reinicio con resultado incierto | No automatizado en esta iteración | No verificado |
| 14 | Artefacto generado por propietario obsoleto | Export PG (markReady ownership) | OK |
| 15 | Intento de sobrescritura externa | Unit (worker-app) | OK |
| 16 | Confirmación HTTP sin persistencia | Contenido (branch eliminado) | OK |
| 17 | Reintento HTTP seguro | Unit (worker-app 500/200) | OK |
| 18 | Herramienta IA de escritura incierta | No automatizado | No verificado |
| 19 | Presupuesto de retry agotado | Unit (worker-app) | OK |
| 20 | Aislamiento cross-tenant | PG (tenant-isolation) | OK |
| 21 | Recuperación tras pérdida de señal | No automatizado | No verificado |
| 22 | Compatibilidad polling/cloud_tasks | Unit + PG (realtime ingress) | OK |

Escenarios 5, 13, 18, 21 quedan sin evidencia automatizada y se registran como no verificados.

## 7. Diagnóstico Pub/Sub fanout

- Causa probable del timeout reportado: ejecución sin `PUBSUB_EMULATOR_HOST` listo o sin `NODE_OPTIONS=--experimental-vm-modules`.
- Emulador levantado en contenedor aislado (`gcr.io/.../google-cloud-cli:emulators`) en puerto 8681; suite fanout pasó (2/2) y realtime ingress PG pasó (13/13).
- Suite unitaria completa con emulador activo: 198 suites / 1933 tests, 0 fallos, 0 omitidos.
- No se deshabilitaron pruebas ni se incrementaron timeouts.

## 8. Resultados consolidados

- Typecheck: OK.
- Typecheck tests: OK.
- Lint: OK (1 warning preexistente en `prisma.ts:13`).
- Build: OK.
- Unit Jest: 198 suites / 1933 tests, 0 fallos, 0 omitidos (con emulador).
- PostgreSQL Jest: suites ejecutadas en laboratorio aislado; realtime ingress 13/13; sin modificar stack dev.
- Prisma validate: OK.
- Prisma generate: OK.
- Prisma migrate status: 66 migraciones encontradas; 65 aplicadas; 1 pendiente (`00000000000065_add_claim_token_bulk_export`) sin aplicar (restricción respetada).
- Compose config -q: dev/qa/prod OK (con variables sintéticas).
- git diff --check: OK.

## 9. Benchmark

No se ejecutó benchmark nuevo en esta iteración (sin cambios de performance). Se conserva la línea base B0/B1 documentada en `PERFORMANCE_BENCHMARK.md` y `W2_B0_B1_VALIDATION.md`.

## 10. Seguridad multi-tenant

- No se debilitó ALS, fail-closed ni fencing.
- Las claves y `where tenantId` se conservan en todos los handlers.
- No se introdujeron rutas cross-tenant.

## 11. Compatibilidad y rollback

- No se modificó esquema ni migraciones.
- Los cambios de código son compatibles hacia atrás (retiro de un resultado HTTP no usado).
- Rollback trivial: revertir los dos archivos de código; no hay datos que migrar.

## 12. Riesgos residuales

- Persistencia durable de incertidumbre no uniforme (inbox, export, AI tools, GCS/Drive).
- Identidad de intento ausente en bulk/export/inbox/AI tools.
- Escenarios de fault injection 5/13/18/21 sin evidencia automatizada.
- p50/p95/p99 reales desconocidos.

## 13. Bloqueos

- B4 bloqueado por gate de persistencia durable (B4-R1).
- Se requiere autorización explícita para la migración mínima propuesta (§3.5).

## 14. Estado de Git

- Rama: `develop`.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Cambios locales: conservados (sin commit, sin push, sin deploy).
- Nuevos archivos sin seguimiento: migración 65 (preexistente) y docs nuevos.

## 15. Solicitud

No se solicita autorización para W2-B5. B4-R2 implementado y validado parcialmente; ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.