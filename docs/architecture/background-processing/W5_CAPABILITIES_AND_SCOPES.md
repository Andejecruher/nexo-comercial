# W5.0-B — Capabilities y scopes efectivos

**Estado:** W5.0 (solo lectura/auditoría).
**Rama:** `develop` · **HEAD:** `4997a89`.
**Migraciones:** 68 (sin cambios).

## 1. Modelo de persistencia

| Entidad | Tabla | Campos relevantes | Observación |
| --- | --- | --- | --- |
| Tenant | `tenants` | `status`, `ownerId`, `slug` | Sin tier/plan/capability |
| TenantMembership | `tenant_memberships` | `userId`, `roleId`, `isOwner`, `status` | Roles globales asociados por tenant |
| TenantBranding | `tenant_branding` | colores/logo/onboarding | Sin feature flags |
| Role | `roles` | `name`, `slug` | 5 roles panel |
| Permission | `permissions` | `slug`, `module`, `isActive`, `isSystem` | 70 slugs, 18 módulos |
| RolePermission | `role_permissions` | pivot | Matriz por rol |
| UserRole | `user_roles` | `tenantId`, `userId`, `roleId` | Aislado por tenant |

**No existe** tabla/modelo de capability, plan, tier, feature flag comercial ni entitlement. Las "capabilities" del encargo se mapean hoy a: estado del tenant + RBAC de permisos + env flags de plataforma.

## 2. Flags de plataforma (env)

| Flag | Default | Efecto |
| --- | --- | --- |
| `PUBLIC_TENANT_REGISTRATION_ENABLED` | `false` | Habilita registro público de tenants |
| `ALLOW_DEFAULT_TENANT_FALLBACK` | `false` | Fallback transicional a tenant por slug |
| `DEFAULT_TENANT_SLUG` | `default` | Slug usado solo si fallback activo |

No se habilitaron ni modificaron.

## 3. Estado del tenant (capability efectiva más cercana)

| Estado | Significado | Efecto observado |
| --- | --- | --- |
| `pending` | Tenant recién creado | No validado en todos los flujos |
| `active` | Operativo | Requerido para fallback y resolución |
| `inactive` | Deshabilitado | No se verificó bloqueo total de workers |
| `suspended` | Suspendido | Semántica definida, enforcement por flujo pendiente de auditoría |

## 4. Permisos y roles (RBAC)

Roles panel (seed): `SUPER_ADMIN`, `COORDINADOR`, `CAPTURISTA`, `OPERADOR_CHAT`, `LIDER`.

Matriz (seed `role-permissions.seed.ts`):
- `super-admin`: todos los permisos (70).
- `coordinador`: WhatsApp completo + eventos (view) + departamentos/barrios/etiquetas/analytics.
- `capturista`: eventos completo.
- `operador-chat`: WhatsApp completo.
- `lider`: eventos (view).

Módulos de permisos (18): indicadores_atencion, conversaciones, tickets, ciudadanos, campanas_whatsapp, mensajes_masivos, plantillas, eventos, configuracion, users, departamentos, barrios, etiquetas, ai, analytics, roles, permissions, email-diagnostics.

## 5. Owners

- `Tenant.ownerId` apunta a `User` (nullable por histórico).
- `TenantMembership.isOwner=true` marca membresía de owner.
- Owners se crean con `roles: []` e `isSuperuser=false`.
- Owner no satisface guards de panel (`requirePanelRole`, `requireRole`), por lo tanto no accede a módulos operativos.
- `GET /owner/tenant` resuelve tenant por `owner_id`, sin tenant id del cliente.
- **No se concedieron permisos adicionales a owners** (restricción W5.0 cumplida).

## 6. Scopes de lectura/escritura

| Scope | Implementación | Estado |
| --- | --- | --- |
| Tenant (ALS + Prisma) | Todos los modelos scoped | Implementado |
| Global (sin tenant) | User, Role, Permission, Neighborhood, etc. | Por diseño |
| Híbrido (tenant + global) | `AiTool`, `AuditLog` | Implementado |
| Departamento | No implementado como boundary | Limitación |
| Owner/recurso | No implementado | Limitación |
| Histórico | No implementado | Limitación |

## 7. Gating de funcionalidades

No hay gating por capability comercial. El gating efectivo es:
1. Autenticación JWT.
2. RBAC por rol/permiso (backend).
3. Tenant context + membresía.
4. Estado del tenant (parcial).
5. Flags de entorno (registro público, fallback).

## 8. Acceso platform/system

- `runAsSystem` para tareas de plataforma (cron, webhooks, provisión, resolución de tenant).
- `allowPlatformAdminSystem` solo en rutas de administración de plataforma, deshabilitado por defecto.
- `SUPER_ADMIN` puede operar en modo sistema sin header/claim.
- No hay separación formal entre "operador técnico", "autoridad histórica de plataforma" e "identidad verificada de tenant" más allá de logs.

## 9. Acceso histórico

No existe concepto de acceso histórico ni capability de lectura histórica. Los datos se acceden por tenant actual. Cualquier necesidad de acceso histórico debe diseñarse en W5.2+.

## 10. Revocación de permisos

- Permisos se leen en login/refresh y se incluyen en access JWT.
- Access token vigente conserva permisos hasta expiración (default 15 min).
- Refresh reconstruye roles desde DB.
- No hay invalidación inmediata de access token por cambio de rol.

## 11. Inventario de funcionalidades presentes vs pendientes

### Presentes (efectivas en repo)

- Multi-tenant ALS + extensión Prisma (44 modelos scoped).
- Resolución de tenant por membresía (header/claim/única membresía/fallback).
- Tenant status (pending/active/inactive/suspended).
- Owner provisioning y branding.
- RBAC con 5 roles y 70 permisos.
- Tenant memberships (active/invited/suspended).
- Fencing de trabajos diferidos (W2).
- Cuota WhatsApp centralizada (migración 67, tablas buckets/reservas).
- Bulk actions con permisos revalidados.
- Exportaciones con scope persistido.
- IA con clasificación de efectos y guardia de reejecución.

### Parcialmente implementadas

- Owners sin permisos operativos (por diseño actual).
- Scope por departamento/owner (no implementado).
- Suspensión de tenant (estado existe, enforcement por flujo no auditado completamente).
- Revocación inmediata de permisos (no implementada).
- Acceso histórico (no implementado).

### Pendientes / no implementadas

- Capabilities comerciales (planes, tiers, entitlements).
- Feature flags por tenant.
- Permisos por tenant (hoy son globales por rol).
- Tenant member management completo.
- Tenant-scoped audit view.
- Multi-tenant ownership surfacing en frontend.

## 12. Conclusión W5.0-B

No hay capabilities comerciales implementadas. El control efectivo es RBAC global + estado de tenant + flags de plataforma. Cualquier habilitación de capabilities comerciales requiere diseño y autorización específica (W5.1+). No se habilitaron capabilities ni se concedieron permisos a owners.
