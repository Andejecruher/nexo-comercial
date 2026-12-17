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
| `/admin/indicadores/atencion`                                                                            | Dashboard/métricas                               | analytics legacy                      | agregados acotados por módulo                                                                 | ✅ integrada (2.9D)     |
| `/admin/conversaciones` (+`/list`)                                                                       | Bandeja WhatsApp                                 | conversations legacy + realtime       | `/tenant/messaging`                                                                         | ✅ integrada (2.9F)     |
| `/admin/tickets` (+`/[id]`)                                                                              | Casos                                            | tickets legacy                        | `/tenant/tickets`                                                                           | ✅ integrada (2.9F)     |
| `/admin/ciudadanos` (+`/[id]`)                                                                           | CRM contactos                                    | citizens legacy                       | `/tenant/crm` (contacts/tags/departments/neighborhoods)                                     | ✅ integrada (2.9E)     |
| `/admin/campanas` (+`nueva`,`[id]`)                                                                      | Campañas WhatsApp                                | campaigns legacy                      | `/tenant/campaigns`                                                                         | ✅ integrada (2.9G)     |
| `/admin/mensajes-masivos`                                                                                | Mensajes masivos                                 | campaigns/bulk legacy                 | `/tenant/bulk`, `/tenant/campaigns`                                                         | A (cliente listo; pantalla pendiente) |
| `/admin/plantillas`                                                                                      | Plantillas                                       | templates legacy                      | `/tenant/templates`                                                                         | ✅ integrada (2.9G)     |
| `/admin/notificaciones`                                                                                  | Notificaciones                                   | notifications                         | `/tenant/notifications`                                                                     | ✅ integrada (2.9F)     |
| `/admin/eventos` (+`/[id]`)                                                                              | Jornadas/eventos                                 | events legacy                         | **sin equivalente tenant**                                                                  | B (historical/platform) |
| `/admin/equipo`                                                                                          | Usuarios del panel                               | `/admin/users`                        | sin gestión de membresías tenant en UI                                                      | A                       |
| `/admin/departamentos`, `/admin/barrios`, `/admin/etiquetas`                                             | Catálogos                                        | departments/neighborhoods/tags legacy | `/tenant/crm` departments/neighborhoods/tags                                                | ✅ integrada (2.9E)     |
| `/admin/configuracion`                                                                                   | Configuración                                    | system legacy                         | parcial                                                                                     | A                       |
| `/admin/accesos/roles`, `/admin/accesos/permissions`, `/admin/accesos/roles/[id]/permissions`            | RBAC plataforma                                  | roles-permissions legacy              | tenant roles existen en backend, sin UI tenant                                              | A                       |
| `/admin/ai/*` (agents, agents/[id], lines, phone-lines, prompts, relationships, tools, topics)           | Panel IA histórico                               | `/admin/ai`                           | `/tenant/ai` (diferido 2.8)                                                                 | B (gate 2.8)            |
| `/perfil`                                                                                                | Perfil propio                                    | `/users/profile`                      | —                                                                                           | R                       |
| `/admin/inventario`                                                                                      | Inventario del workspace (Phase 5)               | `/tenant/inventory/*`                 | `/tenant/inventory`                                                                         | ✅ integrada (Phase 5)  |
| `/admin/catalogo`                                                                                        | Catálogo comercial del workspace (Phase 6)       | `/tenant/catalog/*`                   | `/tenant/catalog`                                                                           | ✅ integrada (Phase 6)  |
| `/catalogo/[tenantSlug]`, `/catalogo/[tenantSlug]/[productSlug]`                                           | Escaparate público por empresa (Phase 6)         | `/public/catalogs/*`                  | `/public/catalogs`, `/public/catalog-images`                                                  | ✅ integrada (Phase 6)  |
| `/admin/documentos`, `/admin/cotizaciones`                                                                | **No existen** (muestra deshabilitada)           | —                                     | documentos/cotizaciones: backend diferido                                                    | N                       |

### Platform Administration (`app/(platform)/platform/*`, creado en 2.9B)

| Ruta                                                                                                          | Estado                                                            | API real                                                       |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------- |
| `/platform`                                                                                                   | Dashboard con agregados reales (empresas, usuarios, membresías, capabilities, consumo por unidad, actividad) | `GET /platform/summary` (Phase 3) |
| `/platform/tenants`                                                                                           | Lista buscable/filtrable por estado con paginación por cursor     | `GET /tenants`                                                 |
| `/platform/tenants/[id]`                                                                                      | Detalle completo: datos/branding editables, estado con motivo, capacidades, membresías y roles, cuotas, consumo | `GET/PATCH /tenants/:id…`, `GET/PUT /tenants/:id/capabilities…`, `/platform/tenants/:id/memberships|roles|budget-policies|usage` |
| `/platform/usuarios`                                                                                          | Usuarios globales con membresías (Phase 3)                        | `GET /platform/users`                                          |
| `/platform/cuotas`                                                                                          | Políticas presupuestarias por empresa (Phase 3, nueva)            | `/platform/tenants/:id/budget-policies`                        |
| `/platform/consumo`                                                                                           | Consumo por empresa/operación/unidad (Phase 3)                    | `GET /platform/usage`                                          |
| `/platform/proveedores`                                                                                       | Metadata de credenciales sin secretos, solo lectura (Phase 3)     | `GET /platform/provider-credentials`                           |
| `/platform/auditoria`                                                                                       | Auditoría filtrable/paginada (Phase 3)                            | `GET /platform/audit-logs`                                     |
| `/platform/planes`                                                                                          | CRUD de planes, versiones borrador, precios (unidades menores), entitlements, publicación y archivo | Phase 4 `/platform/billing/plans*`                             |
| `/platform/suscripciones`                                                                                   | Lista/filtros, detalle con pagos/documentos/historial, asignación, renovación simulada, cancelación y mantenimiento | Phase 4 `/platform/billing/subscriptions*`                     |
| `/platform/configuracion`                                                                                   | Placeholder honesto `PlatformModulePending` (sin datos ficticios) | **sin contrato** (entorno)                                     |
| `/` (sección «Planes»)                                                                                      | Planes publicados del servidor con precio/moneda/periodicidad y módulos incluidos; CTA a `/registro?planPriceId=` | Phase 4 `/public/billing/plans`                                |
| `/registro?planPriceId=`                                                                                    | Checkout local: datos de empresa → pago **simulado** aprobado/rechazado/pendiente → invitación | Phase 4 `/public/billing/checkouts*`                           |
| `/admin/suscripcion`                                                                                        | Mi suscripción: plan, vigencia, entitlements, límites, pagos simulados, documentos internos; cambio/cancelación solo owner | Phase 4 `/tenant/billing/subscription*`                        |

## 2. Layouts, componentes, stores, hooks, clientes API

- **Layouts:** root (`AppProviders`), `(auth)` sin chrome, `(public)` nav/footer, `(admin)` = `ProtectedRoute → TenantWorkspaceProvider → RealtimeProvider → AdminLayout`. Faltaba el de plataforma: creado en 2.9B.
- **Componentes reutilizables:** design system `components/ui/*` (incl. `breadcrumb`, `empty`, `skeleton`, `switch`, `confirm-dialog`), `AdminSidebar` (permiso-gated), `TenantWorkspaceSwitcher`, `TenantBrandingProvider`, `PermissionGate`, `AccessDeniedState`, `UserDropdown`, `NotificationsBell`.
- **Stores:** `useTenantWorkspaceStore` (generación anti cross-tenant, fases idle/loading/transitioning/ready/error/revoked), presencia, notificaciones, conversaciones, realtime. `use-subscription-store` es de rooms de socket, **no** de suscripciones comerciales.
- **Hooks:** `useAuth` (refresh proactivo + multi-pestaña), `usePermissions`/`createGuards`, `useTenantWorkspace` + controller, hooks de dominio (ciudadanos, conversaciones, tickets, plantillas, eventos, IA, equipo) y nuevos `usePlatformTenants`/`usePlatformTenant`.
- **Clientes API:** `apiClient` (Bearer + refresh-on-401 + device-id), `tenant-workspace-api`, `tenant-crm/tickets/campaigns/templates/notifications/bulk-api`, `ai-api`, `catalog-api`, `citizens-api`, `conversations-api`, `tickets-api`, `roles-permissions-api`, `onboarding/tenant-api`. Nuevo 2.9B: `lib/platform/tenant-management-api.ts` (validación Zod de respuestas).

## 3. Permisos, capabilities y contexto tenant

- **Panel (plataforma operativa legacy):** roles `SUPER_ADMIN|COORDINADOR|CAPTURISTA|OPERADOR_CHAT|LIDER` = `PANEL_ACCESS_ROLES`; `ProtectedRoute(requirePanelRole)` deriva Owners sin rol de panel a `/onboarding/welcome`.
- **Tenant:** membresía activa + rol de tenant + permisos (`tenant.workspace.read` mínimo) resueltos por `TenantContext`; el cliente pide (`X-Tenant-ID`) pero el servidor autoriza. Capabilities (`crm`, `tickets`, `campaigns`, `templates`, `messaging_*`, `ai_execution`, `workflows_execution`, `external_tools`, `provider_reconciliation`, `human_approval`, `inventory`, `catalog`) son filas `TenantCapability` con gate global; ausencia = deshabilitado.
- **Plataforma (nuevo):** `SUPER_ADMIN` únicamente (`lib/platform/platform-access.ts`), espejo del `requireRole(['SUPER_ADMIN'])` backend en `/tenants`.

## 4. Brechas concretas (orden sugerido de integración)

> **Actualización 2.9C–G (2026-12-15):** el paso 1 está completado para indicadores, CRM, conversaciones, tickets, notificaciones, campañas, plantillas y catálogos CRM. Detalle y evidencia: `PHASE_2.9C_G_WORKSPACE_ACCEPTANCE.md`. Quedan legacy sin migrar: mensajes masivos, eventos, accesos, equipo, configuración e IA.

1. Workspace: migrar pantallas A a sus APIs `/tenant/*` cuando la capability esté efectiva (CRM → tickets → conversaciones → campañas/plantillas → notificaciones), mostrando denegación/vacío honesto si no.
2. Equipo tenant: UI de membresías/roles de tenant (backend tenant-roles existe; falta superficie).
3. Plataforma: consulta de auditoría y usuarios globales (Phase 3, requiere contrato nuevo).
4. Inventario (Phase 5): implementado sobre `/tenant/inventory/*` (ver `PHASE_5_INVENTORY_ACCEPTANCE.md`). Catálogo comercial (Phase 6): implementado sobre `/tenant/catalog/*` con escaparate público `/catalogo/[tenantSlug]` (ver `PHASE_6_COMMERCIAL_CATALOG_ACCEPTANCE.md`).

## 5. Dependencias legacy a vigilar

`proxy.ts` solo normaliza `/admin → /admin/indicadores/atencion`. Desde 2.9C–G las pantallas integradas consumen solo `/tenant/*` con `X-Tenant-ID` del contexto autorizado (sin fallback global); las no migradas (mensajes masivos, eventos, accesos, equipo, configuración, IA) conservan APIs legacy de plataforma y **no** deben presentarse como datos de un tenant seleccionado. El selector de empresa **no** convierte una API legacy en tenant-scoped.

## 6. Actualización Phase 7 (2026-12-16) — aceptación local en navegador

- **Desenvoltura de respuestas:** `lib/shared/api-envelope.ts` normaliza el sobre backend
  `{ success: true, data, meta? }` en los clientes tenant/plataforma. Antes, varias vistas
  recibían el sobre completo y fallaban al leer `products`, `counts`, `items`, etc.
- **Acceso del propietario:** `ProtectedRoute` ya no exige un rol global de panel cuando la
  identidad tiene membresía de empresa; sin workspace mantiene el redirect a
  `/onboarding/welcome`. El propietario entra a `/admin` y `TenantWorkspaceProvider`
  autoselecciona la empresa cuando hay exactamente una.
- **Bienvenida:** `/onboarding/welcome` ofrece “Ir a mi espacio de trabajo” cuando el tenant está
  activo.
- **Sin rutas legacy desde el workspace:** los hooks compartidos (`useAiAgents`,
  `useDepartments`, `useDepartmentCatalog`) y el catch-up de notificaciones usan la API
  tenant-aware o se omiten cuando la identidad no tiene rol de panel.
- **Preferencias de notificación:** `/admin/me/notification-preferences` es de la cuenta propia y
  ya no exige rol de panel.
- **Títulos:** inventario, catálogo y suscripción tienen título propio; `/admin/indicadores`
  redirige a `/admin/indicadores/atencion`.
- **Nueva evidencia:** validación visual real (Brave headless + Playwright aislado) 101/101 en
  desktop y mobile, sin overflow horizontal, errores de consola ni requests fallidos.
  Detalle: `PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md`.
