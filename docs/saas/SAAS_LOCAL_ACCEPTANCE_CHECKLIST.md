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

## Phase 2.9C–G (2026-12-15) — Workspace funcional

- [x] Frontend: typecheck 0 errores; **706/706 tests** (120 archivos; +13 de `tests/workspace/`); ESLint de archivos tocados limpio; build OK.
- [x] Entorno aislado `nexo_saas_local`: 108 migraciones, seed core + superadmin + demo idempotente (2 tenants, owner/lector, datos mínimos).
- [x] API real: login SUPER_ADMIN/Owner 200; Owner en `/tenants` → 403; CRM/tickets/conversaciones/campañas/líneas 200; unread-count 1.
- [x] Seguridad: cross-tenant 403 · lector escribe 403 · lector lee 200 · DELETE contacto 409 · envío WhatsApp 403 (gate) · respuesta tardía tras cambio de tenant descartada (test).
- [x] Smoke HTTP del build: rutas públicas, `/platform/*` y `/admin/*` integradas en 200; `/admin` 307.
- [ ] Smoke visual en navegador (login, selector de tenant, responsive, persistencia tras recargar): pendiente manual — sin herramienta de navegador en este entorno.
- [ ] Runtime Node 24.24.0: el entorno local usó v24.22.3; alinear en Phase 7.

## Phase 3 (2026-12-16) — Platform Administration

- [x] Backend: router nuevo `SUPER_ADMIN` `/platform/*` (summary, users, memberships, roles, budget-policies, usage, provider-credentials metadata, audit-logs) sobre modelos existentes; sin migración nueva (107 sigue siendo la última).
- [x] PostgreSQL desechable `platform-admin.postgres.test.ts` 10/10: denegación Owner 403 / sin token 401 / UUID inválido 400; membresías e invitaciones sin hashes; propietario y rol Owner protegidos; presupuestos versionados validados; proveedores sin referencias secretas; auditoría saneada; ciclo de vida con motivo. Regresión: tenant-management + tenant-capabilities 15/15; unit/integración tenants 40/40.
- [x] Frontend: dashboard por agregados reales, lista con cursor, detalle editable (datos/branding/estado/membresías/roles/cuotas/consumo), `/platform/{usuarios,cuotas,consumo,proveedores,auditoria}` funcionales; planes/suscripciones/configuración siguen pendientes honestos. Vitest **709/709**, typecheck y build OK.
- [x] Smoke HTTP solo lectura sobre `nexo_saas_local`: summary y endpoints `/platform/*` 200 con datos demo reales; build en :3100 sirve todas las rutas `/platform/*` en 200.
- [ ] Smoke visual en navegador de `/platform/*`: pendiente manual — sin herramienta de navegador en este entorno. Nota: el `next start` de :3000 sirve el build anterior hasta reiniciarlo.
- [ ] `test:structure` 3/4: falla preexistente de Phase 2.9C–G (`components/workspace` sin sección de ruta), ajena a Phase 3.
- [ ] Runtime Node 24.24.0: el entorno local usó v24.22.3; alinear en Phase 7.
- Detalle completo: `PHASE_3_PLATFORM_ADMINISTRATION_ACCEPTANCE.md`.

## Phase 4 (2026-12-16) — Plans, Subscriptions & Billing

- [x] Migración aditiva `00000000000108_commercial_billing` (109 migraciones, 0–108): planes versionados, precios enteros, entitlements cerrados, suscripción única por tenant, checkout/pagos/eventos idempotentes y documentos internos de cobro; verificado fresh vía suite PostgreSQL desechable y upgrade sobre `nexo_saas_local`.
- [x] Backend: `/public/billing/{plans,checkouts}`, `/platform/billing/{plans,subscriptions}` (SUPER_ADMIN) y `/tenant/billing/subscription*` (contexto workspace; mutaciones solo owner). `FakePaymentProvider` solo con `BILLING_FAKE_PAYMENTS_ENABLED=true` fuera de producción; el resto devuelve `PAYMENT_PROVIDER_UNAVAILABLE` (503).
- [x] PostgreSQL desechable `billing.postgres.test.ts` 7/7: publicación/immutabilidad de versión, precio servidor e idempotencia de checkout (incl. payload manipulado 400), rechazo sin aprovisionamiento, mismatch/duplicado sin activación, aprobación exactamente-una-vez con factura, gate comercial por capability (entitled vs no), legacy exento intacto, cross-tenant 403, renovación simulada, cancelación al final del periodo y mantenimiento.
- [x] Frontend: `/platform/{planes,suscripciones}` funcionales, sección de planes en landing desde el catálogo publicado, `/registro?planPriceId=` con checkout simulado, `/admin/suscripcion` en el workspace. Vitest **712/712**, `test:structure` 4/4 (alias `workspace` de la organización SaaS), typechecks y builds OK.
- [x] Smoke HTTP E2E local contra `nexo_saas_local` (backend :8000 + frontend :3000 reiniciados): SUPER_ADMIN crea/publica plan → landing/cátalogo público → checkout (manipulado 400) → pago simulado aprobado → tenant/suscripción/factura → renovación simulada → cancelación al final del periodo; Alfa activa permitida, Beta vencida denegada (`subscription_inactive`); persistencia verificada tras reinicio del backend.
- [ ] Smoke visual en navegador: pendiente manual — sin herramienta de navegador en este entorno; contratos HTTP y rutas 200 verificados.
- [ ] Runtime Node 24.24.0: el entorno local usó v24.22.3; alinear en Phase 7.
- Detalle completo: `PHASE_4_SUBSCRIPTIONS_AND_BILLING_ACCEPTANCE.md`.

## Phase 5 (2026-12-16) — Inventory Management

- [x] Migración aditiva `00000000000109_inventory_management` (110 migraciones, 0–109): 8 tablas de inventario con ownership `tenant_id`, FKs compuestas `(tenant_id, id)`, unicidad por tenant (slug de categoría, SKU, código de almacén/ubicación, combinación de balance), CHECKs de cantidades ≥ 0 y forma de movimientos, índice parcial único de código de barras, capability `inventory` y 4 permisos de catálogo (sin grants). Fresh verificado por la suite PostgreSQL desechable; upgrade 108→109 verificado sobre base aislada.
- [x] Backend `/api/v1/tenant/inventory/*` (JWT → TenantContext → capability `inventory`+gate comercial → permiso RBAC): dashboard/alertas, categorías, productos/variantes, almacenes/ubicaciones, balances, movimientos (entrada/salida/ajuste/transferencia/reverso). Contratos OpenAPI documentados.
- [x] Integridad: movimientos en una transacción con balances bloqueados `FOR UPDATE` (orden determinista), saldo previo autoritativo para ajustes, idempotencia ligada a hash del payload (replay compatible devuelve el original; payload distinto 409), movimientos inmutables y reverso compensatorio único, servicios sin existencias, sin stock negativo.
- [x] PostgreSQL desechable `inventory.postgres.test.ts` 9/9: flujo completo, transferencia atómica, ajuste con saldo previo, reverso único, servicio 409, cross-tenant 404, concurrencia (2 salidas simultáneas → exactamente una 201, la otra 409, sin negativo), alertas de agotado/bajo mínimo, lector sin escritura (403), Beta vencida bloqueada por el gate comercial, plan sin módulo inventory bloqueado, `tenantId` en payload rechazado (400).
- [x] Regresión focalizada PostgreSQL: billing + tenant-capabilities + inventory → 28/28.
- [x] Regresión integral PostgreSQL (`--runInBand`): **103/103 suites; 1207 passed, 1 skipped, 0 fallidos**.
- [x] Backend: typecheck, typecheck:test, ESLint (0 errores) y build OK; suite completa **2694 passed, 3 skipped, 0 fallidos** (251 suites).
- [x] Frontend: `/admin/inventario` habilitado en el sidebar (permiso + capability) con dashboard, alertas, productos, categorías, almacenes/ubicaciones, existencias, historial y formularios de movimiento/reverso. Typecheck, ESLint, `test:structure` 4/4, Vitest **712/712** y build OK.
- [x] Entorno local aislado `nexo_saas_local`: backend reiniciado sin ADC (PubSub no inicializado cuando el gate durable está apagado) y smoke HTTP E2E 27/27 (login owner/lector, CRUD, entrada idempotente, conflicto de clave, salida sin stock rechazada, transferencia, ajuste con saldo previo, balances, historial, almacén ajeno 404, lector escribe 403, Beta vencida 403).
- [x] Seeder local idempotente: categorías, productos simples/con variantes, servicio, 2 almacenes con ubicaciones, stock inicial por movimientos, producto agotado y bajo mínimo; doble ejecución sin duplicar movimientos. Beta queda intacta.
- [ ] Smoke visual en navegador de `/admin/inventario`: pendiente manual — sin herramienta de navegador en este entorno; contratos HTTP y rutas verificados.
- [x] Runtime: `node v24.24.0` en el entorno local (coincide con el objetivo).
- Detalle completo: `PHASE_5_INVENTORY_ACCEPTANCE.md`.

## Phase 6 (2026-12-16) — Commercial Catalog

- [x] Migración aditiva `00000000000110_commercial_catalog` (111 migraciones, 0–110): `catalog` en el enum de capabilities, 4 tablas (`commercial_catalogs`, `catalog_items`, `catalog_item_variants`, `catalog_images`), FKs compuestas `(tenant_id, id)`, unicidades, CHECKs y 3 permisos de catálogo sin grants. Fresh verificado por la suite PostgreSQL desechable; upgrade 109→110 verificado en base aislada.
- [x] Backend `/api/v1/tenant/catalog/*` (JWT → TenantContext → capability `catalog` + gate comercial → permiso RBAC): configuración, resumen, publicaciones, variantes/precios, imágenes multipart, publicación/despublicación/archivo, selección de productos de inventario y vista previa. Contratos OpenAPI documentados.
- [x] API pública `/api/v1/public/catalogs/:slug` (+ listado, búsqueda, categoría, detalle) y `/api/v1/public/catalog-images/:imageId.webp`: sin autenticación, DTO por allowlist, paginación/límites y rate limiting PostgreSQL existente.
- [x] Visibilidad efectiva: tenant activo + catálogo activo + capability `catalog` efectiva (gate global, fila y entitlement/suscripción usable) + publicación `published` + variante publicada + producto activo. La suspensión o el vencimiento revocan el acceso público; despublicar revoca también la imagen previamente enlazada.
- [x] Disponibilidad derivada de `InventoryBalance` (sin segunda cantidad en el catálogo): disponible/agotado/bajo consulta/no disponible por variante, servicios sin stock, sin exponer cantidades ni almacenes.
- [x] Imágenes: almacenamiento local seguro por puerto, claves generadas por servidor, validación MIME + magic bytes, límites de tamaño/dimensiones, O_NOFOLLOW/realpath contra traversal y symlinks, ownership tenant, separación privada/publicada y borrado autorizado.
- [x] Frontend administrativo `/admin/catalogo` (sidebar permiso + capability): resumen, listado/filtros, creación desde inventario, editor comercial, variantes/precios, imágenes, configuración del escaparate, vista previa, copiar enlace y transiciones de publicación.
- [x] Frontend público `/catalogo/[tenantSlug]` y detalle: branding del tenant, buscador, categorías, destacados, cuadrícula responsive, precios, disponibilidad, variantes, contacto, compartir y WhatsApp voluntario. Metadata/OG, `no-store` y respuesta genérica cuando no está disponible.
- [x] PostgreSQL desechable `catalog.postgres.test.ts` 11/11: aislamiento cross-tenant, borrador no público, despublicación y revocación de imagen, tenant suspendido/suscripción vencida/plan sin catalog, lector sin escritura, path traversal, SVG rechazado, precio inválido, descripción hostil como texto, DTO público sin datos internos y disponibilidad desde inventario.
- [x] Backend suite completa **2699 passed, 3 skipped, 0 failed**; frontend **720/720** y `test:structure` 4/4; typechecks, ESLint y builds OK; PostgreSQL completo: 104/104 suites; 1218 passed, 1 skipped, 0 failed (exit 1 solo por logs de teardown de Prisma al cerrar la base desechable, sin fallos de prueba).
- [x] Seeder local idempotente: catálogo Alfa con publicados, borrador, agotado, variantes, servicio, precios, categorías e imágenes sintéticas; Beta como fixture comercialmente bloqueado sin alterar su suscripción.
- [ ] Smoke visual en navegador del workspace y escaparate: pendiente manual (sin automatización de navegador en este entorno). Detalle: `PHASE_6_COMMERCIAL_CATALOG_ACCEPTANCE.md`.

## Phase 7 (2026-12-16) — Local Deployment & Functional Acceptance

- [x] Runtime Node **v24.24.0** (`.nvmrc`) y PostgreSQL 16; sin ADC ni proveedores externos.
- [x] Base dedicada `nexo_saas_local`; 111 migraciones (última 110_commercial_catalog); `prisma validate/generate` OK; fresh verificado por la suite PostgreSQL.
- [x] Seeder demo idempotente (doble ejecución): Alfa usable, Beta vencido, SUPER_ADMIN, owners/lectores, planes, suscripciones, CRM, departamentos, conversaciones, tickets, notificaciones, campañas, plantillas, inventario, catálogo e imágenes.
- [x] Captura de correo local sin envío real (provider `fake` + buzón JSON privado + CLI `mailbox.mjs`).
- [x] HTTP smoke **55/55** y onboarding **31/31**: contratación, pago simulado aprobado/rechazado, aprovisionamiento exactamente una vez, invitación, activación, login, workspace, suspensión/reactivación.
- [x] Inventario por movimientos (entrada idempotente, conflicto de payload, salida, stock negativo rechazado, reverso, balance) y catálogo (publicación, precio, imagen, escaparate, disponibilidad por stock, despublicación y revocación).
- [x] Seguridad: aislamiento Alfa/Beta, lector sin escritura, Beta vencido bloqueado, tenant suspendido denegado, replay de pago sin duplicado.
- [x] Validación visual real en navegador (Playwright aislado + Brave, desktop/mobile) **101/101**, incluyendo `/platform/*` y workspace móvil.
- [x] Persistencia tras reinicio de API y de PostgreSQL (datos, imágenes y buzón).
- [x] Regresión: backend **2704 passed, 3 skipped**; PostgreSQL **104/104 suites, 1218 passed, 1 skipped**; frontend **723 passed**; estructura 4/4; typechecks, lint (backend 0 errores) y builds OK.
- [x] Compose: `docker-compose.saas-local.yml` validado (`docker compose config` exit 0) con volúmenes persistentes y sin Pub/Sub/ADC.
- [x] P1-01: el hallazgo de la aceptación original se corrigió en Phase 7.1.
- Detalle completo: `PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md`; arranque: `LOCAL_QUICKSTART.md`.

## Phase 7.1 — Aprovisionamiento de módulos contratados

- [x] Inventario y catálogo se aprovisionan a partir de la versión contratada tras confirmación.
- [x] Pago pendiente/rechazado y payload manipulado no habilitan módulos; replay y concurrencia no duplican activación, factura ni auditoría.
- [x] Fallo transaccional en PostgreSQL: el pago queda aprobado, la activación revierte y el replay compatible completa el alta.
- [x] La migración aditiva 111 distingue el origen comercial del administrativo; un cambio o renovación conserva las suspensiones administrativas.
- [x] Navegador real sobre base desechable: alta completa, activación, login, denegación RBAC, concesión explícita y carga de inventario/catálogo; 13/13 y 4/4 tras reiniciar API y PostgreSQL.
- [x] Regresión final: backend 2704 · PostgreSQL 106 suites, 1238 aprobadas · frontend 723 · typechecks, lint y builds OK.
- [ ] Política de roles iniciales: requiere decisión explícita para que un `Owner` nuevo pueda operar los módulos sin una concesión administrativa.
- [ ] Autorización comercial productiva: bloqueada.
- Evidencia y veredictos: [aceptación de Phase 7.1](PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md).

## Phase 7.2 — Seeding local y experiencia de desarrollo

- [x] Un entrypoint con perfiles explícitos y comandos `db:seed:*`; `prisma db seed` sigue siendo el
  comando oficial.
- [x] Seeder idempotente sobre PostgreSQL 16 nuevo (112 migraciones) con 4 empresas demostrativas,
  RBAC por tenant, planes, suscripciones, CRM, conversaciones, tickets, campañas, inventario y catálogo.
- [x] Destino autorizado obligatorio: loopback, base dedicada marcada, opt-in y gates cerrados;
  producción rechazada antes de escribir.
- [x] Verificación de solo lectura y pruebas PostgreSQL de segunda/tercera ejecución, preservación,
  recuperación parcial, concurrencia, aislamiento y cero efectos externos.
- [x] Smoke HTTP 73/73, onboarding 33/33 y navegador del workspace 41/41 tras corregir un bucle de
  selectores zustand en conversaciones y notificaciones.
- [ ] Consulta operativa de plantillas contra Meta: no disponible en el entorno local autorizado.
- [ ] `.env.example` no pudo editarse por permisos del entorno; la configuración de seed está en
  `env.saas-local.example`.
- [ ] Autorización comercial productiva: bloqueada.
- Detalle: [aceptación de Phase 7.2](PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md).

## Phase 7.3 — Local MVP & Developer Setup Stabilization (2026-12-16)

- [x] Teardown PostgreSQL: causa raíz aislada (pools de Prisma sin desconectar en dos suites) y
  corregida; suite integral **106/106 suites, 1238 passed, 1 skipped, exit 0**.
- [x] Seeders sobre base nueva: 112 migraciones, primera ejecución, replay `created=0` en 25
  módulos, verificador exit 0, identidades/contraseñas/ediciones manuales preservadas y cero
  efectos externos.
- [x] Docker Compose ejecutado de punta a punta en un proyecto aislado: build, PostgreSQL,
  migraciones, seeding, verificación, API, frontend, health, login, smoke **73/73**, reinicio y
  persistencia de datos e imágenes.
- [x] Comando raíz no destructivo `pnpm saas:setup` (alias `dev:setup`), `saas:doctor`,
  `saas:start`, `saas:status`, `saas:stop`; `doctor` no imprime valores sensibles.
- [x] Regresión: backend 2704 · PostgreSQL 1238 · frontend 723 · navegador 113/113; typechecks,
  backend lint (0 errores) y builds OK.
- [x] Política inicial del `Owner` aprobada e implementada (`tenant-owner-v1`) y aplicada en checkout, creación de empresas, activación y seeders; recorrido real con inventario y catálogo operables (45/45).
- [ ] Autorización comercial productiva: bloqueada.
- Detalle: [aceptación de Phase 7.3](PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md).
