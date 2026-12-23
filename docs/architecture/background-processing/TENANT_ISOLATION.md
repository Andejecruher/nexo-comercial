# Aislamiento · alcance demostrado y comprobaciones pendientes

**Descubrir trabajo globalmente no autoriza el efecto.** `backend/src/database/tenant-context.ts` define dos modos ALS, `tenant` y `system`. `PrismaService` instala `prisma-tenant.extension.ts`: falla sin contexto en modelos protegidos, valida/inserta `tenantId` y trata por separado modelos globales e híbridos. El SQL raw y las relaciones incluidas en una consulta deben examinarse individualmente. `runWithTenant` fija un ID, no verifica por sí mismo estado, membresía ni capability.

| Frontera | Evidencia en esta revisión | Verificación necesaria antes del cambio |
|---|---|---|
| Tarea por ID | Inbox, outbox, campaña, export y realtime cargan la fila persistida antes de cambiar a su tenant. Schemas HTTP estrictos para ID y batch. | Comprobar estado activo y autoridad para esa operación, relaciones evento/mensaje/conversación/línea/adjunto y actor revocado. Separar auth del llamador de autorización del efecto. |
| Batch | Migración 63: PK por tenant/teléfono/generación. El poller pasa tenant persistido, el contrato HTTP solo lleva teléfono/generación; `resolveBatchTenant` rechaza varios candidatos. | El `NOT EXISTS` en `background-task-reconciler.service.ts:reconcileBatchWindows` no correlaciona tenant. Probar mismo teléfono/generación en dos tenants y recuperación independiente; preferir referencia durable inequívoca, no añadir autoridad al JSON. |
| Línea y almacenamiento | `WhatsAppLineConfigResolver` valida línea activa; campañas/media usan `allowDefault:false`; caché de línea lleva contexto y valida tenant. `MessageMediaService` deriva path por tenant/línea; export comprueba prefijo del path al marcar ready. | Verificar coherencia entre relaciones y credenciales al reclamar y antes de enviar/borrar. En realtime comparar tenant de fila con envelope; en export revisar el alcance persistido frente a permisos vigentes. |
| Actor y plataforma | Bulk vuelve a comprobar permisos; `ScopeService.resolveScope` deriva alcance de roles. Provisión/activación son flujos separados. `ALLOW_DEFAULT_TENANT_FALLBACK` y `PUBLIC_TENANT_REGISTRATION_ENABLED` por defecto falsos. | No convertir scope de usuario, snapshot JSON ni cabecera en `system`. Distinguir autoridad histórica de plataforma, identidad verificada de tenant y operador técnico. No se identificó en esta base el contrato completo de capabilities comerciales descrito en el encargo. |
| Equidad | Bulk serializa a nivel global; campañas hacen hasta cinco envíos paralelos; colas delivery comparten outbox/campaña. | Medir p95 de inbound/outbound mientras otro tenant hace campaña; acotar por tenant/línea y reservar capacidad para tráfico transaccional. El límite por cola no garantiza equidad. |

**Pruebas requeridas:** dos tenants sintéticos; tenant suspendido/capability apagada, línea/credencial ajena, mensaje/adjunto/campaña inconsistente, scope ausente o histórico falsificado y payload que contradice persistencia: rechazo **antes** del proveedor y sin escritura cruzada. Probar tenants concurrentes y noisy neighbor además de acceso por ID. Las suites PG actuales prueban una parte, no toda esta matriz.

**Cambios W1:** la reconciliación de atención corre por tenant en ALS; la supresión por claim completado en ventanas correlaciona `tenant_id`; el despacho de bulk/media valida el registro persistido antes de ejecutar en el tenant dueño.

**Estado W1:** no se concedieron permisos, no se habilitó envío comercial, no se cambiaron flags ni se sembraron clientes; el estado efectivo de capacidades comerciales en instalaciones reales no se comprobó. Mantener separación entre ownership del tenant y permisos operativos. Referencias existentes: [seguridad](../../saas/tenant-management/SECURITY_BOUNDARIES.md), [provisión](../../saas/tenant-management/OWNER_PROVISIONING.md) y [matriz por procesador](RESPONSIBILITY_MATRIX.md).

**W5.0:** auditoría de aislamiento documentada en `W5_TENANT_ISOLATION_AUDIT.md`. No se deshabilitó fail-closed ni se concedieron permisos. Garantías raw SQL, suspensión y revocación quedan como riesgos residuales para W5.1.

**W5.1-A:** validación documentada en `W5_RAW_SQL_ISOLATION_VALIDATION.md` y `W5_SECURITY_VALIDATION.md`. No se confirmó defecto de aislamiento en raw SQL por auditoría estática; suspensión y revocación quedan como decisiones pendientes.

**W5.1-B2-A:** validación de seguridad completada. Suspensión, revocación y autorización diferida validadas con PostgreSQL real. Ver `W5_SECURITY_ACCEPTANCE_RESULTS.md`.
