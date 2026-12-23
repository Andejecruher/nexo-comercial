# W5.1-A2/A3 — Validación de suspensión y revocación

**Estado:** W5.1-A (auditoría + documentación; sin cambios de código).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Suspensión del tenant

Comportamiento actual:
- `TenantStatus` incluye `pending/active/inactive/suspended`.
- La resolución de tenant por membresía activa no verifica `tenant.status` (solo el fallback default exige `active`).
- No se encontró bloqueo explícito de efectos por estado `suspended` en workers.
- Bulk revalida permisos por item, pero no verifica estado del tenant.

Decisión pendiente: definir si `suspended` debe bloquear nuevos efectos comerciales, procesamiento inbound, mantenimiento y reconciliación. No se inventó política.

## 2. Revocación de permisos

- HTTP: `permission.middleware` consulta PostgreSQL en cada request ⇒ revocación efectiva inmediata.
- Access token conserva roles hasta expiración (~15 min), pero permisos se leen de DB en middleware.
- Bulk: revalida `BULK_PERMISSIONS` por item.
- Campañas y exportaciones: no revalidan permisos del actor original durante ejecución.
- IA: herramientas se ejecutan bajo contexto de conversación; no hay revalidación de permisos del actor por tool.

Riesgo residual: trabajo durable creado antes de revocación puede ejecutarse (campañas/export). Clasificado como decisión pendiente, no corregido por falta de política inequívoca.
