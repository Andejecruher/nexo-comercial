# Nexo Comercial — Roadmap SaaS local (MVP)

**Fecha:** 2026-12-15 · **Rama:** `develop` (sin commits en este checkpoint)
**Autorizado por:** reorientación de prioridad del usuario (2026-12-15).

## Decisión

La prioridad deja de ser ampliar la infraestructura avanzada de IA y pasa a ser
completar una plataforma SaaS **funcional, desplegable y probabe localmente de
principio a fin**. No se elimina código ni se debilitan garantías existentes; el
trabajo de IA 2.8 queda **diferido** con sus condiciones intactas
(ver `AI_PHASE_2.8_DEFERRED_WORK.md`).

## Baseline verificado (2026-12-15)

| Ítem               | Reportado                   | Verificado                                                                                                                                                                |
| ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migraciones Prisma | última 107, 108 directorios | ✅ 108 directorios (`000…00`–`000…107`)                                                                                                                                   |
| Backend unit       | 2638 passed                 | no re-ejecutado en 2.9 (sin cambios de backend)                                                                                                                           |
| Backend PostgreSQL | 1169 passed                 | no re-ejecutado en 2.9 (sin cambios de backend)                                                                                                                           |
| Frontend           | 674 passed                  | ✅ **693 passed** (674 base + 19 nuevos de 2.9)                                                                                                                           |
| Node               | 24.24.0 aprobado (`.nvmrc`) | ⚠️ runtime local `v24.22.3` (cumple `engines >=24.24.0`? **no**: es menor; las pruebas corrieron igual). Alinear el runtime local a 24.24.0 antes del despliegue Phase 7. |

## Fases

### Phase 2.9 — Frontend SaaS (ESTE CHECKPOINT: 2.9A + 2.9B)

- [x] Inventario real del frontend (`SAAS_FRONTEND_INVENTORY.md`).
- [x] Arquitectura de rutas/layouts (`SAAS_FRONTEND_ARCHITECTURE.md`).
- [x] Layout de administración central `/platform/*` con guard SUPER_ADMIN.
- [x] Empresas en plataforma: dashboard, lista, detalle, branding, estado y capacidades (API real `GET/PUT/PATCH /tenants…`).
- [x] Workspace: branding dinámico en sidebar, selector de empresa en header desktop/móvil, breadcrumbs.
- [x] Entradas futuras visibles pero deshabilitadas (Inventario, Catálogo, Documentos, Cotizaciones, Mi suscripción) y placeholders honestos de plataforma (planes, suscripciones, consumo, proveedores, auditoría, configuración, usuarios).
- [ ] Integración pantalla por pantalla de los módulos tenant-aware existentes (siguiente paso después de 2.9B; ver inventario §4).

### Phase 3 — Platform Administration

Usuarios globales, auditoría consultable, configuración de plataforma.
Bloqueo actual: no existen contratos de consulta de usuarios/auditoría/configuración editable.

### Phase 4 — Plans, Subscriptions & Billing

Modelo Plan/Suscripción/Factura, medición de consumo comercial, cobro (proveedor por definir; **sin pagos reales en local**), relación con `Tenant.status` y capacidades. Hoy no hay ningún modelo de plan/suscripción en Prisma.

### Phase 5 — Inventory

Modelo de inventario tenant-owned (productos, stock, movimientos), permisos y pantallas. Hoy no existe.

### Phase 6 — Commercial Catalog

Catálogo (productos/servicios, precios, publicación). Depende funcionalmente de Phase 5 para stock; el catálogo comercial puede adelantarse sin stock si se define así.

### Phase 7 — Local Deployment & Functional Acceptance

Dockerfile/Compose local integral (backend + PostgreSQL + frontend + Caddy si aplica), seeders sintéticos de demostración, checklist ejecutado de punta a punta (`SAAS_LOCAL_ACCEPTANCE_CHECKLIST.md`), runtime Node 24.24.0 alineado.

## Trabajo diferido (no abandonado)

Phase 2.8F.5.4.3+, evaluación de modelos reales, IA conversacional real,
multicotizador real, browser automation, RAG e integraciones externas avanzadas.
Registro completo: `AI_PHASE_2.8_DEFERRED_WORK.md`. Sus gates y bloqueos comerciales
(`docs/saas/multi-tenancy/COMMERCIAL_ROLLOUT_BLOCKERS.md`) **no se cierran** con esta
reorientación.

## Restricciones vigentes

Sin commit/push/reset/rebase/merge ni despliegue productivo en este checkpoint.
Sin proveedores reales, sin pagos, sin mensajes reales, sin secretos reales.
`docker_nuke.sh` no se modificó. No se modificaron migraciones anteriores.
