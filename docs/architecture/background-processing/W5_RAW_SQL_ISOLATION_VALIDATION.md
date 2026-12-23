# W5.1-A1 — Inventario y validación de raw SQL

**Estado:** W5.1-A (auditoría + documentación; sin cambios de código).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Inventario

| Área | Archivo | Función | Tipo | Contexto | Origen tenantId | Predicado aislamiento | Observación |
| --- | --- | --- | --- | --- | --- | --- |
| Inbox | `inbox-processor.service.ts` | `renewInboxClaim` | UPDATE | tenant | `item.tenantId` | `tenant_id = item.tenantId` | OK |
| Inbox | `inbox-processor.service.ts` | `claimDbBatch` | SELECT/UPDATE | system (discovery) | fila persistida | `ie.tenant_id = eligible.tenant_id` | Descubrimiento cross-tenant legítimo; ejecución por tenant |
| Inbox | `inbox-processor.service.ts` | `claimInboxEvent` | UPDATE | tenant | `requireTenantId()` | `tenant_id = tenantId` | OK |
| Inbox | `inbox-processor.service.ts` | `resolveBatchTenant` | SELECT | system | `communication_lines` | por línea | OK |
| Outbox | `outbox-processor.service.ts` | claim/renew | SELECT/UPDATE | system/tenant | fila persistida | `tenant_id` en predicados | Revisar paths de línea |
| Campañas | `campaign-worker.service.ts` | `processCampaign` | SELECT/UPDATE | tenant | `campaign.tenantId` | `tenant_id = tenantId` | fetch directo a Meta; cuota por línea |
| Bulk | `bulk-action-worker.service.ts` | `tick` claim | SELECT/UPDATE | system | fila persistida | `tenant_id` en ejecución | Advisory lock global |
| Export | `export-processor.service.ts` | `findNextQueuedId`/`getById` | SELECT | system/tenant | job persistido | `tenantId` del job | Scope persistido |
| Media | `message-media.service.ts` | `reconcile`/`processRow` | SELECT/UPDATE | system/tenant | `row.tenantId` | `tenant_id = tenantId` | Path por tenant/línea |
| Realtime | `realtime-outbox-relay.service.ts` | `claimBatch`/`processRow` | SELECT/UPDATE | system/tenant | fila persistida | `tenant_id` en predicados | Dedupe en memoria |
| Cuota | `whatsapp-quota.service.ts` | `reserve`/`release`/`markUncertain` | INSERT/UPDATE | tenant | operación | `tenant_id` en reserva | Locks por dimensión |
| Otros | `fsm-lock.service.ts`, `message.service.ts`, `inbound-ingestion.service.ts`, `reaction.service.ts` | advisory locks | EXECUTE | tenant/system | contexto | tenant en lock string | Revisar |

## 2. Diferenciación descubrimiento vs ejecución

- Descubrimiento system: `runAsSystem`, proyección mínima por ID, despacho por ID.
- Ejecución: `runWithTenant(tenantId persistido)`, validación de relaciones/ownership antes del efecto.
- No se exige `tenantId` a consultas globales legítimas (Tenant, User, Role, Permission, Neighborhood).

## 3. Resultado

No se confirmó un defecto de aislamiento en raw SQL durante esta auditoría estática. Los predicados por `tenant_id` están presentes en las rutas revisadas. Queda pendiente la validación negativa automatizada por escenario (S01-S04) para W5.1-B.
