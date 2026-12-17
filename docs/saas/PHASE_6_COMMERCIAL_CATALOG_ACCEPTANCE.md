# Phase 6 — Commercial Catalog Acceptance

Fecha: 2026-12-16 · Rama `develop` · Runtime local `node v24.24.0`.
Sin commit, push, merge, reset ni rebase. Sin despliegue productivo. Sin proveedores, pagos, envíos ni mensajes reales.

## 1. Resultado

Un propietario autorizado puede seleccionar productos de su inventario, crear publicaciones comerciales, configurar descripción, precio exacto, variantes e imágenes locales, publicar un catálogo con el branding de su empresa y compartir una URL pública independiente. Un cliente final consulta el escaparate y el detalle sin autenticación, sin recibir datos privados, con disponibilidad derivada del inventario.

Estado: **completo en local para el alcance del MVP de exhibición y contacto**, con las limitaciones de §17. La validación se hizo con suites automatizadas (unitaria, PostgreSQL desechable, frontend) y contratos HTTP reales sobre Express + PostgreSQL; el smoke visual en navegador queda pendiente manual.

## 2. Baseline efectiva

- Última migración previa: `00000000000109_inventory_management`. Nueva: `00000000000110_commercial_catalog` (111 directorios de migración, 0–110).
- Entidades reutilizadas: `Product`, `ProductVariant`, `ProductCategory`, `InventoryBalance`, `Tenant`, `TenantBranding`, `TenantCapability`, `Subscription`, `PlanEntitlement`, `TenantRole`/`TenantRolePermission`, `AuditLog`, `Permission`.
- `catalog` ya existía como **module entitlement configurable** desde Phase 4 (`COMMERCIAL_MODULE_KEYS = ['inventory', 'catalog']`) sin implementación. Esta fase lo vuelve funcional sin cambiar precios ni reasignar suscripciones.
- El entorno local efectivo se verificó antes de implementar (`node v24.24.0`, PostgreSQL local accesible, `develop` con los cambios de Phase 2.9–5 sin commitear).

## 3. Modelo de dominio

Migración aditiva `110`. El catálogo **no crea otro modelo de productos físicos**: referencia `Product` y `ProductVariant` del inventario.

| Entidad | Tabla | Rol |
| --- | --- | --- |
| `CommercialCatalog` | `commercial_catalogs` | Un catálogo principal por tenant: nombre, descripción, slug público único, estado, contacto comercial público, visibilidad de precios, política de agotados. |
| `CatalogItem` | `catalog_items` | Publicación comercial de un producto/servicio: título y descripción comercial, slug dentro del catálogo, categoría, estado (`draft/published/unpublished/archived`), destacado, orden, autor. Único `(catalog_id, product_id)`. |
| `CatalogItemVariant` | `catalog_item_variants` | Variante de inventario incluida en la publicación con precio propio en unidades menores y estado de publicación. |
| `CatalogImage` | `catalog_images` | Referencia a una imagen validada en almacenamiento local: clave generada por servidor, MIME, dimensiones, orden, principal y publicada. |

Separación explícita: identidad y existencias siguen en inventario; el catálogo guarda solo información comercial (título, descripción, precio publicado, disponibilidad derivada, estado de publicación, imágenes y configuración del escaparate). Toda fila privada lleva `tenant_id`.

Los servicios se representan con el `kind = service` ya existente en `Product`: no requieren balances ni existencias ficticias, y el catálogo no duplica entidades.

## 4. Migraciones

- Una sola migración aditiva `00000000000110_commercial_catalog`; ninguna migración anterior fue modificada.
- Añade el valor `catalog` al enum cerrado `tenant_capability_key`, tres enums de catálogo, cuatro tablas, índices, unicidades, FKs compuestas `(tenant_id, id)`, CHECKs monetarios/estado/formato y tres permisos de catálogo (filas de catálogo, **sin grants**).
- **Upgrade 109→110** verificado sobre una base aislada (`nexo_phase6_diff`): `prisma migrate deploy` aplicó la 110 sobre el estado 109 sin errores y el diff posterior no mostró diferencias en las tablas nuevas.
- **Fresh** verificado por la suite PostgreSQL desechable, que crea la base y aplica todas las migraciones desde cero antes de ejecutar `catalog.postgres.test.ts`.
- La base compartida no se migró.

## 5. Integración con inventario

- La disponibilidad se calcula en lectura sumando `InventoryBalance.quantity` por variante; **el catálogo no almacena una segunda cantidad**.
- Para productos físicos: `available` si la suma es > 0; `out_of_stock` si es 0 o negativa (imposible por CHECK). Para servicios: disponible sin balances.
- Variante inactiva o producto inactivo → `unavailable`. Cada variante se evalúa por separado; no se mezclan existencias entre variantes.
- Si el ítem no tiene precio configurado o su visibilidad es `on_request` → `on_request`; nunca se convierte en precio cero.
- El catálogo es solo lectura sobre inventario: no crea movimientos, reservas ni balances.

## 6. API privada

Base: `/api/v1/tenant/catalog` (`X-Tenant-ID` solo como contexto; la autoridad es `TenantContext`).

- `GET /dashboard` · `GET /settings` · `PUT /settings` · `POST /settings/activate` · `POST /settings/deactivate`
- `GET /products` (selector de inventario) · `GET /categories`
- `GET /items` (estado, búsqueda, destacado, paginación) · `POST /items` · `GET /items/:id` · `PATCH /items/:id`
- `GET /items/:id/preview` · `PUT /items/:id/variants` · `PATCH /items/:id/variants/:variantId`
- `POST /items/:id/publish` · `POST /items/:id/unpublish` · `POST /items/:id/archive`
- `POST /items/:id/images` (multipart `image`) · `PATCH /items/:id/images/:imageId` · `DELETE /items/:id/images/:imageId`

Contratos Zod estrictos: `tenantId`, `stock`, `balance`, `status`, `storageKey` u otros campos de cliente se rechazan con 400. Precios viajan como string decimal de unidades menores y se convierten a `BigInt`; un número JSON o un negativo se rechaza. Contratos OpenAPI en `tenant-openapi.ts` (`catalogSchemas`, `catalogPaths`) registrados en `swagger.config.ts`.

## 7. API pública y DTO públicos

Base: `/api/v1/public/catalogs` y `/api/v1/public/catalog-images`.

- `GET /:slug` — información del escaparate.
- `GET /:slug/items?search=&category=&page=&limit=` — listado público con paginación y tope de consulta.
- `GET /:slug/items/:productSlug` — detalle publicado.
- `GET /:imageId.webp` — imagen binaria pública por identificador opaco.

Los DTO públicos se construyen con **allowlist explícita** (`PublicCatalogDto`, `PublicCatalogItemDto`, `PublicVariantDto`), no reutilizan los DTO privados y nunca incluyen `tenantId`, ids de producto/variante, SKU, cantidades, almacenes, costos, claves de almacenamiento, auditoría, membresías, roles, suscripción, usuarios ni correos de propietarios. El contacto público sale solo de los campos configurados para ese fin. Las respuestas se marcan `Cache-Control: no-store`.

## 8. Almacenamiento de imágenes

- Puerto `CatalogImageStorage` con adapter local (`LocalCatalogImageStorage`) reutilizando el patrón seguro del almacenamiento de logotipos; no contacta GCS.
- Claves generadas por servidor: `tenants/<tenantId>/catalog/<itemId>/<asset>.webp`. El nombre original del archivo **no** se usa como ruta.
- Resolución con `path.resolve` + `realpath` del directorio padre + `O_NOFOLLOW`: rechaza path traversal y symlinks.
- Validación de MIME declarado **y** magic bytes coincidentes; solo PNG/JPEG/WebP; SVG/HTML y formatos ejecutables rechazados (415). Límite 5 MB, dimensiones máximas 4096 px, 50 Mpx, proporción ≤ 10:1, sin animación. La salida siempre es WebP redimensionado (máx. 1600 px).
- Ownership por tenant y asociación exacta a la publicación mediante FK compuesta. Borrado autorizado elimina fila y objeto.
- Separación privada/publicada: la ruta pública resuelve el id opaco en PostgreSQL y exige imagen publicada + publicación `published` + catálogo activo + tenant activo + capability efectiva. Despublicar/archivar deshabilita las imágenes y revoca enlaces previamente emitidos.
- Directorio configurable `CATALOG_IMAGE_LOCAL_DIR` (default `storage/catalog`), persistente en disco. **Límites documentados:** almacenamiento local sin replicación ni lifecycle; para producción debe migrarse a un object store gestionado reutilizando el mismo puerto.

## 9. Permisos

| Permiso | Alcance |
| --- | --- |
| `tenant.catalog.read` | Lectura de configuración, publicaciones, variantes, imágenes y vista previa. |
| `tenant.catalog.manage` | Crear/editar publicaciones, precios, variantes, imágenes y configuración del escaparate. |
| `tenant.catalog.publish` | Publicar, despublicar, archivar y abrir/cerrar el escaparate público. |

Son filas de catálogo; ningún plan las concede automáticamente y ningún rol global se otorga a cuentas tenant. La asignación es explícita vía roles de tenant (en el seeder demo: owner con los tres, lector solo con lectura).

## 10. Capabilities y suscripciones

- `catalog` se agregó al catálogo cerrado de capabilities y a su snapshot expuesto al frontend.
- El gate comercial mapea el module entitlement `catalog` (y un capability entitlement directo) a la capability `catalog`, igual que Phase 5 con `inventory`. Esto **no** habilita la fila de capability por sí solo.
- Cadena efectiva: tenant activo + fila `TenantCapability` habilitada + gate global + suscripción usable (activa/trial dentro del periodo; `legacyCommercialExempt` según su política) + entitlement del plan + permiso RBAC.
- Demostrado en PostgreSQL: plan con `catalog` permite; plan sin `catalog` → 403 `TENANT_CAPABILITY_DISABLED`; suscripción vencida → 403; tenant suspendido → 401/403 y escaparate público 404; lector no puede editar ni publicar (403); usuario sin permiso de publicación no publica.
- No se modificaron precios de planes ni se reasignaron suscripciones. El seeder demo local agrega el módulo `catalog` al plan sintético Profesional (ver §14) para que Alfa pueda demostrarlo; Beta conserva su suscripción vencida.

## 11. Pantallas administrativas

`/admin/catalogo` habilitado en el sidebar (permiso + capability), sobre `TenantModuleGate` y los clientes tenant-aware:

- Resumen de publicaciones por estado.
- Listado filtrable por estado y búsqueda, con disponibilidad y precio mínimo.
- Creación de publicación desde producto de inventario (variantes incluidas).
- Editor: título/descripción comercial, visibilidad de precio, destacado, variantes con precio exacto y estado, imágenes (subida, principal, borrado), publicar/despublicar/archivar y vista previa pública.
- Configuración: nombre, slug público, descripción, contacto comercial, visibilidad de precios, política de agotados, apertura/cierre del escaparate y copiar enlace.
- Estados de carga/vacío/error y toasts; sin datos ficticios: el backend es la fuente de verdad.

## 12. Catálogo público

Rutas dentro de la misma aplicación Next.js:

- `/catalogo/[tenantSlug]` — branding de la empresa (colores seguros y logotipo validado), nombre, descripción, contacto, buscador, navegación por categorías, destacados y cuadrícula responsive con imágenes, precio y disponibilidad.
- `/catalogo/[tenantSlug]/[productSlug]` — detalle: imagen principal, galería, descripción, variantes con precio/disponibilidad, contacto y botón de WhatsApp cuando hay número público autorizado.

No usa `TenantWorkspaceProvider`, no requiere autenticación ni endpoints administrativos. Las descripciones se renderizan como texto React (sin `dangerouslySetInnerHTML`); no hay editor HTML ni CSS arbitrario por tenant. Si el catálogo no es visible se muestra una respuesta genérica que no revela si la empresa existe.

SEO: metadata por página (título, descripción, canónica, Open Graph e imagen cuando existe), `robots` conservador, `force-dynamic` + `fetch no-store` + `Cache-Control: no-store` para que la revocación de visibilidad no quede servida desde caché. Sin analítica ni tracking externos.

Compartir/contactar: copiar enlace, `navigator.share` cuando existe, fallback a portapapeles y enlace `wa.me` con mensaje codificado. No se envían mensajes automáticamente ni se llama a Meta Cloud API.

## 13. Seguridad e integridad (evidencia)

Probado en la suite PostgreSQL de catálogo (11/11) y contratos unitarios:

- Producto/variante/categoría ajena → 400/404; publicación de otro tenant → 404 en lectura y escritura; borrado de imagen ajena → 404.
- Slug público duplicado entre tenants → 409 `CATALOG_SLUG_TAKEN`; slug manipulado/inexistente → 404 genérico.
- Borrador consultado públicamente → 404 y ausente del listado; publicación despublicada → 404 y su imagen previamente emitida → 404.
- Tenant suspendido y suscripción vencida → escaparate 404; plan sin catalog → 403.
- Lector → lectura 200, edición 403, publicación 403.
- Path traversal en clave de imagen y claves inexistentes → 404.
- Archivo SVG/HTML ejecutable → 415; imagen válida con nombre de archivo `../../etc/passwd` → clave de servidor correcta.
- Precio negativo o flotante → 400; variante de otro producto → 400; publicación sin variante publicable → 409.
- Descripción hostil (`<script>`, `onerror`) se guarda y devuelve como texto plano, nunca como HTML.
- DTO público sin ids internos, stock, claves de storage, costos ni tenant; el JSON público no contiene el id del tenant ni la clave de almacenamiento.
- Disponibilidad: cambia a `out_of_stock` al llegar a cero y la política `hide` la retira del escaparate.

## 14. Datos demo y persistencia

Seeder local protegido (`SEED_TENANT_WORKSPACE=1`, nunca producción), idempotente por claves naturales y por número de imágenes:

- Alfa: catálogo activo `nexo-demo-alfa`, productos publicados (agua con 2 variantes, refresco), borrador (jabón), agotado (galletas), servicio con precio bajo consulta (envío), precios de prueba, categorías de inventario e imágenes sintéticas locales generadas con `sharp` (colores planos, sin imágenes de clientes reales).
- Beta: catálogo activo como fixture, pero su suscripción vencida y su plan sin `catalog` lo mantienen invisible públicamente; su suscripción no se altera.
- La persistencia es real en PostgreSQL + disco local; doble ejecución del seeder no duplica publicaciones ni imágenes.

## 15. Resultados de pruebas

Comandos ejecutados en el repositorio (Node v24.24.0):

| Prueba | Resultado |
| --- | --- |
| `prisma validate` / `prisma generate` | OK |
| Upgrade 109→110 sobre base aislada | OK (migrate deploy + diff sin diferencias nuevas) |
| Backend typecheck (`tsc --noEmit`) | OK, 0 errores |
| Backend test-typecheck (`tsc -p tsconfig.test.json`) | OK, 0 errores |
| Backend ESLint (`npm run lint`) | 0 errores, 62 warnings (return types, mismo estándar que inventario/previos) |
| Backend unit suite (`npm test`) | **2699 passed, 3 skipped, 0 failed** (252 suites passed, 2 skipped; 133.9 s) |
| Catálogo unitario (`catalog.contract.test.ts`) | 5/5 |
| PostgreSQL catálogo desechable (`catalog.postgres.test.ts`) | 11/11 |
| PostgreSQL suite completa (`npm run test:postgres`) | 104/104 suites; 1218 passed, 1 skipped, 0 failed (exit 1 solo por logs de teardown de Prisma al cerrar la base desechable, sin fallos de prueba) |
| Smoke HTTP local (backend real sobre `nexo_phase6_local`) | health 200; catálogo Alfa 200; listado 200; Beta 404; slug manipulado 404; imagen pública 200 `image/webp` |
| Seeder local (doble ejecución) | OK; 5 publicaciones, 2 imágenes y 1 catálogo antes y después (sin duplicados) |
| Frontend typecheck | OK |
| Frontend ESLint | Archivos de Phase 6: 0 errores. El lint completo conserva 190 errores de formato preexistentes en 14 archivos ajenos (sin tocar). |
| Frontend estructura (`test:structure`) | 4/4 |
| Frontend suite (`npm test`) | **720 passed** (124 archivos; 23.4 s) |
| Frontend build (`next build`) | OK (exit 0; rutas `/admin/catalogo`, `/catalogo/[tenantSlug]` y detalle generadas) |
| Backend build (`npm run build`) | OK (exit 0) |

Baseline previa: backend 2694, PostgreSQL 1207, frontend 712. No se debilitó ninguna aserción: los únicos cambios en pruebas existentes son fixtures que incorporan el nuevo campo obligatorio `catalog: false` en snapshots de capabilities.

## 16. Entorno local e instrucciones

```bash
# 1) Migración (base local aislada; nunca una base compartida)
cd backend
DATABASE_URL="postgresql://nexo:secret@localhost:5432/nexo_saas_local" \
  npx prisma migrate deploy --schema=./prisma/schema.prisma

# 2) Seeder (core + dev, protegido)
DATABASE_URL="postgresql://nexo:secret@localhost:5432/nexo_saas_local" \
SEED_TENANT_WORKSPACE=1 npm run prisma:seed:all

# 3) Backend y frontend
npm run dev            # backend :8000
cd ../frontend && npm run dev   # frontend :3000

# 4) Workspace y publicación
#    http://localhost:3000/admin/catalogo (owner demo)
#    Configurar escaparate → abrir → crear publicación → precio/variantes → imagen → publicar

# 5) Escaparate público (sin autenticación)
#    http://localhost:3000/catalogo/nexo-demo-alfa
#    http://localhost:3000/catalogo/nexo-demo-alfa/<productSlug>
```

Variables locales: `CATALOG_IMAGE_STORAGE_DRIVER=local`, `CATALOG_IMAGE_LOCAL_DIR=storage/catalog`. No se requiere ADC ni secretos reales. No se ejecutó `docker_nuke.sh`.

## 17. Limitaciones

- Un solo catálogo principal por tenant (decisión de esta fase).
- El escaparate es de exhibición y contacto: sin carrito, órdenes, checkout, pagos, envíos ni facturación fiscal de productos.
- Sin reserva de stock: la disponibilidad es informativa y puede cambiar.
- Almacenamiento de imágenes local sin replicación; la migración a object store gestionado queda para despliegue.
- Paginación pública acotada (tope de 500 publicaciones evaluadas por consulta) y sin búsqueda full-text avanzada.
- El listado público de categorías cuenta publicaciones del catálogo, no filtra por disponibilidad individual.
- Smoke visual en navegador pendiente manual: no hay automatización de navegador en este entorno; se verificaron contratos HTTP, suites y builds.
- El enlace `wa.me` abre la aplicación del usuario; no se envía ningún mensaje desde el sistema.

## 18. Handoff a Phase 7

Phase 7 (Local Deployment & Acceptance) debe: alinear Node 24.24.0, levantar el stack completo con Compose, aplicar 110 y sembrar datos demo, ejecutar el checklist funcional de punta a punta en navegador, verificar persistencia de imágenes y base tras reinicio de contenedores, y definir la política de almacenamiento de producción. Los gates de proveedores externos e IA permanecen deshabilitados y no se cierran con esta fase.
