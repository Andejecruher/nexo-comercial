# Phase 7.2 — Database Seeding & Developer Experience

Fecha: 2026-12-16 · Rama `develop` · Sin commit, push, merge, rebase, reset ni despliegue.
Entorno: Node.js 24.24.0, pnpm 12.28.0 (Corepack), Prisma 5.22.0, PostgreSQL 16
(`postgres:16-alpine`) en un contenedor desechable `nexo-phase72-local-postgres` (`127.0.0.1:55472`).

## 1. Resultado

Existe un único entrypoint de seeding con perfiles explícitos, una política de destino que
rechaza producción y bases no autorizadas antes de conectar, un dataset SaaS determinista e
idempotente de cuatro empresas, y un verificador de solo lectura. El flujo anterior se retiró de
las rutas ejecutables: el bootstrap que reescribía contraseñas y estados ya no existe.

Veredicto global: **APPROVED WITH EXPLICIT CONDITIONS** (§7). La autorización comercial
productiva permanece bloqueada (N).

## 2. Cambios principales

- `backend/prisma/seed/index.ts`: CLI cerrada (`core`, `demo`, `scenarios`, `test`, `all`,
  `verify`, `status`). Un argumento desconocido falla; ya no cae en `core`.
- `policy.ts`: autorización de destino (loopback literal, nombre de base dedicado,
  `NEXO_SEED_DATABASE`, marca del propietario `nexo:seed:local:v1`, opt-ins `NEXO_SEED_ALLOW_CORE`
  y `NEXO_SEED_ALLOW_DEMO`, gates de proveedores apagados).
- `dataset.ts`: namespace `nexo-seed-72`, IDs deterministas y roles derivados del catálogo real de
  permisos (`PERMISSIONS`). Ningún rol tenant recibe `tenant.messaging.send`,
  `tenant.campaigns.execute` ni roles globales.
- `accounts.ts`, `billing.ts`, `workspace.ts`: empresas, membresías, planes, suscripciones,
  CRM, departamentos, conversaciones, mensajes, tickets, notificaciones, campañas y plantillas.
- `inventory.ts`: 100 productos, 150 variantes, 6 almacenes, 18 ubicaciones y 300 movimientos.
  Todo movimiento pasa por `InventoryService` (idempotencia, locks, saldos y auditoría).
- `catalog.ts`: 60 publicaciones y 60 imágenes locales procesadas por `processCatalogImage` y
  escritas con el adaptador local; ninguna URL externa.
- `verify.ts`: verificador de solo lectura que falla con inconsistencias.
- `core/{neighborhoods,departments}.seed.ts`: dejaron de sobrescribir filas existentes.
  Los excepcionales demo de departamentos ya no se siembran en `core`.
- `core/{roles,permissions,role-permissions}.seed.ts`: insertan lo faltante, sin reescribir ediciones.
- `scripts/local/saas-local.sh`: `setup`, `seed [perfil]`, `verify`, `seed-status`, sin secretos
  hardcodeados en el flujo y con gates locales cerrados.
- `docker-compose.saas-local.yml`: seeder con `db:seed:all`, opt-ins por entorno y red del
  PostgreSQL dedicado para que el destino efectivo sea loopback.
- `Makefile`: `dev-db-seed` usa el asistente local; los objetivos GCP de seed y reset-seed se
  niegan explícitamente en lugar de ejecutar comandos retirados.
- `backend/scripts/prod-migrate.sh`: también rechaza argumentos `db:seed`.
- Corregido `frontend/components/workspace/tenant-{conversations,notifications}-view.tsx`:
  selectores de zustand que devolvían un objeto nuevo por render causaban un bucle de updates.
  Lo detectó el smoke de navegador; se usa `useShallow`.

## 3. Dataset efectivo (verificado)

| Empresa | Estado | Suscripción | Capacidades efectivas | CRM / conversaciones / tickets / campañas / plantillas | Inventario / catálogo |
| --- | --- | --- | --- | --- | --- |
| Nexo Demo Alfa | activa | Profesional, activa, 2 facturas (inicial + renovación simulada) | operativas | 80 / 32 / 20 / 5 / 6 | 50 productos / 30 publicaciones |
| Nexo Demo Beta | activa | Empresarial, activa, baja programada; `messaging_inbound` administrativo apagado | operativas salvo inbound | 70 / 30 / 18 / 5 / 6 | 50 / 30 |
| Nexo Demo Gamma | activa | Básico vencida; checkout rechazado sin tenant | ninguna | 30 / 10 / 7 / 1 / 2 | — |
| Nexo Demo Delta | suspendida | Básico vigente | ninguna por estado del tenant | 20 / 8 / 5 / 1 / 1 | — |

Totales: 200 clientes, 80 conversaciones, 600 mensajes, 50 tickets, 12 campañas, 15 plantillas,
3 planes (499 / 1499 / 4999 MXN), 14 cuentas de workspace más el SUPER_ADMIN configurado.
Los usuarios dual, restringido y suspendido viven en Alfa/Beta. Todos los correos terminan en
`@demo.example.test`.

Campañas y plantillas son registros locales: no hay ejecuciones autorizadas, ni outbox de envío,
ni aprobaciones de Meta. Las líneas demo están inactivas, sin tokens ni secretos, con WABA
sintética y propiedad explícita. Los mensajes salientes históricos no declaran entregas.

## 4. Protección, determinismo y recuperación

- Producción: rechazada por `authorizeSeed` antes de abrir conexión.
- Destino remoto, nombre distinto de `NEXO_SEED_DATABASE`, base sin marca u opt-in faltante:
  rechazados (prueba PostgreSQL dedicada, `database-seeding.postgres.test.ts`).
- Repeticiones posteriores a la primera ejecución completa: `created=0`; identidades, hashes,
  membresías, suscripciones, movimientos, facturas, imágenes y publicaciones se preservan
  (snapshot SHA-256 en la prueba). Si se agrega un módulo nuevo, la siguiente ejecución crea solo
  ese módulo y las posteriores vuelven a `created=0` (observado con las políticas de presupuesto).
- Cambios manuales: se despublicó un ítem, se editó un usuario y se registró un movimiento; dos
  replays con contraseñas de entorno distintas los conservaron.
- Fallo parcial: una ejecución demo con almacenamiento de imágenes inválido falló después de crear
  movimientos; el siguiente replay completó el catálogo y `db:seed:verify` aprobó.
- Ejecuciones concurrentes de `all` y `demo`: serializadas por advisory lock de base; sin duplicados.
- Beta histórica vencida: si `nexo-demo-beta` ya existe, se conserva intacta y el fixture activo usa
  `nexo-demo-beta-local`; si ambos slugs existen, el seeder aborta.
- Aislamiento comprobado: contexto Beta no lee un contacto de Alfa (404), un miembro dual puede
  escribir en Alfa y no en Beta (403), Gamma no accede a CRM (403), Delta no selecciona contexto.
- Sin efectos externos: `fetch` espiado y sin llamadas; cero `OutboxEvent` de envío, ejecuciones
  de campaña, effects activos, runs IA pendientes, workflows, jobs pendientes y credenciales de
  proveedor. La reconciliación de Phase 7.1 sí genera su invalidación interna de autorización.

## 5. Comandos y evidencia

Destino de la evidencia: `nexo_seed_phase72` (dedicada), imágenes en `/tmp/opencode/nexo-phase72-images`.

| Paso | Comando | Resultado real |
| --- | --- | --- |
| Validación | `prisma validate` | schema válido, exit 0 |
| Generación | `prisma generate` | Prisma Client 5.22.0, exit 0 |
| Migraciones fresh | `prisma migrate deploy` | 112 migraciones aplicadas (última `111_tenant_capability_source`), exit 0 |
| Seed core | `pnpm db:seed:core` | catálogos insertados una vez; replay `created=0` |
| Seed demo | `pnpm db:seed:demo` | 2 tenants operativos, inventario y catálogo completos |
| Seed scenarios | `pnpm db:seed:scenarios` | Gamma y Delta |
| Seed all | `pnpm db:seed:all` | `core → demo → scenarios`, exit 0 |
| Verificación | `pnpm db:seed:verify` | exit 0; falla ante inconsistencias |
| Estado | `pnpm db:seed:status` | conteos por empresa, solo lectura |
| Prueba enfocada | `test:postgres --runTestsByPath …/database-seeding.postgres.test.ts` | 2/2 passed, 21.385 s |
| Smoke HTTP | `node scripts/local/saas-smoke.mjs` | 73/73 |
| Onboarding | `node scripts/local/saas-onboarding.mjs` | 33/33 |
| Navegador | `node scripts/local/browser-smoke.mjs` | 113/113, sin overflow, errores de consola ni requests fallidos |

## 6. Regresión integral

| Check | Exit | Resultado |
| --- | --- | --- |
| Prisma validate / generate | 0 | OK |
| Fresh migrations | 0 | 112 aplicadas |
| Backend typecheck / test typecheck | 0 | OK |
| Backend lint | 0 | 0 errores (62 warnings preexistentes) |
| Backend build | 0 | OK |
| Suite backend | 0 | 254 suites, **2704 passed**, 3 skipped |
| Suite PostgreSQL | 1 | **106/106 suites, 1238 passed, 1 skipped**; exit 1 solo por logs de teardown (ver §6.1) |
| Seed typecheck (`prisma/seed/tsconfig.json`) | 0 | OK |
| Frontend typecheck / structure / tests / build | 0 | **723 passed**, 4/4 estructura |
| Frontend lint | 1 | Errores de formato prettier preexistentes en archivos de otras fases; los archivos modificados en esta fase pasan ESLint |
| Smoke HTTP / onboarding / navegador | 0 | 73/73 · 33/33 · 113/113 |
| Idempotencia | 0 | segunda y tercera ejecución sin altas |

### 6.1 Suite PostgreSQL

Ejecución final: **106/106 suites, 1238 passed, 1 skipped**, 529 s. Incluye
`database-seeding.postgres.test.ts` (2/2). El exit code 1 proviene únicamente de diez mensajes
`Cannot log after tests are done` emitidos por el teardown de Prisma después de completarse todas
las suites; no hubo ninguna assertion fallida ni suite fallida. Es la misma causa registrada en la
aceptación de Phase 7 y no se ocultó ni se ampliaron timeouts.

## 7. Veredictos

| Área | Veredicto | Condición / evidencia |
| --- | --- | --- |
| A. Auditoría y consolidación | APPROVED WITH EXPLICIT CONDITIONS | `DATABASE_SEEDERS_AUDIT.md`. Los seeds dev antiguos no rastreados se conservan sin consumidores; `superadmin.seed.ts` se eliminó tras comprobar ausencia de consumidores. |
| B. Catálogos indispensables | APPROVED | `core` usa las fuentes de verdad actuales, preserva IDs y no sobrescribe. |
| C. Inicialización demo | APPROVED | 4 empresas con relaciones completas y verificador en verde. |
| D. Seguridad y protección | APPROVED | Producción, remoto, base sin marca y opt-ins faltantes rechazados. |
| E. Usuarios, roles y permisos | APPROVED WITH EXPLICIT CONDITIONS | Permisos reales por tenant y matriz documentada. La consulta de plantillas requiere Meta (no disponible) y la política de rol inicial del Owner sigue pendiente de aprobación. |
| F. Aislamiento multi-tenant | APPROVED | Recursos cruzados 404/403; consultas de ownership en el verificador. |
| G. Suscripciones y aprovisionamiento | APPROVED WITH EXPLICIT CONDITIONS | Se reutiliza la reconciliación de Phase 7.1. Los planes se crean como snapshot porque la API de plataforma no expone precios/entitlements al seeder. |
| H. CRM, conversaciones y tickets | APPROVED | 200/80/600/50 con ownership coherente. |
| I. Inventario y catálogo | APPROVED | Movimientos por servicio; balances == historial; disponibilidad pública derivada. |
| J. Idempotencia y recuperación | APPROVED | Replay, concurrencia, fallo parcial y preservación probados. |
| K. Experiencia del desarrollador | APPROVED WITH EXPLICIT CONDITIONS | `LOCAL_QUICKSTART.md` y guías. `.env.example` no pudo editarse por permisos del entorno (se usó `env.saas-local.example`); la ruta Compose del seeder se validó con `docker compose config` pero no se ejecutó de punta a punta. |
| L. Regresión integral | APPROVED WITH EXPLICIT CONDITIONS | Todo verde salvo el exit 1 de teardown PostgreSQL y el lint frontend preexistente. |
| M. Aceptación funcional local | APPROVED WITH EXPLICIT CONDITIONS | Smoke real de navegador. Las plantillas no se consultan contra Meta. |
| N. Autorización comercial productiva | BLOCKED BY INSUFFICIENT EVIDENCE | Debe permanecer bloqueada. |

## 8. Entregables

Creados: `DATABASE_SEEDERS_AUDIT.md`, `DATABASE_SEEDING_GUIDE.md`,
`DEMO_ENVIRONMENT_GUIDE.md`, `DEMO_USERS_AND_PERMISSIONS_MATRIX.md`, este documento.
Actualizados: `LOCAL_QUICKSTART.md`, `SAAS_LOCAL_MVP_ROADMAP.md`,
`SAAS_LOCAL_ACCEPTANCE_CHECKLIST.md`, `SAAS_LOCAL_PRODUCT_BACKLOG.md`, `README.md`,
`odd/acceptance-report.md`, `odd/tasks/multi-tenancy-phase-2.md`,
`backend/prisma/docs/SEEDING_GUIDE.md`, `env.saas-local.example`.
`.env.example` fue rechazado por los permisos del entorno: no se pudo actualizar.
CodeGraph se sincronizó (`codegraph sync -q`). Engram se actualizó al cierre.
