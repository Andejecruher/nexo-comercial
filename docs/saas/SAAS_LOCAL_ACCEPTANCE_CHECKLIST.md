# SAAS Local Acceptance Checklist — Phase 2.9A/B

Evidencia fresca de este checkpoint (2026-12-15). Marcado «manual» = pendiente de ejecutar con backend+DB locales levantados; no se declara aprobado sin evidencia.

## Ejecutado en 2.9B

- [x] `pnpm --dir frontend run typecheck` → 0 errores.
- [x] `pnpm --dir frontend test` → **116 archivos, 693 tests passed** (estructura 4/4 incluida vía `test:structure`).
- [x] Tests nuevos (19): branding seguro (6), navegación por capability/permiso (4), acceso de plataforma (2), `PlatformGuard` (4), breadcrumbs (3).
- [x] ESLint sobre archivos nuevos/modificados → limpio tras `--fix` de formato.
- [x] `pnpm --dir frontend run build` → OK; rutas presentes: `/platform`, `/platform/tenants`, `/platform/tenants/[id]` (ƒ), `/platform/{usuarios,planes,suscripciones,consumo,proveedores,auditoria,configuracion}`.
- [x] Smoke local del build (`next start -p 3100`): `/` 200, `/login` 200, `/platform` 200, `/platform/tenants` 200, `/platform/planes` 200, `/admin` 307 → `/admin/indicadores/atencion`.

## Pendiente de verificación con entorno local completo (Phase 7)

- [ ] Backend + PostgreSQL locales: login SUPER_ADMIN → `/platform` muestra empresas reales; login de Owner → denegación explícita en `/platform` y acceso a `/admin`.
- [ ] Cambio de tenant con dos empresas: sin flash de datos del tenant anterior (store por generación ya testeado a nivel unidad/provider).
- [ ] Logout/expiración: `ProtectedRoute` y `PlatformGuard` preservan `redirectTo`.
- [ ] Detalle de empresa: cambio de estado y toggle de capacidad persisten y aparecen en auditoría backend.
- [ ] Branding: tenant con logo/colores válidos e inválidos (inyección rechazada) en sidebar workspace.
- [ ] Responsive: viewport móvil en `/platform/*` y workspace (sheet + selector en fila propia).

## No verificado / no declarado

- Backend unit/PostgreSQL: **sin cambios en 2.9B** (solo frontend); no se re-ejecutaron.
- Pantallas workspace A (CRM/mensajería/etc.): conservan su comportamiento; su migración a `/tenant/*` es trabajo siguiente, no parte de la aprobación 2.9B.
- Runtime: el entorno usó Node `v24.22.3`; el aprobado es `24.24.0` (`.nvmrc`). Alinear en Phase 7 y re-correr build.
