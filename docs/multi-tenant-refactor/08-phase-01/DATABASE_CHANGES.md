# Cambios de base de datos · Fase 01

La instalación SaaS crea un esquema independiente (`saas`) en una **base nueva**. No modifica, elimina ni migra tablas de la instalación anterior. El historial anterior de 60 migraciones y su [datamodel](../../../backend/prisma/schema.prisma) siguen en el repositorio.

| Dominio | Tablas lógicas nuevas |
|---|---|
| Identidad | `users`, `refresh_sessions`, `password_resets`, `platform_admins` |
| Empresas | `tenants`, `tenant_settings`, `tenant_memberships`, `tenant_invitations` |
| Roles y permisos | `roles`, `permissions`, `role_permissions`, `tenant_member_roles` |
| Catálogo | `modules`, `plans`, `plan_modules`, `plan_limits`, `subscriptions` |
| Auditoría | `platform_audit_events`, `tenant_audit_events` |
| Marca | `tenant_branding`, `tenant_branding_assets` |
| CRM | `citizens`, `tags`, `citizen_tags` |

**Total en SaaS:** 24 tablas y 24 modelos; Prisma registra las migraciones en una tabla técnica adicional. Los cambios a `tenant_branding` en el tercer bloque forman parte de esta misma instalación nueva.

En la ronda de remediación se añadió una quinta migración SaaS. Modifica `users` con la columna opcional `verified_email` y una restricción de igualdad con el correo actual. Su valor inicial es ausente; no se crea otro modelo ni se modifica ninguna tabla legacy. Los cambios a las funciones de autenticación se aplican incrementalmente.

La [secuencia SQL](../../../backend/prisma/saas/migrations) preserva UUID y timestamps con defaults de base. Los índices parciales de invitaciones pendientes y suscripciones vigentes, los `CHECK`, los triggers y RLS se mantienen en SQL, no en el [modelo Prisma](../../../backend/prisma/saas/schema.prisma). Las FK del CRM y las asignaciones RBAC incluyen el tenant. Las 48 diferencias de defaults **legacy** no se aplicaron; pertenecen a la [línea base anterior](MIGRATION_VALIDATION.md).
