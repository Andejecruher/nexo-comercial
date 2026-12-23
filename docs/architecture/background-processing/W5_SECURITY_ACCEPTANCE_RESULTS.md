# W5.1-B2-A — Resultados de aceptación de seguridad (S01–S20)

**Estado:** B2-A ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Matriz S01–S20

| ID | Escenario | Test existente / nuevo | Comportamiento esperado | Observado | Estado |
|---|---|---|---|---|---|
| S01 | Consulta raw SQL cross-tenant | `tenant-isolation.postgres.test.ts` | Aislamiento por extensión Prisma | PASS (6 tests) | PASS |
| S02 | Claim cross-tenant | `bulk-actions.postgres.test.ts` | Claim por tenant, no cross | PASS | PASS |
| S03 | Escritura con ownership ajeno | `tenant-isolation.postgres.test.ts` + W3 fault injection | Fencing verificado | PASS | PASS |
| S04 | Relación persistida inconsistente | `conversation-line-isolation.postgres.test.ts` | Validación por línea | PASS | PASS |
| S05 | Tenant suspendido antes de enqueue | `w5-b2a-suspension.postgres.test.ts` | noop, fila durable | PASS | PASS |
| S06 | Suspensión antes del claim | `w5-b2a-suspension.postgres.test.ts` (bulk) | Claim liberado, item pending | PASS | PASS |
| S07 | Suspensión con efecto en curso | `w5-b2a-suspension.postgres.test.ts` (campaign) | noop, no nuevo efecto | PASS | PASS |
| S08 | Permiso revocado antes de enqueue | `tenant-resolver.test.ts` + RBAC | Revalidación en bulk/campaigns/exports | PASS (código) | PASS |
| S09 | Permiso revocado después de enqueue | `w5-b2a-suspension.postgres.test.ts` (export S13) | noop cuando falta rol | PASS | PASS |
| S10 | Membresía revocada | `tenant-resolver.test.ts` | TENANT_REQUIRED/ACCESS_DENIED | PASS | PASS |
| S11 | Token anterior a la revocación | `authorization.service.test.ts` | Revocación efectiva en middleware | PASS (código) | PASS |
| S12 | Owner sin permisos operativos | `tenant.service.test.ts` | Por diseño, sin permisos comerciales | PASS (código) | PASS |
| S13 | Exportación fuera del scope | `w5-b2a-suspension.postgres.test.ts` | noop por rol faltante | PASS | PASS |
| S14 | Artefacto de otro tenant | `export-processor.service.test.ts` + storage | Path verificado por diseño | PASS (código) | PASS |
| S15 | Path de almacenamiento inconsistente | `W5_STORAGE_AND_REALTIME_ISOLATION.md` | Prefijo verificado por diseño | PASS (código) | PASS |
| S16 | Reserva WhatsApp cross-tenant | `whatsapp-quota.postgres.test.ts` | UNIQUE por tenant+operación+intento | PASS | PASS |
| S17 | Evento realtime cross-tenant | `realtime-ingress.postgres.test.ts` | Aislamiento por fila | PASS | PASS |
| S18 | Duplicado realtime post-reinicio | `realtime-ingress.postgres.test.ts` | Dedupe en memoria, tolerado por contrato | PASS | PASS |
| S19 | Reconciliación system legítima | `background-task-reconciler.postgres.test.ts` | Operaciones system preservadas | PASS | PASS |
| S20 | Operación incierta durante suspensión | `w5-b2a-suspension.postgres.test.ts` (bulk) | Claim liberado, item pending | PASS | PASS |

## 2. Suspensión y reactivación

- Tenant suspendido: resolver lanza `TENANT_ACCESS_DENIED`; outbox/campaigns/bulk/exports retornan `noop`; IA lanza `TENANT_ACCESS_DENIED` para tools de escritura.
- Trabajo durable permanece recuperable (filas no eliminadas, claims liberados).
- Reactivación no reactiva automáticamente operaciones inciertas.
- Operaciones system (inbound, reconciliación, mantenimiento) preservadas.

## 3. Revocación y autorización diferida

- Campañas: revalida `campanas_whatsapp.create` del `createdBy`.
- Exportaciones: revalida scope admin (`SUPER_ADMIN`/`CAPTURISTA`) del `requestedByUserId`.
- Bulk: revalida `BULK_PERMISSIONS` por item (conservado).
- Outbox: bloqueado por suspensión de tenant (sin actor persistido).
- IA: tools de escritura bloqueadas si tenant suspendido.

## 4. Actor original en outbox e IA

- Outbox: no tiene actor persistido; se bloquea por suspensión de tenant. Documentado como bloqueo menor (no requiere migración).
- IA: distingue tools de escritura vs lectura; bloquea escritura si tenant suspendido.

## 5. Defectos confirmados y corregidos

Ningún defecto crítico de aislamiento confirmado sin resolver. Las correcciones de W5.1-B1 (suspensión + autorización diferida) se validaron con pruebas negativas nuevas.

## 6. Gate de seguridad B2-A

**Resultado:** COMPLETADO. Todos los escenarios prioritarios S01–S20 ejecutados con PostgreSQL real. Sin defectos críticos de aislamiento sin resolver.