# SAAS Navigation & Branding — Phase 2.9B

## Navegación

### Platform (`/platform/*`)

Sidebar con grupos fijos y badge `Pronto` en módulos diferidos: General (Dashboard), Empresas (Empresas, Usuarios*), Comercial (Planes*, Suscripciones*, Consumo*), Operación (Proveedores*, Auditoría*), Sistema (Configuración*) — `*`= sin pantalla funcional, placeholder honesto. Header con breadcrumbs derivados de la ruta y menú de usuario. La ruta raíz`/platform` no redirige: es el dashboard.

### Tenant Workspace (`/admin/*`)

Se conserva el árbol actual del sidebar (permiso-gated vía `usePermissions`), con agregados 2.9B:

- Grupo **COMERCIO**: Inventario, Catálogo comercial, Documentos, Cotizaciones — deshabilitados (`aria-disabled`, badge `Pronto`, tooltip con el motivo), sin enlace navegable hasta que exista pantalla+contrato.
- Grupo **SUSCRIPCIÓN**: Mi suscripción — idem (Phase 4).
- Entrada «Administración central» visible solo con rol `SUPER_ADMIN` (operadores de plataforma): lleva a `/platform`. Un usuario de tenant nunca la ve, y el guard de plataforma lo deniega igual si tipea la URL.
- Disponibilidad por capability: `resolveNavAvailability`/`navDisabledReason` (`lib/shared/workspace-navigation.ts`). Sin tenant seleccionado no se penaliza por capability (no hay snapshot que evaluar); con tenant, capability no efectiva ⇒ ítem deshabilitado con motivo «Módulo no habilitado para esta empresa». Esto es affordance de UI: la autorización real es backend (`TenantContext` + permiso + capability en cada request).

### Breadcrumbs

`components/shared/workspace-breadcrumbs.tsx`: deriva la ruta desde el pathname con etiquetas humanas (`admin→Panel`, `platform→Administración`, `tenants→Empresas`…), segmentos dinámicos (UUID/números) como «Detalle» — nunca el id crudo. La última etiqueta es `aria-current="page"` sin enlace. Se usa en el header desktop del workspace y en el header de plataforma.

## Selector de tenant

`TenantWorkspaceSwitcher` (variante `compact` en headers): lista solo tenants `selectable` devueltos por `GET /auth/tenants`; al seleccionar delega en `TenantWorkspaceProvider.selectTenant` (generación + abort + revalidación por middleware tenant). Fase `revoked` muestra alerta de sesión revocada. Sin empresas autorizadas ofrece «Actualizar» (`refreshTenants`). Nombre accesible: `Empresa` en ambas variantes (test de compatibilidad vigente).

## Branding dinámico y seguro

Datos: `TenantBranding { primaryColor, secondaryColor, logoUrl? }` persistido, servido por `TenantContext` y por el DTO de plataforma.

- `lib/shared/tenant-branding.ts`: `safeColor` (solo `#rrggbb` opaco), `safeLogoSrc` (solo `http(s)://` o ruta del sitio; rechaza `javascript:`, `data:`, `//host`, espacios/controles), `safeTenantName` (sin controles, ≤120), `normalizeTenantBranding`, `tenantInitials`.
- `TenantBrandingProvider`: variables CSS `--tenant-primary/-secondary` y foreground por luminancia WCAG (contraste). Refactorizado para reutilizar `safeColor` de la lib (misma semántica que antes).
- `TenantBrandMark`: logo saneado con `next/image unoptimized` o iniciales deterministas; nunca HTML crudo del nombre.
- Fallbacks: sin tenant/contexto ⇒ marca Nexo Comercial y colores por defecto (`#2563EB`/`#0F172A`). El sitio público no consume branding de tenant.

## Responsive

Platform: sidebar oculta en móvil con `Sheet` lateral. Workspace: el `AdminLayout` existente ya alterna layout móvil/desktop; 2.9B suma la fila del selector bajo el top bar móvil y mantiene el header desktop con breadcrumbs+selector sin romper el alto (`min-h-20`).
