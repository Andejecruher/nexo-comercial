# Phase 5 — Inventory Management Acceptance

Fecha: 2026-12-16 · Rama `develop` · Runtime local `node v24.24.0` (objetivo 24.24.0).
Sin commit, push, merge, reset ni rebase. Sin despliegue productivo. Sin proveedores, pagos ni envíos reales.

## 1. Resultado

Un propietario autorizado puede gestionar categorías, productos, variantes, almacenes y ubicaciones, registrar entradas, salidas, ajustes, transferencias y reversos desde el workspace, consultar existencias reales y comprobar que persisten tras reiniciar el backend. Todo queda sujeto a aislamiento multi-tenant, estado de suscripción, entitlement de módulo/capability, capability del tenant y RBAC.

Estado: **completo en local con las limitaciones de §13** (imágenes de producto limitadas explícitamente; smoke visual en navegador pendiente manual; regresión integral de PostgreSQL registrada abajo).

## 2. Baseline confirmada antes de implementar

- Última migración previa: `00000000000108_commercial_billing` (109 migraciones contando `migration_lock.toml` no; 109 archivos de migración 0–108 en su momento). Directorio nuevo: `00000000000109_inventory_management`.
- Componentes efectivos verificados: `TenantContext`, `TenantMembership`, `TenantRole`/permisos, `TenantCapability`, administración central `/platform/*`, workspace `/admin/*`, `Plan/PlanVersion/PlanPrice/PlanEntitlement`, `Subscription`, gate comercial (`createCommercialCapabilityGate`) dentro de `TenantCapabilityService`, auditoría (`AuditLog`), invalidación de autorización, presupuestos de recursos, seeder local protegido, dos tenants demo (`nexo-demo-alfa`, `nexo-demo-beta`) y PostgreSQL local aislado `nexo_saas_local`.
- `inventory` ya existía como entitlement de módulo configurable (Phase 4), **sin implementación**. Esta fase lo vuelve funcional sin modificar precios ni reasignar suscripciones.

## 3. Modelo de dominio

Migración aditiva `00000000000109_inventory_management`. Modelo unificado de variantes: todo producto tiene al menos una variante; la primera es la predeterminada.

| Entidad | Tabla | Rol |
| --- | --- | --- |
| `ProductCategory` | `product_categories` | Taxonomía plana por tenant; único `(tenant_id, slug)`; sin borrado físico (desactivación). |
| `Product` | `products` | Identidad: nombre, descripción, categoría, `kind` (`physical`/`service`), unidad, moneda explícita, estado. FK compuesta a categoría. |
| `ProductVariant` | `product_variants` | Identidad de stock: SKU único por tenant, código de barras opcional, atributos acotados (JSON validado), stock mínimo, precio de referencia (unidades menores), estado. FK compuesta al producto. |
| `Warehouse` | `warehouses` | Almacén por tenant con código único y ubicaciones. |
| `WarehouseLocation` | `warehouse_locations` | Ubicación interna; una predeterminada por almacén; único `(warehouse_id, code)`. |
| `InventoryBalance` | `inventory_balances` | Existencias exactas `DECIMAL(18,3)` por `(tenant, variante, almacén, ubicación)`; único físico; CHECK ≥ 0. |
| `InventoryMovement` | `inventory_movements` | Cabecera inmutable: tipo, actor, referencia, motivo, idempotency key, hash del payload, movimiento revertido. |
| `InventoryMovementItem` | `inventory_movement_items` | Línea afectada: variante, magnitud, saldo previo (ajustes/reversos) y puntos origen/destino. |

Separación: identidad de producto (§`Product`), identidad de variante (§`ProductVariant`), existencias (§`InventoryBalance`), ubicaciones (§`Warehouse/Location`), movimientos (§`InventoryMovement(+Item)`) e información comercial (moneda, precio de referencia de variante, unidad). Phase 6 leerá estas filas; no se duplican datos.

Ownership verificable: toda fila privada lleva `tenant_id`; las FKs compuestas `(tenant_id, id)` impiden referencias cross-tenant a nivel físico. CHECKs: cantidades ≥ 0, `min_stock ≥ 0`, precio de referencia ≥ 0, moneda `^[A-Z]{3}$`, magnitud de ítem ≠ 0, forma del reverso (solo `reversal` lleva `reverses_movement_id`), puntos distintos en transferencias, ubicación coherente con almacén. Índice parcial único `(tenant_id, barcode) WHERE barcode IS NOT NULL` define la política de código de barras (único por tenant cuando existe).

## 4. Migraciones

- Una sola migración aditiva `109`. No se modificó ninguna migración anterior.
- Fresh: la suite PostgreSQL desechable crea la base y aplica todas las migraciones; `inventory.postgres.test.ts` corrió sobre ella.
- Upgrade 108→109: base aislada `nexo_upgrade_109` migrada hasta 108, luego `migrate deploy` de la 109 → OK; enum `inventory` presente, 4 permisos de catálogo, 8 tablas creadas.
- `nexo_saas_local` actualizada con la 109 (sin borrar datos). No se migró ninguna base compartida.

## 5. APIs

Frontera privada existente: `/api/v1/tenant/inventory/*`, con `X-Tenant-ID` como contexto (nunca autoridad) y el tenant tomado siempre de `TenantContext`.

- `GET /dashboard` — agregados + alertas + últimos movimientos.
- Categorías: `GET/POST /categories`, `PATCH /categories/:id`.
- Productos: `GET /products`, `GET /products/:id`, `POST /products`, `PATCH /products/:id`.
- Variantes: `POST /products/:id/variants`, `PATCH /variants/:id`.
- Almacenes: `GET/POST /warehouses`, `PATCH /warehouses/:id`, `GET/POST /warehouses/:id/locations`, `PATCH /locations/:id`.
- Existencias: `GET /balances` (solo lectura; el stock cambia solo por movimientos).
- Movimientos: `GET /movements`, `GET /movements/:id`, `POST /movements`, `POST /movements/{input|output|adjustment|transfer}`, `POST /movements/:id/reverse`.
- Validación estricta (Zod `strictObject`): `tenantId`, `stock`, `balance` u otros campos de cliente se rechazan con 400. Paginación (`page`/`limit`), filtros (`search`, `categoryId`, `kind`, `isActive`, `variantId`, `warehouseId`, `type`) y cantidades como string decimal exacto.
- Cantidades: `DECIMAL(18,3)` de PostgreSQL vía `Prisma.Decimal`; nunca coma flotante (JSON número se rechaza en cantidades).
- Contratos OpenAPI en `tenant-openapi.ts` (schemas + paths) registrados en `swagger.config.ts`.

## 6. Permisos y capabilities

Capability nueva `inventory` en el catálogo cerrado (`tenant_capability_key`). Cuatro permisos tenant (filas de catálogo, sin grants automáticos):

| Permiso | Alcance |
| --- | --- |
| `tenant.inventory.read` | Lectura de productos, almacenes, balances y movimientos. |
| `tenant.inventory.products.manage` | Categorías, productos y variantes. Nunca mueve stock. |
| `tenant.inventory.warehouses.manage` | Almacenes y ubicaciones. Nunca mueve stock. |
| `tenant.inventory.movements.manage` | Único escritor de existencias (movimientos y reversos). |

Cadena por ruta: JWT → `TenantContext` (membresía activa + estado del tenant) → capability `inventory` (gate global + fila del tenant + gate comercial) → permiso RBAC específico → controlador → servicio acotado por tenant. Sin permisos globales ni rutas globales de inventario para usuarios tenant.

## 7. Integración comercial

- `CommercialAccessEvaluation` ahora mapea el entitlement de módulo `inventory` (Phase 4) a la capability `inventory`, y también acepta un entitlement de capability `inventory` directo. Esto **no** habilita la fila de capability por sí solo.
- Un plan con `inventory` permite uso solo si además hay suscripción usable (activa/trial dentro de periodo), fila `TenantCapability` habilitada y permiso RBAC.
- Un plan sin `inventory` no concede acceso (403 `TENANT_CAPABILITY_DISABLED`).
- Un tenant suspendido no resuelve `TenantContext` activo; una suscripción vencida bloquea el gate comercial (Beta: 403 verificado).
- `legacyCommercialExempt` se respeta según su política, sin convertirse en bypass de RBAC o capability.
- No se modificaron precios de planes publicados ni se reasignaron suscripciones.

## 8. Integridad transaccional

Cada movimiento ejecuta en una transacción (`maxWait 5s`, `timeout 20s`): inserción de cabecera, actualización de balances, ítems y auditoría. Balances se crean con `INSERT … ON CONFLICT DO NOTHING` y se bloquean con `SELECT … FOR UPDATE` en orden determinista `(variant_id, warehouse_id, location_id)`, evitando deadlocks y carreras. El ajuste lee el saldo autoritativo dentro de la transacción; el cliente nunca aporta el saldo previo. La idempotencia clave↔payload usa SHA-256 canónico: replay compatible devuelve el movimiento original; payload distinto → 409 `INVENTORY_IDEMPOTENCY_KEY_CONFLICT`; una carrera perdida en el índice único relee el ganador. Movimientos confirmados inmutables: no existe ruta de update/delete; corrección por `reversal` único (`uq_inventory_movements_tenant_reversal`, 409 `INVENTORY_ALREADY_REVERSED`).

## 9. Concurrencia e idempotencia (probado en PostgreSQL real)

- Dos salidas simultáneas de 7 con stock 8 → exactamente una 201 y una 409 `INVENTORY_INSUFFICIENT_STOCK`; saldo final 1 (nunca negativo).
- Transferencia atómica: origen debitado y destino acreditado en la misma transacción; no hay saldos parcialmente comprometidos.
- Un fallo intermedio revierte toda la operación (transacción única).
- Replay no duplica movimientos; clave reutilizada con payload distinto se rechaza.
- Un movimiento no puede afectar variantes de otro tenant (404 por scoping) ni almacenes ajenos.

## 10. Pantallas

`/admin/inventario` habilitado en el sidebar (gated por `tenant.inventory.*` + capability `inventory`, con gate comercial en backend):

- Dashboard con métricas reales y alertas de agotado/bajo mínimo.
- Productos: búsqueda, tabla con tipo/variantes/stock/estado, alta, activación/desactivación, detalle con variantes y alta de variante.
- Categorías: listado, alta, activación/desactivación.
- Almacenes y ubicaciones: listado, alta de almacén (crea ubicación predeterminada), alta de ubicación, activación/desactivación (bloqueada con stock).
- Existencias por almacén/ubicación.
- Historial de movimientos con reverso compensatorio.
- Formularios de entrada, salida, ajuste y transferencia con toasts, loading/empty/error states y `TenantModuleGate` (capability/permiso/tenant) reutilizado.

Respuesta del backend siempre como fuente de verdad; sin datos inventados ni rutas legacy globales.

## 11. Datos demo

Seeder protegido (`SEED_TENANT_WORKSPACE=1`, nunca en producción), solo tenant Alfa:
- 2 categorías (Bebidas, Limpieza).
- Productos simples y con variantes (`DEMO-AGUA-600`/`DEMO-AGUA-1L`, `DEMO-JABON-1L`, `DEMO-REF-355`), un servicio (`DEMO-ENVIO`) y un producto agotado (`DEMO-GAL-01`).
- 2 almacenes (`CENTRAL`, `NORTE`) con ubicaciones; stock inicial registrado **por movimientos**, no escribiendo balances.
- Historial: entradas iniciales, transferencia y salida; `DEMO-REF-355` queda bajo mínimo y `DEMO-GAL-01` agotado.
- Capability `inventory` habilitada solo para Alfa mediante el mecanismo existente; Beta intacta (seguirá bloqueada por su suscripción vencida y por no tener el módulo en su plan).
- Idempotencia: doble ejecución no duplica movimientos (6 movimientos antes y después).

## 12. Entorno local y servicios

- `nexo_saas_local` actualizado a 109; seeder core + dev re-ejecutado.
- Backend en `:8000` reiniciado con el build nuevo, **sin ADC** y con `REALTIME_DURABLE_ENABLED=false`: arranca sin inicializar Pub/Sub y responde `/health` y `/ready` 200. El poller PostgreSQL mantiene la invalidación de autorización.
- Frontend build en `:3000`.
- Smoke HTTP E2E 27/27 sobre el backend real: login owner/lector, acceso al inventario, creación de categoría/producto/variantes, almacén, entrada, replay idempotente, conflicto de clave, salida sin stock rechazada, transferencia, ajuste con saldo previo, balances, historial, almacén ajeno 404, lector escribe 403, Beta vencida 403.

### Publicación/terminación con GoogleAuth/PubSub (Phase 5 §5)

Causa: `server.ts`/`worker.ts` construían el cliente de Pub/Sub y el transport de invalidación aun con el gate durable apagado, lo que con ADC ausente provoca fallos de inicialización del proveedor.

Corrección mínima: el cliente solo se construye cuando `REALTIME_DURABLE_ENABLED` está activo; sin cliente no se crea el relay Pub/Sub (el runtime omite el relay sin transport) y el poller PostgreSQL sigue siendo la garantía de entrega. Respeta los gates existentes, no inicializa proveedores deshabilitados, mantiene fail-closed (errores de publicación se propagan y la fila durable se reintenta), no exige credenciales reales ni dummy permanentes, no oculta errores de proveedores efectivamente habilitados ni introduce un catch global.

## 13. Pruebas y evidencia

Comandos ejecutados (entorno local, PostgreSQL `nexo_saas_local`/desechable, sin runners concurrentes sensibles a latencia):

| Comando | Resultado |
| --- | --- |
| `npx prisma validate` / `generate` | Válido / generado |
| Fresh (suite PostgreSQL desechable) | Aplica 0–109 desde cero |
| Upgrade 108→109 (base aislada) | OK (enum, permisos, 8 tablas) |
| `npm run typecheck` (backend) | 0 errores |
| `npm run typecheck:test` (backend) | 0 errores |
| `npm run lint` (backend) | 0 errores (56 warnings de estilo preexistentes) |
| `npm run build` (backend) | OK |
| `npm test` (backend) | **2694 passed, 3 skipped, 0 fallidos** (251 suites) |
| `inventory.contract.test.ts` (unit) | 5/5 |
| `inventory.postgres.test.ts` | 9/9 |
| `billing.postgres.test.ts` + `tenant-capabilities.postgres.test.ts` + `inventory.postgres.test.ts` | 28/28 |
| Regresión integral PostgreSQL (`jest.postgres.config.js --runInBand`) | **103/103 suites; 1207 passed, 1 skipped, 0 fallidos** (exit 0) |
| Frontend `typecheck` / ESLint / `test:structure` / Vitest / `build` | 0 / 0 errores / 4/4 / **712/712** / OK |
| Smoke HTTP local | 27/27 |
| Seeder doble ejecución | Idempotente (6 movimientos) |

Fallos preexistentes de OCR o infraestructura: no se observaron en esta corrida (`npm test` 0 fallidos). El entorno usó `node v24.24.0`.

## 14. Limitaciones

- Imágenes de producto: **limitadas explícitamente**. Existe almacenamiento local para logos de tenant, pero no un adapter local dedicado y autorizado para imágenes de producto; no se reutilizó de forma incompatible el almacenamiento de mensajes. No impide gestionar productos ni existencias. Publicación pública: Phase 6.
- Smoke visual en navegador pendiente: no hay herramienta de navegador en este entorno. Las verificaciones son HTTP y de la suite, no visuales.
- Valoración contable (FIFO/LIFO), reservas, punto de venta, compras/proveedores, órdenes de venta, logística y facturación fiscal quedan fuera (Phase 6 en adelante o diferidas).
- El ajuste registra saldo previo y diferencia del punto afectado; no desglosa multi-ubicación en una sola línea (cada línea es un punto).
- Reverso: no se puede revertir un reverso; un movimiento ya revertido no se revierte dos veces.
- Jerarquía de categorías no implementada (taxonomía plana MVP, sin riesgo de ciclos).

## 15. Handoff a Phase 6

Phase 6 (catálogo comercial) puede leer producto, variante, categoría, precio comercial, imágenes autorizadas y disponibilidad desde estas tablas sin duplicar existencias:
- Disponibilidad derivada de `inventory_balances` (nunca exponer cantidades internas en el storefront).
- Precio comercial: `product_variants.reference_price_minor` + `products.currency` como referencia; los precios publicados de catálogo son de Phase 6.
- Imágenes: Phase 6 define publicación pública y storage autorizado.
- No implementar todavía storefront, pedidos ni Meta Commerce.

## 16. Archivos relevantes

- `backend/prisma/schema.prisma` (modelos de inventario, capability `inventory`).
- `backend/prisma/migrations/00000000000109_inventory_management/migration.sql`.
- `backend/src/services/inventory/{inventory.contract,inventory.service}.ts`.
- `backend/src/controllers/tenant-inventory.controller.ts`, `backend/src/routes/tenant-inventory.routes.ts`.
- `backend/src/config/tenant-openapi.ts`, `swagger.config.ts`.
- `backend/src/services/tenants/tenant-capability.catalog.ts`, `backend/src/services/billing/commercial-access.ts`.
- `backend/src/repositories/tenant-membership.repository.ts`, `backend/prisma/seed/core/permissions.seed.ts`.
- `backend/prisma/seed/dev/inventory.seed.ts`, `tenant-workspace.seed.ts`, `seed/index.ts`.
- `backend/src/server.ts`, `backend/src/worker.ts` (inicialización condicional de Pub/Sub).
- `backend/src/__tests__/postgres/inventory.postgres.test.ts`, `backend/src/__tests__/unit/inventory.contract.test.ts`.
- `frontend/components/workspace/tenant-inventory-view.tsx`, `frontend/lib/shared/tenant-inventory-api.ts`, `frontend/app/(admin)/admin/inventario/page.tsx`, `frontend/components/shared/sidebar.tsx`, `frontend/lib/shared/tenant-workspace-api.ts`.

## 17. Decisiones registradas

- Modelo unificado de variantes (simple = una variante predeterminada) para no duplicar catálogo en Phase 6.
- Cantidades exactas decimales como string en la frontera JSON; nunca número flotante.
- Todo cambio de stock solo por movimientos; balances sin endpoint de escritura directa.
- Reverso compensatorio inmutable con unicidad física por movimiento original.
- Idempotencia atada al hash del payload, no solo a la clave.
- `inventory` como capability real mapeada desde el módulo Phase 4, sin tocar precios ni suscripciones.
- Inicialización de Pub/Sub condicionada al gate durable para sostener el perfil local sin ADC.
