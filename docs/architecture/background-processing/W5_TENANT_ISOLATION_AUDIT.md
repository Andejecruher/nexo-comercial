# W5.0-A — Auditoría de aislamiento multi-tenant

**Estado:** W5.0 (solo lectura/auditoría, sin cambios funcionales).
**Rama:** `develop` · **HEAD:** `4997a89710ee21c0abc4855ab0019004c1207e73`.
**Migraciones:** 68 (sin cambios).
**Evidencia de ejecución:** Prisma validate OK; `migrate status` 68/68 up to date en laboratorio PG 16 aislado; backend/frontend typecheck OK; `git diff --check` OK.

## 1. Mecanismos existentes

| Mecanismo | Implementación | Alcance | Estado |
| --- | --- | --- | --- |
| Contexto ALS | `backend/src/database/tenant-context.ts` (`tenantContextStorage`, modos `tenant`/`system`) | Toda la cadena async de una request/job | Implementado |
| `runWithTenant` | Fija `{mode:'tenant', tenantId}`; valida no vacío | Ejecución tenant-scoped | Implementado, fail-closed |
| `runAsSystem` | Bypass explícito con `reason` y log `tenant.system_context` | Plataforma/cron/webhooks | Implementado, auditable por log |
| Extensión Prisma | `backend/src/database/prisma-tenant.extension.ts` (`applyTenantScopeToArgs`) | 44 modelos con tenant (42 operativos + 2 gestión) + 2 híbridos | Implementado |
| Modelos protegidos | `TENANT_SCOPED_MODELS` (44), `HYBRID_TENANT_MODELS` (`AiTool`, `AuditLog`) | Operaciones soportadas | Implementado |
| Modelos globales | `Tenant`, `User`, `Role`, `Permission`, `Neighborhood`, `RefreshSession`, etc. | Sin filtro por tenant | Por diseño |
| Resolución de tenant | `tenant-resolver.service.ts` (header/claim/membresía/fallback) | Requests autenticadas | Implementado, fail-closed por defecto |
| Membresía | `TenantMembership` (`active/invited/suspended`) | Acceso por usuario/tenant | Implementado |
| Estado de tenant | `TenantStatus` (`pending/active/inactive/suspended`) | Estado administrativo | Implementado |
| Fencing | `claimToken`, `lockedBy`, `lockedAt`, leases por servicio | Inbox/outbox/campaña/media/bulk/export/realtime | Implementado (W2) |
| Identidad de jobs | `ConversationBulkJob.actorId/requestKey/hash`; `ExportJob.id`; outbox `(tenantId,idempotencyKey)` | Durable | Implementado |
| Permisos | `Permission`/`RolePermission` (70 slugs, 18 módulos) | RBAC global por rol | Implementado |
| ScopeService | `ScopeService.resolveScope` (admin/none) | Solo `SUPER_ADMIN`/`CAPTURISTA` | Limitado |

## 2. Garantías demostradas

| Garantía | Evidencia | Alcance |
| --- | --- | --- |
| Sin contexto ALS ⇒ error en modelos protegidos | `prisma-tenant.extension.test.ts`, unit tests | Modelos scoped/híbridos |
| `tenantId` explícito distinto ⇒ `TENANT_ISOLATION_VIOLATION` | Extensión + tests | CRUD soportado |
| Lecturas híbridas ven tenant + globales, nunca otro tenant | `mergeHybridReadWhere` | `AiTool`, `AuditLog` |
| Resolución por membresía activa | `tenant-resolver.service.ts` | Requests autenticadas |
| Fallback default deshabilitado por defecto | `ALLOW_DEFAULT_TENANT_FALLBACK=false` | Producción/dev |
| Tenant derivado de `communication_lines` para webhooks | `resolveTenantByCommunicationLine` | Inbound Meta |
| Aislamiento PG demostrado | `tenant-isolation.postgres.test.ts`, `conversation-line-isolation.postgres.test.ts` (21 tests PASS en lab) | Tenant A/B |
| Bulk claims/fencing | `bulk-actions.postgres.test.ts` (3 tests PASS) | Claims, uncertain, cooldown |
| Cuota WhatsApp por tenant | `whatsapp-quota.postgres.test.ts` (8 tests PASS) | Buckets/reservas |
| Fail-closed en descubrimiento system | `runAsSystem` + dispatch por ID | Reconciliador |

## 3. Garantías parcialmente demostradas / documentadas

| Área | Lo que existe | Limitación residual |
| --- | --- | --- |
| `runAsSystem` | Bypass explícito con reason + log | No existe auditoría durable de cada invocación (solo log estructurado); no hay listado centralizado ni retención garantizada |
| Permisos de owners | `TenantMembership.isOwner`, `Tenant.ownerId` | No hay capabilities comerciales ni matriz owner vs panel; el owner creado con `roles: []` no tiene permisos operativos |
| Scope histórico | `ScopeService` solo admin/none | No hay scope por departamento/owner/recurso; datos operativos globales por rol |
| Raw SQL | Filtros explícitos en inbox/outbox/realtime/bulk/media/campaña/cuota | Cada consulta debe revisarse individualmente; la extensión Prisma no cubre `$queryRaw`/`$executeRaw` |
| Relaciones | `tenantId` en modelos y FKs | No todas las relaciones tienen FK a `Tenant` con cascade; algunas (ej. `Department`, `Tag`) dependen de tenant pero la integridad cross-tenant debe verificarse caso por caso |
| Acceso histórico | No implementado como concepto separado | No existe scope "histórico" ni capability de lectura histórica; solo datos actuales por tenant |
| Suspension del tenant | `TenantStatus.suspended` existe | No se verificó que todos los workers detengan efectos al suspender un tenant (ver matriz de autorización) |
| Revocación de permisos | RBAC por token (access JWT) | Access token vigente conserva permisos hasta expiración (15 min por defecto); no hay invalidación inmediata |

## 4. Riesgos cross-tenant identificados (sin evidencia de vulnerabilidad confirmada)

1. **Raw SQL sin extensión**: los procesadores usan `$queryRaw`/`$executeRaw` con filtros manuales por `tenantId`. Un error de filtro podría ampliar el scope. Requiere revisión por consulta (W5.1).
2. **Batch windows**: `reconcileBatchWindows` usa `NOT EXISTS` correlacionado por `tenant_id`, `phone` y `generation` (verificado en código actual). La documentación previa sugería falta de correlación; el código actual sí correlaciona. Mantener prueba cross-tenant.
3. **System discovery**: `runAsSystem` descubre trabajo de todos los tenants. La garantía es que solo despacha por ID y ejecuta en contexto tenant del registro persistido; no se debe fabricar scope desde payload.
4. **Storage paths**: export/media derivan paths por tenant; export verifica prefijo al marcar ready. Requiere verificación de coherencia antes de borrar/subir.
5. **Realtime**: comparar tenant de fila con envelope y destinatario; actualmente el consumidor deduplica en memoria (60 s) y pierde memoria al reiniciar.
6. **Cuota WhatsApp**: buckets por tenant (`tenant_line`) y por línea (`line`); reservas con `tenant_id`. Cross-tenant por bucket key debe seguir verificándose.

## 5. No se deshabilitó fail-closed

No se modificó código. `ALLOW_DEFAULT_TENANT_FALLBACK` y `PUBLIC_TENANT_REGISTRATION_ENABLED` permanecen `false` por defecto. `runAsSystem` sigue siendo explícito y auditado por log.

## 6. Conclusión W5.0-A

El aislamiento base (ALS + extensión Prisma + resolución por membresía + fencing) está implementado y parcialmente probado. Las garantías de raw SQL, relaciones, storage, realtime y suspensión requieren auditoría adicional por caso y pruebas cross-tenant específicas (W5.1).

## 7. W5.1-A

Auditoría estática y documentación en `W5_RAW_SQL_ISOLATION_VALIDATION.md`. No se confirmó defecto de aislamiento en raw SQL por revisión estática; validación negativa automatizada queda para W5.1-B.
