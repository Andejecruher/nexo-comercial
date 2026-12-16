# SAAS Frontend Architecture — Phase 2.9B

Una sola aplicación Next.js App Router, tres experiencias separadas por route group (sin segmento extra en la URL salvo `/platform`, que es el segmento público deliberado de la administración central).

```mermaid
flowchart TD
  Root["app/layout.tsx · AppProviders (auth, tema, realtime base)"]
  Pub["Sitio público · /, /login, /register, /registro, legales, onboarding"]
  Plat["(platform)/platform/* · PlatformGuard (SUPER_ADMIN) + PlatformLayout"]
  Ws["(admin)/* · ProtectedRoute (panel) + TenantWorkspaceProvider + AdminLayout"]
  Root --> Pub
  Root --> Plat
  Root --> Ws
  Plat --> Tenants["GET/PUT/PATCH /api/v1/tenants (requireRole SUPER_ADMIN)"]
  Ws --> Ctx["TenantContext: /auth/tenants, /auth/tenant/select|context"]
  Ctx --> TApi["/tenant/crm · /tenant/messaging · /tenant/tickets …"]
```

## Experiencias

### A. Sitio público

Sin cambios estructurales en 2.9: landing, auth, registro de empresa, recuperación, activación e invitaciones, onboarding del Owner. El branding de un tenant **nunca** tiñe la landing global.

### B. Platform Administration (`/platform/*`)

- Guard: `components/platform/platform-guard.tsx`. Sin sesión → `/login?redirectTo=…`. Autenticado sin `SUPER_ADMIN` → denegación explícita (`AccessDeniedState`) con salida al workspace; **no** redirect silencioso. El backend sigue siendo la autoridad (`requireRole(['SUPER_ADMIN'])` en `/tenants`).
- Layout: `components/platform/platform-layout.tsx` — sidebar propia (General/Empresas/Comercial/Operación/Sistema), header con breadcrumbs + `UserDropdown`, sheet móvil. Enlace inverso «Ir al espacio de trabajo».
- Datos: `lib/platform/tenant-management-api.ts` con validación Zod; hooks `usePlatformTenants`/`usePlatformTenant` con `AbortController` (respuestas obsoletas descartadas).
- Módulos sin contrato (usuarios, planes, suscripciones, consumo, proveedores, auditoría, configuración): `PlatformModulePending`, honesto y sin fixtures.

### C. Tenant Workspace (`/admin/*`, sin cambios de URL)

- Se mantiene `ProtectedRoute → TenantWorkspaceProvider → RealtimeProvider → AdminLayout`.
- 2.9B mueve el selector de empresa desde una franja suelta al header (desktop y fila móvil, variante `compact`), agrega breadcrumbs en el header desktop y branding dinámico en la cabecera del sidebar.
- El acceso directo por URL a una ruta sin permiso lo siguen resolviendo backend + guards de pantalla; ocultar un ítem no es control de acceso (`lib/shared/workspace-navigation.ts` lo documenta en código).

## Reglas de capas (test de estructura vigente)

`components|hooks|lib|store|tests/<section>` debe tener sección literal en `app/`. La sección nueva es `platform`: todo componente/hook/lib/test propio de la administración central vive bajo `*/platform/`, y `shared/` no importa desde `platform/`.

## Branding (resumen; detalle en SAAS_NAVIGATION_AND_BRANDING.md)

`TenantBrandingProvider` expone variables CSS scoped validadas (hex opaco); `lib/shared/tenant-branding.ts` sanea nombre/logo; `TenantBrandMark` renderiza logo seguro o iniciales. Sin inyección de CSS/HTML.

## Estados

- Carga: `Skeleton`/spinner según superficie (`ProtectedRoute`/`PlatformGuard` esperan restauración/refresh antes de decidir).
- Vacío: `Empty` del design system (listas sin empresas, mensajes de mensajería no habilitada).
- Error: `Alert variant=destructive` con reintento donde aplica; cambio de tenant fallido limpia el contexto previo (store por generación).
- Denegado: `AccessDeniedState` (header de plataforma y pantallas con gate).
