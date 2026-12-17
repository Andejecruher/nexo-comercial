# Phase 7.3 — Local MVP & Developer Setup Stabilization

Fecha: 2026-12-16 · Rama `develop` · Sin commit, push, merge, rebase, reset ni despliegue.
Entorno: Node.js 24.24.0, pnpm 12.28.0 (Corepack), Prisma 5.22.0, PostgreSQL 16
(`postgres:16-alpine`), Docker 29.10.2 / Compose v5.8.1.
Sin proveedores reales, pagos reales, correos reales, mensajes reales ni secretos reales.

## 1. Alcance y resultado

Phase 7.3 cierra las condiciones de 7.1 y 7.2 que impedían una instalación local reproducible:
el teardown de la suite PostgreSQL (exit code 1), la verificación de los seeders sobre una base
nueva y la ejecución real del stack con Docker Compose. No se agregaron módulos ni se retomó la
infraestructura avanzada de IA. La autorización comercial productiva permanece bloqueada.

Veredicto global: **APPROVED**. La regresión, el teardown de PostgreSQL, los seeders, la
instalación real con Compose y la política inicial del `Owner` quedaron verificados. Un cliente
nuevo puede contratar un plan, pagar en el simulador, activar a su propietario y operar los
módulos contratados sin intervención del SUPER_ADMIN, mientras los módulos no contratados y las
operaciones restringidas siguen denegados. La autorización comercial productiva sigue bloqueada.

## 2. Recuperación de contexto

Se revisaron `AGENTS.md`, el protocolo SDD y de memoria, `git status`/`git diff`, y los documentos
`PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md`, `PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md`,
`PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md`, `DATABASE_SEEDING_GUIDE.md`,
`DEMO_ENVIRONMENT_GUIDE.md`, `DEMO_USERS_AND_PERMISSIONS_MATRIX.md`, `LOCAL_QUICKSTART.md`,
`SAAS_LOCAL_PRODUCT_BACKLOG.md`, la configuración Compose, el `Makefile`, los scripts de
`package.json` y `backend/prisma/seed/index.ts`. Los nombres efectivos coinciden con los
documentados; no se repitió la auditoría general.

## 3. Teardown de PostgreSQL (corregido)

**Causa raíz reproducible.** La suite integral terminaba con exit code 1 y diez mensajes
`Cannot log after tests are done` de Prisma. El teardown global cierra la base desechable con
`pg_terminate_backend` + `DROP DATABASE … WITH (FORCE)`; dos suites
(`billing.postgres.test.ts` y `platform-admin.postgres.test.ts`) dejaban sus pools de
`PrismaService` conectados. PostgreSQL terminaba esas conexiones (`FATAL E57P01`) y Prisma las
registraba después del cierre de Jest. No era una aserción fallida ni un timeout.

**Evidencia antes/después** (solo esas dos suites, para aislar la causa):

| Ejecución | Suites | Mensajes de teardown | Exit |
| --- | --- | --- | --- |
| Antes | 2/2 aprobadas | 10 | **1** |
| Después de desconectar en `afterAll` | 2/2 aprobadas | 0 | **0** |

La corrección es el lifecycle correcto: cada suite libera su pool al terminar. No se usó
`forceExit`, no se silenciaron logs globalmente y no se ampliaron timeouts.

## 4. Política inicial del Owner (implementada)

El `Owner` real recibe hoy solo `tenant.workspace.read`
(`ensureTenantOwnerAccess` en `backend/src/repositories/tenant-membership.repository.ts`). El
seeder demo, en cambio, asigna al rol `owner` todos los permisos tenant operativos salvo
`tenant.messaging.send` y `tenant.campaigns.execute` (`backend/prisma/seed/dataset.ts`). Esa es
la incoherencia entre aprovisionamiento real y seeders.

Catálogo existente evaluado (no se inventaron permisos):

| Área | Permisos tenant existentes |
| --- | --- |
| Workspace | `tenant.workspace.read` |
| CRM | `tenant.crm.read`, `tenant.crm.write` |
| Tickets | `tenant.tickets.read`, `tenant.tickets.manage` |
| Conversaciones | `tenant.messaging.read`, `tenant.conversations.manage` (sin `tenant.messaging.send`) |
| Campañas y plantillas | `tenant.campaigns.read`, `tenant.campaigns.manage` (sin `tenant.campaigns.execute`), `tenant.templates.read`, `tenant.templates.manage` |
| Inventario | `tenant.inventory.read`, `tenant.inventory.products.manage`, `tenant.inventory.warehouses.manage`, `tenant.inventory.movements.manage` |
| Catálogo | `tenant.catalog.read`, `tenant.catalog.manage`, `tenant.catalog.publish` |
| Configuración, branding, usuarios, membresías, roles tenant, departamentos, notificaciones, suscripción | **No existe permiso tenant**: se administran por rutas de plataforma `SUPER_ADMIN` |

**Estado: aprobado e implementado.** El propietario aprobó la política y se implementó como
`TENANT_OWNER_PERMISSION_SLUGS` (`tenant-owner-v1`) en
`backend/src/repositories/tenant-membership.repository.ts`. Es una allowlist explícita de 18
permisos existentes, construida con las constantes efectivas del repositorio; no se deriva de
todos los permisos con prefijo `tenant.`. Se aplica en:

- aprovisionamiento real por checkout (`createProvisionedTenant`),
- creación de empresas por administración (`createProvisionedTenant`),
- activación de la invitación del propietario (`acceptInvitation` reconcilia la política al pasar
  la membresía a activa),
- seeders centralizados de Phase 7.2 (`dataset.ts` importa la misma allowlist).

El backfill histórico conserva su concesión mínima (`tenant.workspace.read`): no amplía
propietarios existentes sin una decisión administrativa explícita. La función solo agrega filas;
no borra roles ni permisos personalizados. La suite correspondiente verifica que un plan sin
`inventory`/`catalog` siga bloqueado aunque el Owner tenga el permiso RBAC, y el recorrido real
confirma que `tenant.messaging.send` y `tenant.campaigns.execute` continúan denegados.

## 5. Aprovisionamiento comercial integrado

Recorrido real sobre la base nueva, sin seeders que oculten el flujo:

1. `GET /public/billing/plans` elige el plan publicado Profesional y su precio mensual.
2. `POST /public/billing/checkouts` registra la empresa con clave de idempotencia; el replay
   devuelve el mismo checkout y un payload alterado se rechaza (400/409).
3. `POST …/fake-payment` con `rejected` no crea tenant ni habilita módulos.
4. El pago `approved` aprovisiona exactamente un tenant, su branding, el Owner, la invitación,
   la suscripción, las capabilities y la factura; el replay no duplica nada.
5. La invitación se captura en el buzón local, se valida el token, se activa la cuenta y se inicia
   sesión. El token es de un solo uso.
6. El Owner resuelve el contexto del workspace, ve la suscripción activa y los módulos CRM,
   tickets, conversaciones, notificaciones, campañas y plantillas.
7. Las capabilities `crm`, `inventory` y `catalog` del plan quedan proyectadas en filas del tenant.
8. La suspensión administrativa desde plataforma deniega el contexto; la reactivación lo restaura.

Evidencia: `saas-local.sh onboarding` → **45/45** (33 originales + 12 de la política Owner: módulos
contratados operables por el propietario, publicación real del escaparate y denegación de envío
saliente y ejecución de campañas). Los casos negativos adicionales están cubiertos
por `entitlement-provisioning.postgres.test.ts` (16 pruebas): un plan sin `inventory`/`catalog`
no concede acceso, pago pendiente o rechazado no habilita, replay y concurrencia no duplican,
una suspensión administrativa sobrevive a una renovación, un cambio de plan solo altera filas de
origen `plan`, una suscripción vencida deniega aunque quede la fila, y un gate global apagado
prevalece sobre una fila habilitada.

**Defecto adicional encontrado y corregido.** Tras un checkout aprobado, la empresa quedaba en
estado `pending`: el contexto era de onboarding y los módulos respondían 403
`TENANT_CONTEXT_REQUIRED` hasta que un SUPER_ADMIN activara la empresa. `activateCheckout` ahora
deja el tenant `active` dentro de la misma transacción del pago aprobado y encola la invalidación
de autorización (`tenant.status_changed`). El acceso sigue requiriendo que el propietario active
su membresía, y una suspensión administrativa posterior prevalece.

El smoke HTTP **73/73** opera inventario y catálogo con los usuarios demo autorizados y verifica
que un lector no puede publicar (RBAC). El recorrido de onboarding también comprueba que el
propietario nuevo, sin concesión de plataforma, crea un producto de inventario, configura y activa
el catálogo, fija un precio, publica un ítem y obtiene el escaparate público 200; el envío saliente
y la ejecución de campañas responden 403. Los gates externos permanecen apagados (`TENANT_OUTBOUND_MESSAGING_ENABLED=false`,
`TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`, `TENANT_WORKFLOW_EXECUTION_ENABLED=false`,
`EXTERNAL_EFFECTS_ENABLED=false`).

## 6. Instalación desde cero con Docker Compose

Se ejecutó el stack real del repositorio (`docker-compose.saas-local.yml`) en un proyecto Compose
aislado, `nexo-comercial-saas-local`, con volúmenes propios y puertos independientes del entorno
local existente (PostgreSQL `127.0.0.1:5433`, API 8000, frontend 3000). No se reutilizaron ni
eliminaron volúmenes de otros entornos. Runtime alineado con el aprobado: Node 24.24.0,
`postgres:16-alpine`, Docker 29.10.2 / Compose v5.8.1.

| Paso ejecutado | Exit | Resultado |
| --- | --- | --- |
| `up -d --build postgres` | 0 | PostgreSQL 16 healthy en 5433 |
| Marca de la base (`COMMENT ON DATABASE … 'nexo:seed:local:v1'`) | 0 | Aplicada tras esperar el health check |
| `run --rm migrator` | 0 | 112 migraciones aplicadas |
| `--profile tools run --rm seeder` (`db:seed:all`) | 0 | Dataset demo completo |
| `--profile tools run --rm seeder pnpm db:seed:verify` | 0 | Verificador en verde |
| `up -d --build api frontend` | 0 | API healthy; frontend sirviendo |
| `GET /ready` + `GET /login` | 0 | `{"status":"ok","checks":{"postgres":"ok"}}` · HTTP 200 |
| Login | 0 | Cubierto por el smoke (4 cuentas demo) |
| `saas-local.sh smoke` | 0 | **73/73** |
| `restart postgres api` | 0 | API `ready` tras 6 s |

Persistencia tras el reinicio (mismos valores antes y después):
`tenants=4 · users=15 · catalog_items=61 · catalog_images=61 · inventory_movements=307 ·
catalog_image_files=61`. Los conteos superan al dataset base porque el smoke crea publicaciones y
movimientos; lo relevante es que no cambiaron con el reinicio.

Al finalizar se detuvo el proyecto (`docker compose stop`, no `down -v`): los volúmenes
`nexo-comercial-saas-local_*` se conservan. El entorno local del host se restauró después.

**Nota de procedimiento:** la marca de la base debe ejecutarse con PostgreSQL ya healthy
(`up -d --wait postgres`, como indica `LOCAL_QUICKSTART.md`). En el primer intento se ejecutó
`psql` antes de que el socket estuviera listo y falló; migrador y seeder dependen del health check,
así que la corrección fue esperar y repetir la marca.

## 7. Experiencia del desarrollador

Se agregó un comando raíz no destructivo:

```bash
pnpm saas:doctor   # requisitos, archivos de entorno y variables (sin imprimir valores)
pnpm saas:setup    # doctor, migraciones, seed, verificación e información
pnpm saas:start    # API y frontend locales
pnpm saas:status
pnpm saas:stop
pnpm dev:setup     # alias de saas:setup
```

`scripts/local/saas-local.sh` incorpora `doctor`, `info`, y un fallback de solo lectura para los
nombres históricos `NEXO_LOCAL_FIXTURE_*` de `.env.saas-dev`. `setup` no reescribe contraseñas ni
configuraciones existentes. `.env.example` no es legible por la política de permisos de este
entorno de agente: el perfil local se documenta en `env.saas-local.example`, sin configuraciones
contradictorias. `README.md` y `LOCAL_QUICKSTART.md` se actualizaron con los comandos ejecutados.

## 8. Verificación de seeders sobre base nueva

Base dedicada `nexo_seed_phase73` (marcada `nexo:seed:local:v1`, imágenes aisladas en
`/tmp/opencode/nexo-phase73-images`), PostgreSQL 16 del contenedor de desarrollo.

| Paso | Resultado |
| --- | --- |
| Migraciones fresh | 112 aplicadas (última `00000000000111_tenant_capability_source`), exit 0 |
| Primera ejecución `db:seed:all` | exit 0, 9.198 s |
| Segunda ejecución `db:seed:all` | exit 0, 339 ms, **25 módulos con `created=0`** |
| `db:seed:verify` | exit 0 |
| Dataset | 4 empresas, 15 cuentas `@demo.example.test`, 300 movimientos, 200 balances, 60 publicaciones, 60 imágenes (60 archivos en disco) |
| Identidades | IDs y slugs de tenants idénticos antes/después (diff vacío) |
| Contraseñas | Hash de la cuenta `owner.alfa` idéntico antes/después del replay |
| Ediciones manuales | Renombre de usuario y despublicación de catálogo preservados; el verificador detectó primero una edición incoherente (imagen publicada en ítem despublicado) y volvió a exit 0 al corregirla |
| Aislamiento | Verificado por `database-seeding.postgres.test.ts` y por la suite integral |
| Efectos externos | `ai_runs=0`, `campaign_executions=0`, `outbox_events=0`, `realtime_outbox=0`, `provider_credentials=0` |

## 9. Regresión final

Ejecutada en secuencia el 2026-12-16 sobre Node 24.24.0, pnpm 12.28.0, Prisma 5.22.0 y
PostgreSQL 16. Resultados frescos de esta sesión, no históricos.

| Check | Comando | Exit | Resultado |
| --- | --- | --- | --- |
| Prisma validate / generate | `cd backend && npx prisma validate && npx prisma generate` | 0 | Schema válido; Prisma Client 5.22.0 |
| Migraciones fresh | `npx prisma migrate deploy` sobre `nexo_seed_phase73` | 0 | **112** migraciones (última `111_tenant_capability_source`) |
| Backend typecheck | `npm run typecheck` | 0 | Sin errores |
| Backend test typecheck | `npm run typecheck:test` | 0 | Sin errores |
| Backend lint | `npm run lint` | 0 | 0 errores, 62 warnings preexistentes |
| Backend build | `npm run build` | 0 | OK |
| Backend suite | `npm test` | 0 | **255 suites / 2707 passed / 3 skipped** (incluye la política Owner) |
| PostgreSQL suite | `npm run test:postgres` | **0** | **106/106 suites / 1240 passed / 1 skipped**, 551.748 s, sin mensajes de teardown |
| Frontend typecheck | `cd frontend && npm run typecheck` | 0 | Sin errores |
| Frontend lint | `npm run lint` | **1** | 192 problemas (190 errores, 2 warnings), todos `prettier/prettier` en 12 archivos preexistentes de otras fases; ningún archivo de esta fase |
| Frontend structure | `npm run test:structure` | 0 | **4/4** |
| Frontend suite | `npm test` | 0 | **125 archivos / 723 passed**, 23.78 s |
| Frontend build | `npm run build` | 0 | OK (Next 16.2.3) |
| Smoke HTTP | `saas-local.sh smoke` | 0 | **73/73** |
| Onboarding | `saas-local.sh onboarding` | 0 | **45/45** (33 + 12 de la política Owner) |
| Navegador real desktop y mobile | `WEB_URL=http://127.0.0.1:3100 saas-local.sh browser` | 0 | **113/113**, sin overflow, errores de consola ni requests fallidos |
| Compose con el código final | `docker compose up -d api` + smoke | 0 | API healthy; **73/73** sobre el stack Compose existente |
| Idempotencia del seeding | segunda ejecución de `db:seed:all` | 0 | 25 módulos `created=0`, 339 ms |
| Instalación Compose | §6 | 0 | Stack completo aislado, smoke 73/73 y persistencia tras reinicio |

El exit 1 del lint de frontend es la misma condición preexistente registrada en Phase 7 y 7.2:
errores de formato Prettier en archivos ajenos a este checkpoint. No se corrigieron en masa para
no sobrescribir cambios de otros agentes. El único cambio de frontend de esta fase es de
documentación.

La suite PostgreSQL pasó de exit 1 a **exit 0** por la corrección del §3, sin `forceExit` ni
timeouts ampliados.

## 10. Entregables

Creados:

- `docs/saas/PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md` (este informe).
- `backend/src/__tests__/unit/tenant-owner-permission-policy.test.ts`.

Actualizados:

- `docs/saas/LOCAL_QUICKSTART.md`, `README.md`.
- `docs/saas/SAAS_LOCAL_MVP_ROADMAP.md`, `docs/saas/SAAS_LOCAL_ACCEPTANCE_CHECKLIST.md`,
  `docs/saas/SAAS_LOCAL_PRODUCT_BACKLOG.md`.
- `docs/saas/DATABASE_SEEDING_GUIDE.md`, `docs/saas/DEMO_USERS_AND_PERMISSIONS_MATRIX.md`,
  `docs/saas/PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md`,
  `backend/prisma/docs/SEEDING_GUIDE.md`.
- `odd/acceptance-report.md`, `odd/tasks/multi-tenancy-phase-2.md`.
- `package.json` (comandos raíz) y `scripts/local/saas-local.sh` (`doctor`, `info`, fallback de
  contraseñas locales).
- Owner policy: `backend/src/repositories/tenant-membership.repository.ts`,
  `backend/src/repositories/user.repository.ts`,
  `backend/src/services/billing/checkout.service.ts`,
  `backend/src/services/tenants/tenant-owner-membership-backfill.ts`,
  `backend/prisma/seed/dataset.ts`.
- Pruebas ajustadas a la política: `entitlement-provisioning`, `tenant-context`, `tenant-crm-http`,
  `tenant-campaigns-http`, `tenant-tickets-http`, `tenant-notifications-http`,
  `tenant-messaging-http`, `tenant-templates-http`, `tenant-membership`,
  `user-repository-activation`, `billing` y `platform-admin` (estas dos últimas también por el
  teardown).
- `scripts/local/saas-onboarding.mjs` (12 comprobaciones nuevas del recorrido Owner).
- Engram: decisiones de la fase registradas al cierre. CodeGraph: sincronizado con la CLI local.

`.env.example` no se pudo editar: su lectura está rechazada por la política de permisos de este
entorno. `env.saas-local.example` es la fuente documentada del perfil local.

## 11. Veredictos

| Veredicto | Estado |
| --- | --- |
| A. Contexto y baseline de 7.1/7.2 | Aprobado |
| B. Política inicial del Owner | **Aprobado e implementado** (`tenant-owner-v1`) |
| C. Aprovisionamiento comercial integrado | Aprobado (el Owner opera los módulos contratados sin intervención administrativa) |
| D. Teardown de PostgreSQL | **Aprobado**: suite integral exit 0 |
| E. Instalación desde cero con Compose | Aprobado |
| F. Seeders deterministas e idempotentes | Aprobado |
| G. Experiencia del desarrollador | Aprobado |
| H. Regresión final | Aprobado con condiciones (lint frontend preexistente) |
| I. Autorización comercial productiva | **Bloqueada** |
