# SAAS Frontend Inventory — Phase 2.9A

Auditoría dirigida del frontend efectivo al 2026-12-15 (Next.js App Router, una sola app).
Clasificación: **R** reutilizable · **A** requiere adaptación · **N** no implementada · **B** bloqueada por backend/gate.

## 1. Rutas y pantallas

### Público (`app/page.tsx`, `(auth)/`, `(public)/`, `boletin/`, `onboarding/`, `registro/`)

| Ruta                                                                              | Pantalla                                                  | API                              | Clase                |
| --------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------- | -------------------- | --- |
| `/`                                                                               | Landing SaaS (`LandingPage`, JSON-LD SoftwareApplication) | —                                | R                    |
| `/login`, `/register`, `/activate-account`, `/forgot-password`, `/reset-password` | Auth reutilizando `AuthProvider`/refresh silencioso       | `/auth/*`                        | R                    |
| `/registro`                                                                       | Alta pública de empresa con branding (preview)            | `POST /public/tenants` (gateado) | R                    |
| `/onboarding/welcome`                                                             | Bienvenida Owner con `TenantBrandingProvider`             | `GET /owner/tenant`              | R                    |
| `/politica-y-privacidad`, `/terminos-y-condiciones`                               | Legales                                                   | —                                | R                    |
| `/boletin/baja                                                                    | confirmar`                                                | Newsletter                       | `/public/newsletter` | R   |

### Tenant Workspace (`app/(admin)/`, URL `/admin/*`, `ProtectedRoute` + panel roles)

| Ruta                                                                                                     | Pantalla                                         | API que consume hoy                   | API tenant-aware disponible                                                                 | Clase                   |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------- |
| `/admin/indicadores/atencion`                                                                            | Dashboard/métricas                               | analytics legacy                      | parcial                                                                                     | A                       |
| `/admin/conversaciones` (+`/list`)                                                                       | Bandeja WhatsApp                                 | conversations legacy + realtime       | `/tenant/messaging`                                                                         | A                       |
| `/admin/tickets` (+`/[id]`)                                                                              | Casos                                            | tickets legacy                        | `/tenant/tickets`                                                                           | A                       |
| `/admin/ciudadanos` (+`/[id]`)                                                                           | CRM contactos                                    | citizens legacy                       | `/tenant/crm` (contacts/tags/departments/neighborhoods)                                     | A                       |
| `/admin/campanas` (+`nueva`,`[id]`)                                                                      | Campañas WhatsApp                                | campaigns legacy                      | `/tenant/campaigns`                                                                         | A                       |
| `/admin/mensajes-masivos`                                                                                | Mensajes masivos                                 | campaigns/bulk legacy                 | `/tenant/bulk`, `/tenant/campaigns`                                                         | A                       |
| `/admin/plantillas`                                                                                      | Plantillas                                       | templates legacy                      | `/tenant/templates`                                                                         | A                       |
| `/admin/notificaciones`                                                                                  | Notificaciones                                   | notifications                         | `/tenant/notifications`                                                                     | A                       |
| `/admin/eventos` (+`/[id]`)                                                                              | Jornadas/eventos                                 | events legacy                         | **sin equivalente tenant**                                                                  | B (historical/platform) |
| `/admin/equipo`                                                                                          | Usuarios del panel                               | `/admin/users`                        | sin gestión de membresías tenant en UI                                                      | A                       |
| `/admin/departamentos`, `/admin/barrios`, `/admin/etiquetas`                                             | Catálogos                                        | departments/neighborhoods/tags legacy | `/tenant/crm` departments/neighborhoods/tags                                                | A                       |
| `/admin/configuracion`                                                                                   | Configuración                                    | system legacy                         | parcial                                                                                     | A                       |
| `/admin/accesos/roles`, `/admin/accesos/permissions`, `/admin/accesos/roles/[id]/permissions`            | RBAC plataforma                                  | roles-permissions legacy              | tenant roles existen en backend, sin UI tenant                                              | A                       |
| `/admin/ai/*` (agents, agents/[id], lines, phone-lines, prompts, relationships, tools, topics)           | Panel IA histórico                               | `/admin/ai`                           | `/tenant/ai` (diferido 2.8)                                                                 | B (gate 2.8)            |
| `/perfil`                                                                                                | Perfil propio                                    | `/users/profile`                      | —                                                                                           | R                       |
| `/admin/inventario`, `/admin/catalogo`, `/admin/documentos`, `/admin/cotizaciones`, `/admin/suscripcion` | **No existen** (2.9B las muestra deshabilitadas) | —                                     | documentos/cotizaciones: backend diferido; inventario/catálogo/suscripción: **sin backend** | N                       |

### Platform Administration (`app/(platform)/platform/*`, creado en 2.9B)

| Ruta                                                                                                          | Estado                                                            | API real                                                       |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------- |
| `/platform`                                                                                                   | Dashboard con conteos por estado                                  | `GET /tenants?limit=100`                                       |
| `/platform/tenants`                                                                                           | Lista buscable/filtrable por estado                               | `GET /tenants`                                                 |
| `/platform/tenants/[id]`                                                                                      | Detalle + branding + estado + capacidades auditadas               | `GET/PATCH /tenants/:id`, `GET/PUT /tenants/:id/capabilities…` |
| `/platform/usuarios`, `/planes`, `/suscripciones`, `/consumo`, `/proveedores`, `/auditoria`, `/configuracion` | Placeholder honesto `PlatformModulePending` (sin datos ficticios) | **sin contrato**                                               |

## 2. Layouts, componentes, stores, hooks, clientes API

- **Layouts:** root (`AppProviders`), `(auth)` sin chrome, `(public)` nav/footer, `(admin)` = `ProtectedRoute → TenantWorkspaceProvider → RealtimeProvider → AdminLayout`. Faltaba el de plataforma: creado en 2.9B.
- **Componentes reutilizables:** design system `components/ui/*` (incl. `breadcrumb`, `empty`, `skeleton`, `switch`, `confirm-dialog`), `AdminSidebar` (permiso-gated), `TenantWorkspaceSwitcher`, `TenantBrandingProvider`, `PermissionGate`, `AccessDeniedState`, `UserDropdown`, `NotificationsBell`.
- **Stores:** `useTenantWorkspaceStore` (generación anti cross-tenant, fases idle/loading/transitioning/ready/error/revoked), presencia, notificaciones, conversaciones, realtime. `use-subscription-store` es de rooms de socket, **no** de suscripciones comerciales.
- **Hooks:** `useAuth` (refresh proactivo + multi-pestaña), `usePermissions`/`createGuards`, `useTenantWorkspace` + controller, hooks de dominio (ciudadanos, conversaciones, tickets, plantillas, eventos, IA, equipo) y nuevos `usePlatformTenants`/`usePlatformTenant`.
- **Clientes API:** `apiClient` (Bearer + refresh-on-401 + device-id), `tenant-workspace-api`, `tenant-crm/tickets/campaigns/templates/notifications/bulk-api`, `ai-api`, `catalog-api`, `citizens-api`, `conversations-api`, `tickets-api`, `roles-permissions-api`, `onboarding/tenant-api`. Nuevo 2.9B: `lib/platform/tenant-management-api.ts` (validación Zod de respuestas).

## 3. Permisos, capabilities y contexto tenant

- **Panel (plataforma operativa legacy):** roles `SUPER_ADMIN|COORDINADOR|CAPTURISTA|OPERADOR_CHAT|LIDER` = `PANEL_ACCESS_ROLES`; `ProtectedRoute(requirePanelRole)` deriva Owners sin rol de panel a `/onboarding/welcome`.
- **Tenant:** membresía activa + rol de tenant + permisos (`tenant.workspace.read` mínimo) resueltos por `TenantContext`; el cliente pide (`X-Tenant-ID`) pero el servidor autoriza. Capabilities (`crm`, `tickets`, `campaigns`, `templates`, `messaging_*`, `ai_execution`, `workflows_execution`, `external_tools`, `provider_reconciliation`, `human_approval`) son filas `TenantCapability` con gate global; ausencia = deshabilitado.
- **Plataforma (nuevo):** `SUPER_ADMIN` únicamente (`lib/platform/platform-access.ts`), espejo del `requireRole(['SUPER_ADMIN'])` backend en `/tenants`.

## 4. Brechas concretas (orden sugerido de integración)

1. Workspace: migrar pantallas A a sus APIs `/tenant/*` cuando la capability esté efectiva (CRM → tickets → conversaciones → campañas/plantillas → notificaciones), mostrando denegación/vacío honesto si no.
2. Equipo tenant: UI de membresías/roles de tenant (backend tenant-roles existe; falta superficie).
3. Plataforma: consulta de auditoría y usuarios globales (Phase 3, requiere contrato nuevo).
4. Planes/suscripciones/consumo (Phase 4), inventario (5), catálogo (6): sin backend todavía.

## 5. Dependencias legacy a vigilar

`proxy.ts` solo normaliza `/admin → /admin/indicadores/atencion`. Las pantallas actuales consumen APIs legacy de plataforma con JWT de panel; no deben presentarse como datos de un tenant seleccionado hasta migrarlas a `/tenant/*`. El selector de empresa **no** convierte una API legacy en tenant-scoped.
