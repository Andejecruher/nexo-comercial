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
- [x] Integración pantalla por pantalla de los módulos tenant-aware existentes (2.9C–G, 2026-12-15): dashboard acotado, CRM completo, conversaciones/tickets/notificaciones, campañas/plantillas sobre `/tenant/*`; `useTenantFetch` + `TenantModuleGate` (abort/generación anti cross-tenant); seeder local idempotente con 2 tenants demo. Evidencia: `PHASE_2.9C_G_WORKSPACE_ACCEPTANCE.md`.

### Phase 3 — Platform Administration

- [x] Administración central completa (2026-12-16): dashboard con agregados reales, empresas (datos/branding/estado con motivo), propietarios/membresías (invitar, suspender/reactivar, reenviar invitación, roles tenant), roles y permisos tenant, capabilities, cuotas/presupuestos operativos, consumo por unidad, metadata de proveedores sin secretos y auditoría consultable — todo vía router nuevo `SUPER_ADMIN` `/platform/*` sobre los modelos existentes, sin migración nueva. Evidencia: `PHASE_3_PLATFORM_ADMINISTRATION_ACCEPTANCE.md` (PostgreSQL desechable 10/10; frontend vitest 709/709).
- [ ] Configuración de plataforma editable: sigue por entorno (sin panel de escritura hasta tener contrato versionado y auditado).

### Phase 4 — Plans, Subscriptions & Billing

- [x] Dominio comercial completo en local (2026-12-16): `Plan/PlanVersion/PlanPrice/PlanEntitlement`, `Subscription(+Event)`, `CheckoutSession`, `Payment(+Event)`, `BillingInvoice(+Item)` (migración aditiva 108); planes versionados e inmutables al publicar, precios enteros en unidades menores fijados por el servidor, entitlements cerrados (capabilities existentes + límites comerciales + módulos futuros no funcionales), checkout idempotente con `FakePaymentProvider` local guardado contra producción, aprovisionamiento exactamente-una-vez reutilizando el flujo de tenants, activación comercial integrada al gate de capabilities sin reemplazar RBAC, documentos internos de cobro (no fiscales) y operaciones simuladas de renovación/cancelación/cambio de plan. Tenants pre-Phase 4 quedan `legacyCommercialExempt` hasta su incorporación explícita. Evidencia: `PHASE_4_SUBSCRIPTIONS_AND_BILLING_ACCEPTANCE.md`.
- [ ] Proveedor real de pagos (frontera preparada: puerto `PaymentProvider` + eventos idempotentes validados contra la intención persistida; sin webhooks firmados inventados).

### Phase 5 — Inventory

- [x] Inventario multi-tenant completo en local (2026-12-16): categorías, productos con variantes unificadas (los simples tienen variante predeterminada), servicios sin existencias, almacenes con ubicación predeterminada, balances exactos (`DECIMAL(18,3)`, nunca flotante) y movimientos inmutables de entrada/salida/ajuste/transferencia/reverso con locks `FOR UPDATE`, idempotencia ligada al payload (SHA-256) y auditoría en la misma transacción (migración aditiva 109). Capability `inventory` integrada al catálogo cerrado y al gate comercial: el entitlement de módulo `inventory` de Phase 4 ahora habilita operativamente el módulo solo si además se cumplen suscripción usable, fila de capability y RBAC (`tenant.inventory.read|products.manage|warehouses.manage|movements.manage`). Frontend: `/admin/inventario` con dashboard, alertas, productos, categorías, almacenes/ubicaciones, existencias, historial y formularios de movimiento. Evidencia: `PHASE_5_INVENTORY_ACCEPTANCE.md`.
- [ ] Imágenes de producto: limitadas explícitamente (sin adapter local dedicado); no bloquean la gestión de productos y existencias. La publicación pública corresponde a Phase 6.

### Phase 6 — Commercial Catalog

- [x] Catálogo comercial multi-tenant completo en local (2026-12-16): `CommercialCatalog` (uno por tenant), publicaciones `CatalogItem` sobre productos/servicios existentes, variantes con precio exacto en unidades menores, imágenes locales validadas y escaparate público por slug con branding del tenant (migración aditiva 110). La disponibilidad se deriva de `InventoryBalance` en lectura (nunca se duplica stock); los DTO públicos se construyen por allowlist. Capability `catalog` integrada al catálogo cerrado y al gate comercial; permisos `tenant.catalog.read|manage|publish`. Frontend: `/admin/catalogo` y rutas públicas `/catalogo/[tenantSlug]` (+ detalle). Evidencia: `PHASE_6_COMMERCIAL_CATALOG_ACCEPTANCE.md`.
- [ ] Smoke visual en navegador y stack completo en Compose: Phase 7.

### Phase 7 — Local Deployment & Functional Acceptance

- [x] Stack local completo (2026-12-16): PostgreSQL dedicado `nexo_saas_local`, API :8000, frontend :3000 y build de producción :3100; perfil `docker-compose.saas-local.yml` validado; runtime Node 24.24.0.
- [x] 111 migraciones (última 110_commercial_catalog) aplicadas sobre base dedicada; `prisma validate/generate` OK; fresh verificado por la suite PostgreSQL.
- [x] Seeder demo idempotente (dos ejecuciones) con Alfa activo, Beta vencido, propietarios/lectores, planes, suscripciones, CRM, inventario, catálogo e imágenes sintéticas.
- [x] Captura de correo local (`MAIL_PROVIDER=fake` + buzón JSON privado) para recuperar invitaciones sin proveedor real.
- [x] Recorrido funcional HTTP: smoke 50/50 y onboarding 31/31 (contratación, pago simulado aprobado/rechazado, aprovisionamiento único, invitación, activación, login, workspace, suspensión/reactivación).
- [x] Validación visual real en navegador (Playwright aislado + Brave local, desktop y mobile): 101/101, sin overflow horizontal, errores de consola ni requests fallidos.
- [x] Persistencia tras reinicio de API y de PostgreSQL (tenants, publicaciones, imágenes, movimientos y buzón); poller de invalidación corregido para no tumbar la API ante una caída transitoria de la base.
- [x] Regresión: backend 2704 passed · PostgreSQL 1218 passed · frontend 723 passed; typechecks, lint (backend 0 errores) y builds OK.
- [x] Entregables: `LOCAL_QUICKSTART.md`, `PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md`, `SAAS_LOCAL_PRODUCT_BACKLOG.md`.
- [x] P1-01 corregido en Phase 7.1: los módulos contratados proyectan su fila de capability con reconciliación idempotente (ver abajo).

### Phase 7.1 — SaaS Subscription Entitlement Provisioning

- [x] Reconciliación idempotente entre los entitlements de la versión contratada y las capabilities operativas (incluye módulos `inventory`/`catalog`).
- [x] Migración aditiva 111: `tenant_capabilities.source` (`plan` | `administrative`); una renovación nunca sobrescribe una suspensión administrativa.
- [x] Activación atómica de tenant, invitación, suscripción, capabilities, auditoría y factura. El replay compatible completa una activación revertida sin repetir el pago.
- [x] Cambio de plan en el límite del periodo, al confirmar la renovación; la baja de un módulo retira su proyección comercial y conserva decisiones administrativas.
- [x] Navegador real sobre base desechable (13/13 y 4/4 tras reinicio) y regresión final: backend 2704 · PostgreSQL 1238 · frontend 723.
- [x] Decisión de política de roles iniciales resuelta en Phase 7.3: el `Owner` recibe la allowlist cerrada `tenant-owner-v1` (incluye `tenant.inventory.*` y `tenant.catalog.*`, sin envío saliente ni ejecución de campañas).
- La autorización comercial productiva permanece bloqueada. Evidencia y veredictos:
  [aceptación de Phase 7.1](PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md).

### Phase 7.2 — Database Seeding & Developer Experience

- [x] Un entrypoint con perfiles `core`, `demo`, `scenarios`, `test`, `all`, `verify` y `status`;
  aliases Prisma oficiales y sin fallback silencioso.
- [x] Política de destino: solo loopback, base dedicada marcada por su propietario, opt-in explícito
  y gates de proveedores cerrados. `production` se rechaza antes de conectar.
- [x] Dataset determinista e idempotente: 4 empresas, RBAC por tenant, planes y suscripciones,
  CRM, conversaciones, tickets, campañas, plantillas, inventario por movimientos y catálogo local.
- [x] Replay preserva identidades, contraseñas, ediciones manuales y saldos; las claves de
  idempotencia de inventario y el lock de base serializan ejecuciones concurrentes.
- [x] Verificador de solo lectura con exit code no cero ante inconsistencias, y pruebas
  PostgreSQL dedicadas para aislamiento, recuperación y repetición.
- [x] Se corrigió el bucle de selectores zustand en las vistas de conversaciones y notificaciones,
  detectado por el smoke de navegador.
- [ ] La consulta de plantillas contra Meta y la aceptación comercial productiva siguen fuera de
  este entorno local.
- Evidencia y veredictos: [aceptación de Phase 7.2](PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md).

### Phase 7.3 — Local MVP & Developer Setup Stabilization

- [x] Teardown de PostgreSQL corregido: dos suites dejaban pools de Prisma conectados; el cierre
  forzado de la base emitía diez logs después de Jest. La suite integral pasa de exit 1 a
  **exit 0** (106/106 suites, 1238 aprobadas, 1 omitida) sin `forceExit` ni timeouts ampliados.
- [x] Seeders verificados sobre una base nueva: 112 migraciones, primera ejecución completa,
  replay con 25 módulos `created=0`, verificador exit 0, identidades/contraseñas/ediciones
  manuales preservadas, saldos e imágenes consistentes y cero efectos externos.
- [x] Instalación real con Docker Compose en un proyecto aislado: build, PostgreSQL, migraciones,
  seeding, verificación, API/frontend, health, login, smoke 73/73, reinicio y persistencia.
- [x] Comando raíz no destructivo `pnpm saas:setup` (alias `dev:setup`), más `saas:doctor`,
  `saas:start`, `saas:status` y `saas:stop`.
- [x] Política inicial del rol `Owner` aprobada e implementada (`tenant-owner-v1`): allowlist
  cerrada de permisos tenant existentes, compartida por aprovisionamiento, creación de empresas,
  activación del propietario y seeders; excluye envío saliente, ejecución de campañas, IA,
  workflows, herramientas externas y administración global.
- [ ] Autorización comercial productiva: bloqueada.
- Evidencia: [aceptación de Phase 7.3](PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md).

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
