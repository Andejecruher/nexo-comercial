# Phase 2.9A/B Acceptance — Frontend SaaS structure

**Fecha:** 2026-12-15 · **Alcance:** estructura frontend (una app Next.js), sin backend nuevo, sin commit.

## Veredicto

**Aceptado para la estructura SaaS.** Las tres experiencias existen y están separadas: pública (existente), administración central `/platform/*` (nueva, SUPER_ADMIN) y tenant workspace `/admin/*` (existente, con branding/selector/breadcrumbs integrados). Los módulos sin contrato se muestran como pendientes honestos, nunca con datos ficticios.

## Entregado

- 2.9A: inventario efectivo (`SAAS_FRONTEND_INVENTORY.md`), arquitectura (`SAAS_FRONTEND_ARCHITECTURE.md`), roadmap (`SAAS_LOCAL_MVP_ROADMAP.md`), navegación/branding (`SAAS_NAVIGATION_AND_BRANDING.md`), registro de diferidos 2.8 (`AI_PHASE_2.8_DEFERRED_WORK.md`).
- 2.9B plataforma: guard, layout con sidebar/header/breadcrumbs/sheet móvil, dashboard, lista y detalle de empresas con branding persistido, cambio de estado confirmado y capacidades auditadas contra la API real `SUPER_ADMIN` (`GET /tenants`, `GET/PATCH /tenants/:id[/status]`, `GET/PUT /tenants/:id/capabilities/:capability`). Placeholders sin datos para usuarios/planes/suscripciones/consumo/proveedores/auditoría/configuración.
- 2.9B workspace: `TenantBrandMark` en sidebar cuando hay tenant listo, selector de empresa en el header (desktop + fila móvil), breadcrumbs, grupo Comercio/Suscripción deshabilitado con motivo, entrada a administración central solo SUPER_ADMIN, `AccessDeniedState` parametrizable, lib de branding seguro reutilizada por el provider existente.

## Evidencia

- Typecheck frontend: 0 errores.
- Frontend: **693/693 tests** (116 archivos; +19 nuevos: branding, navegación, acceso/guard de plataforma, breadcrumbs). Estructura 4/4.
- Build de producción OK con todas las rutas `/platform/*`.
- Smoke local del build: `/`, `/login`, `/platform`, `/platform/tenants`, `/platform/planes` → 200; `/admin` → 307 a `/admin/indicadores/atencion`.
- Backend sin cambios en este checkpoint: no se re-ejecutaron suites backend/PostgreSQL (baseline reportado: 2638 unit / 1169 PostgreSQL).

## Seguridad

- `/platform/*` exige `SUPER_ADMIN` en UI y el backend impone `requireRole(['SUPER_ADMIN'])`; un Owner ve denegación explícita.
- Branding: hex opaco, logo http(s)/ruta del sitio, nombre sin controles; sin CSS/HTML derivado del tenant.
- Cambio de tenant: flujo por generación existente (abort + revalidación), sin reutilizar datos del tenant anterior tras fallo.
- Sin proveedores reales, pagos, mensajes, secretos ni migraciones nuevas. `docker_nuke.sh` intacto.

## Bloqueos y siguiente paso

1. **Sin contrato** (Phase 3/4): usuarios globales, auditoría consultable, planes/suscripciones/consumo, inventario y catálogo.
2. **Integración pendiente** del workspace: migrar pantallas legacy a `/tenant/*` por módulo (ver inventario §4).
3. **Entorno local integral** (Phase 7): verificar con backend+PostgreSQL reales en local (login SUPER_ADMIN/Owner, persistencia de estado/capacidades, responsive) y alinear Node a 24.24.0. Checklist: `SAAS_LOCAL_ACCEPTANCE_CHECKLIST.md`.
4. Los bloqueos comerciales 2.8/2.7 siguen abiertos (`COMMERCIAL_ROLLOUT_BLOCKERS.md`); 2.9B no habilita IA, mensajería tenant por defecto ni proveedor alguno.

**No se declara** aprobación de pantallas solo documentadas, ni habilitación comercial de ningún módulo.
