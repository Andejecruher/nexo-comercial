# Phase 7 — Local Deployment & Functional Acceptance

Fecha: 2026-12-16 · Rama `develop` · Sin commit, push, merge, reset ni rebase.
Runtime: **Node v24.24.0** (npm 11.21.3) · PostgreSQL 16 · Docker 29.10.2 / Compose v5.8.1.
Sin proveedores reales, pagos reales, correos reales, mensajes reales ni despliegue productivo.

## 1. Resultado

Nexo Comercial se inicia en local y un usuario puede recorrer desde el navegador la landing, la
contratación simulada de un plan, el registro de una empresa, la invitación y activación del
propietario, el login, la administración central, los módulos del workspace, el inventario y la
publicación/consulta de un catálogo comercial. Los datos, las imágenes y el buzón de correo local
sobreviven a reinicios de API y de PostgreSQL.

Veredicto global local: **APPROVED WITH EXPLICIT CONDITIONS** (§17). Autorización productiva:
fuera de alcance.

## 2. Servicios, versiones y puertos

| Servicio | Runtime | Puerto | Estado |
| --- | --- | --- | --- |
| PostgreSQL 16 (`nexo-comercial-dev-postgres-1`) | `postgres:16-alpine` | 5432 | healthy |
| API Express | Node 24.24.0 (`ts-node-dev`) | 8000 | running |
| Frontend Next dev | Next 16.2.3 | 3000 | running |
| Frontend build de aceptación | Next 16.2.3 (`next start`) | 3100 | running |
| Reverse proxy Caddy | — | — | no requerido en local (puertos directos, solo loopback/LAN local) |

No se detuvieron procesos ajenos al proyecto. No se borraron volúmenes ni bases existentes.

## 3. URLs efectivas

| Destino | URL |
| --- | --- |
| Landing | <http://localhost:3000/> |
| Login | <http://localhost:3000/login> |
| Registro/contratación | <http://localhost:3000/registro?planPriceId=…> |
| Activación de cuenta | <http://localhost:3000/activate-account?token=…> |
| Platform Administration | <http://localhost:3000/platform> |
| Workspace | <http://localhost:3000/admin> |
| Inventario | <http://localhost:3000/admin/inventario> |
| Catálogo administrativo | <http://localhost:3000/admin/catalogo> |
| Mi suscripción | <http://localhost:3000/admin/suscripcion> |
| Catálogo público | <http://localhost:3000/catalogo/nexo-demo-alfa> |
| Captura de correos | `scripts/local/saas-local.sh mail list` (CLI sobre `backend/.tmp/saas-local/mail/`) |
| Health check | <http://localhost:8000/ready> (también `/health`) |

## 4. Base de datos, migraciones y volúmenes

- Base dedicada: `nexo_saas_local` en PostgreSQL local (nunca una base compartida o productiva).
- **111 directorios de migración** (0–110); última `00000000000110_commercial_catalog`.
- `prisma validate` OK; `prisma migrate deploy` aplicó la 110 sobre `nexo_saas_local` (0 errores).
- `prisma generate` OK.
- La suite PostgreSQL crea bases desechables y verifica el esquema **fresh**; no se ejecutó
  `migrate reset` sobre bases existentes.
- Volumen de datos: `nexo-comercial-dev_postgres_data_dev` (persistente).
- Imágenes de catálogo: `backend/storage/catalog/` (bind mount del repo).
- Buzón local: `backend/.tmp/saas-local/mail/`.
- Perfil Compose: volúmenes `postgres_data`, `catalog_images`, `tenant_logos`, `mail_outbox`
  (validado con `docker compose config`; ver §10).

Persistencia verificada: antes y después de reiniciar la API y el contenedor de PostgreSQL se
mantuvieron `10 tenants · 9 catalog_items · 4 catalog_images · 25 inventory_movements` y los 8
mensajes del buzón.

## 5. Cuentas demo sintéticas

| Cuenta | Correo | Rol |
| --- | --- | --- |
| Plataforma | `admin@nexo-comercial.com` | SUPER_ADMIN |
| Propietario Alfa | `ana.alfa@demo.local` | Owner del tenant Alfa |
| Lector Alfa | `lector.alfa@demo.local` | Lector (lectura sin escritura) |
| Propietario Beta | `bruno.beta@demo.local` | Owner del tenant Beta (suscripción vencida) |
| Creadas por onboarding | `owner.<run>@e2e.local` | Owner de una empresa nueva |

Contraseñas: sintéticas, resueltas desde `.env.saas-dev`; por defecto del seeder
`DemoOwner2026!` / `DemoLector2026!` si ese archivo no existe. No se comparten credenciales reales.

## 6. Evidencia HTTP (scripts locales)

| Script | Resultado | Cobertura |
| --- | --- | --- |
| `scripts/local/saas-local.sh smoke` | **55 passed, 0 failed** | Planes públicos, catálogo Alfa, Beta 404 por suscripción, login de 4 cuentas, contexto de tenant, aislamiento Alfa/Beta, `/platform/summary` 200 y owner 403, inventario (categoría, producto, variante, almacén, entrada idempotente, conflicto de payload, balance, salida, stock negativo rechazado, reverso, lector 403, Beta 403), catálogo (configuración, activación, publicación, precio de variante, imagen válida, publicación, escaparate público, detalle, imagen WebP pública, disponibilidad derivada del stock, lector sin publicar, despublicación y revocación de imagen, Beta 403). |
| `scripts/local/saas-local.sh onboarding` | **31 passed, 0 failed** | Checkout idempotente, tampering 400/409, pago rechazado sin tenant, pago aprobado con aprovisionamiento exactamente una vez, replay sin duplicado, invitación capturada localmente, token validado, empresa identificada, activación de cuenta, token de un solo uso, login, contexto del workspace, suscripción activa y `allowed`, módulos del workspace (CRM/tickets/conversaciones/notificaciones/campañas/plantillas), proyección de capability del plan (CRM), suspensión/reactivación desde plataforma con denegación y restauración. |

El catálogo público presenta disponibilidad `out_of_stock` al agotar la variante por movimientos de
inventario (no por SQL), y la imagen pública deja de responder 404 tras despublicar.

## 7. Evidencia de navegador (real)

Herramienta aislada: `playwright-core` 1.66.0 instalado en `/tmp/opencode/e2e` (fuera del repo) y
Brave/Chromium local headless. Ningún servicio externo captura pantallas ni recibe datos.

| Ejecución | Resultado |
| --- | --- |
| `saas-local.sh browser` (build de producción en :3100) | **101 passed, 0 failed** |

Cubre desktop (1440×900) y mobile (390×844): landing, login, registro, activación, catálogo público,
onboarding del propietario, acceso al workspace, `/admin`, inventario, catálogo, suscripción,
tickets, ciudadanos, `/platform`, empresas, planes, suscripciones, usuarios, cuotas y workspace
móvil. En cada vista verifica HTTP 200, contenido renderizado, sin overflow horizontal, sin errores
de consola y sin requests fallidos (los `_rsc` abortados por navegación se consideran normales).

Capturas: `/tmp/opencode/e2e/screens/` (fuera del repositorio).

## 8. Suites automatizadas

| Suite | Comando | Resultado |
| --- | --- | --- |
| Backend unit/integración | `cd backend && npm test` | **2704 passed, 3 skipped, 0 failed** (254 suites) |
| Backend PostgreSQL | `cd backend && npm run test:postgres` | **104/104 suites; 1218 passed, 1 skipped, 0 failed** (exit 1 solo por logs de teardown de Prisma, sin fallos de prueba) |
| Frontend | `cd frontend && npm test` | **723 passed, 0 failed** (125 archivos; estructura 4/4) |
| Estructura | `cd frontend && npm run test:structure` | 4/4 |
| Backend typecheck | `npm run typecheck` | 0 errores |
| Backend test-typecheck | `npm run typecheck:test` | 0 errores |
| Backend lint | `npm run lint` | 0 errores, 62 warnings |
| Backend build | `npm run build` | exit 0 |
| Frontend typecheck | `npm run typecheck` | 0 errores |
| Frontend lint | `npm run lint` | 194 errores de formato **preexistentes** en archivos ajenos; los archivos de esta fase están limpios |
| Frontend build | `npm run build` | exit 0 |

Baseline previa: backend 2699, PostgreSQL 1218, frontend 720. Los incrementos son pruebas nuevas
(envelope, buzón fake, activación de membresía, reintento del poller) sin debilitar aserciones.

## 9. Correcciones realizadas (defectos reales encontrados)

1. **Desenvoltura de respuestas `ok()` en el frontend** (`frontend/lib/shared/api-envelope.ts`):
   los clientes tenant devolvían `{success,data}` y las vistas leían `data.products`, `counts`, etc.
   → error boundary en inventario y catálogo. Se desenvuelve el sobre estándar de forma tolerante
   (también acepta respuestas crudas) y se conserva `meta`.
2. **CORS sin `X-Tenant-ID`** (`backend/src/server.ts`): el navegador bloqueaba todas las llamadas
   del workspace. Se agregó el header permitido.
3. **CORP de imágenes públicas** (`public-catalog.routes.ts`, `tenants.routes.ts`): helmet ponía
   `Cross-Origin-ResourcePolicy: same-origin` y Brave bloqueaba las imágenes de catálogo y logos
   servidos desde otro origen. Se responde `cross-origin` solo en esos recursos públicos.
4. **Membresía pendiente tras activar la invitación** (`user.repository.ts`): el propietario podía
   iniciar sesión pero el contexto del workspace le daba 403. La activación ahora pasa la
   membresía pendiente a `active`, registra `joinedAt` y encola la invalidación de autorización.
5. **Propietario sin acceso al workspace** (`ProtectedRoute.tsx`): se exigía un rol global de panel.
   Ahora, sin rol de panel, se consulta la membresía de empresa: con al menos un workspace se
   permite `/admin`; sin ninguno se mantiene el redirect al onboarding.
6. **Selección de empresa manual para una sola empresa** (`tenant-workspace-provider.tsx`): se
   autoselecciona cuando existe exactamente un tenant (con varios se conserva el selector).
7. **Pantalla de bienvenida sin salida** (`OwnerWelcome.tsx`): se agregó “Ir a mi espacio de
   trabajo” cuando el tenant está activo.
8. **Rutas legacy globales desde el workspace**: `/ai-agents`, `/admin/departments` y
   `/admin/notifications?replay=1` respondían 403 al propietario. Los hooks usan ahora la API
   tenant-aware o no consultan cuando la ejecución de IA/panel no corresponde.
9. **Preferencias de notificación inaccesibles al propietario** (`users.routes.ts`): son de la
   cuenta propia; se movieron antes del guard de panel conservando `authMiddleware`.
10. **Unhandled rejection al reiniciar PostgreSQL** (`authorization-invalidation.consumer.ts`): el
    poller periódico rechazaba y tumbaba la API. Ahora registra un warning y reintenta; se verificó
    que la API queda `ready 200` después de reiniciar el contenedor de PostgreSQL.
11. **Réplica de correo local** (`fake-email.provider.ts` + `backend/scripts/local/mailbox.mjs`):
    el provider `fake` ahora puede persistir cada correo como JSON privado (0600) para recuperar la
    invitación sin proveedor real ni endpoint público.
12. **Títulos del panel** (`admin-layout.tsx`): inventario, catálogo y suscripción mostraban
    “Configuraciones”. Tienen título propio.
13. **404 de `/admin/indicadores`** (`app/(admin)/admin/indicadores/page.tsx`): redirect al
    indicador de atención, eliminando el prefetch 404.

## 10. Configuración local y Compose

- `env.saas-local.example` documenta las variables sin secretos reales.
- `scripts/local/saas-local.sh` centraliza migración, seeder, arranque, estado, logs, buzón, smoke,
  onboarding y navegador. Usa `SAAS_LOCAL_*` para forzar el perfil local sin pisar valores de
  `.env` heredados.
- `docker-compose.saas-local.yml`: PostgreSQL dedicado (5433 en el host), migrador, API, frontend y
  seeder opcional (perfil `tools`). Sin Pub/Sub, sin ADC y sin proveedores externos. Validado con
  `docker compose -f docker-compose.saas-local.yml config --quiet` → exit 0.
  En esta sesión la plataforma se ejecutó sobre el runtime del host ya verificado; el perfil
  Compose queda listo y validado para reproducir el mismo stack.

## 11. Seguridad e aislamiento verificados

- Alfa vs Beta: contexto ajeno 403/404; listas y operaciones cruzadas denegadas.
- Beta con suscripción vencida: inventario, catálogo y escaparate bloqueados (403/404).
- Lector: lectura 200, escritura y publicación 403.
- Tenant suspendido: contexto denegado; reactivación restaura el acceso.
- Checkout: precio fijado por servidor; payload manipulado rechazado; replay de pago no duplica empresa.
- Movimientos de inventario: idempotencia por payload, sin stock negativo, reverso único.
- Catálogo público: borrador 404, imagen revocada 404, DTO sin ids internos, stock ni storage keys.
- Sin tráfico externo real en la aceptación.

## 12. Incidencias pendientes

| ID | Pantalla/módulo | Pasos | Observado | Esperado | Prioridad | Evidencia | Estado |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1-01 | Compra → módulos de inventario/catálogo | Contratar plan Profesional, activar cuenta, abrir `/admin/inventario` | `inventory=false`, `catalog=false`: el entitlement de módulo no crea la fila de capability | El plan contratado habilita el módulo pagado (sujeto a RBAC y gate) | P1 | onboarding `NOTE` | Abierto — un admin de plataforma debe habilitar la capability |
| P2-01 | Imagen de catálogo | Subir imagen, marcar “publicar” y “principal” en una sola llamada | 409 `CATALOG_IMAGE_NOT_PUBLISHED` | Aceptar ambas en la misma operación | P2 | smoke | Abierto (workaround: publicar y luego marcar principal) |
| P2-02 | Buzón local | Ver correos | Solo existe CLI, no interfaz web | Bandeja web local opcional | P2 | quickstart §6 | Abierto |
| P3-01 | Compras | Buscar carrito/orden | No existe | Fuera del alcance del MVP | P3 | roadmap | Backlog |

## 13. Limitaciones

- Correo: provider `fake` con buzón en disco; Mailtrap no se usa en local.
- Pagos: `FakePaymentProvider` local; no hay Stripe/Mercado Pago/CFDI.
- Almacenamiento de imágenes local (sin replicación ni lifecycle); para producción corresponde un
  object store gestionado reutilizando el mismo puerto.
- WhatsApp/campañas: se conservan; no se envía ningún mensaje real.
- IA avanzada sigue diferida.
- Sin Caddy/TLS en la verificación local (puertos directos, entorno de demostración local).
- La suite PostgreSQL termina con exit 1 por logs de teardown de Prisma; no hay pruebas fallidas.

## 14. Comandos y exit codes

| Comando | Exit |
| --- | --- |
| `scripts/local/saas-local.sh migrate` | 0 |
| `scripts/local/saas-local.sh seed` (x2, idempotente) | 0 |
| `scripts/local/saas-local.sh smoke` | 0 (55/55) |
| `scripts/local/saas-local.sh onboarding` | 0 (31/31) |
| `WEB_URL=http://127.0.0.1:3100 scripts/local/saas-local.sh browser` | 0 (101/101) |
| `cd backend && npm test` | 0 |
| `cd backend && npm run test:postgres` | 1 (solo logs de teardown; 0 fallos) |
| `cd frontend && npm test` | 0 |
| `cd backend && npm run typecheck && npm run typecheck:test && npm run lint && npm run build` | 0 |
| `cd frontend && npm run typecheck && npm run build` | 0 |
| `docker compose -f docker-compose.saas-local.yml config --quiet` | 0 |

## 15. Estado final del entorno

API, frontend dev (:3000), build de aceptación (:3100) y PostgreSQL quedan ejecutándose y
saludables al cierre de la sesión. `scripts/local/saas-local.sh status` informa `api health: ok` y
`web health: ok`. Si el entorno se reinicia, el comando exacto de arranque es:

```bash
scripts/local/saas-local.sh start
```

## 16. Veredictos

| Veredicto | Estado | Nota |
| --- | --- | --- |
| A. Entorno local reproducible | **APPROVED** | Scripts idempotentes + Compose validado |
| B. Runtime y migraciones | **APPROVED** | Node 24.24.0; 111 migraciones; fresh verificado |
| C. Estabilidad y persistencia | **APPROVED** | Reinicios de API y PostgreSQL conservan datos; poller corregido |
| D. Registro, contratación y onboarding | **APPROVED** | 31/31 HTTP; activación de propietario corregida |
| E. Administración central | **APPROVED** | Todas las vistas `/platform/*` en navegador |
| F. Workspace SaaS | **APPROVED** | Acceso del propietario, autoselección y módulos tenant-aware |
| G. Inventario | **APPROVED** | Flujo completo por movimientos; sin SQL para balances |
| H. Catálogo comercial | **APPROVED** | Publicación, imagen, escaparate, disponibilidad y revocación |
| I. Seguridad y aislamiento | **APPROVED** | Alfa/Beta, lector, suscripción, suspensión, replay |
| J. Validación visual | **APPROVED** | Navegador real; desktop y mobile; 101/101 |
| K. Regresión integral | **APPROVED** | 2704 backend · 1218 PostgreSQL · 723 frontend |
| L. MVP local disponible para pruebas de usuario | **APPROVED WITH EXPLICIT CONDITIONS** | Condición: habilitar módulos de inventario/catálogo para empresas nuevas (P1-01) |
| M. Autorización productiva | **CHANGES REQUIRED** | Fuera del alcance de Phase 7: faltan proveedor real de pagos, object storage gestionado, TLS/proxy, correo real, gestión de secretos y revisión productiva |

Phase 7 se considera completa para el alcance local del MVP. Las próximas adecuaciones deben surgir
de pruebas reales de usuario, no de ampliaciones arquitectónicas anticipadas.
