# Phase 2.9C–G Acceptance — SaaS Workspace Functional Integration

**Fecha:** 2026-12-15 · **Rama:** `develop` (sin commit/push) · **Alcance:** integración funcional del workspace tenant con las APIs privadas `/api/v1/tenant/*`, entorno local aislado y verificación real extremo a extremo.

## Veredicto

**Aceptado para el checkpoint de integración.** Ya es posible iniciar la plataforma en local, autenticarse como SUPER_ADMIN y como propietario de tenant, navegar los módulos comerciales existentes apoyados en APIs tenant-aware y ejecutar las operaciones soportadas con persistencia real. Los módulos sin capacidad/permisos se muestran bloqueados con motivo; ningún envío de WhatsApp, pago ni proveedor real quedó habilitado.

## Hallazgo de partida (verificado)

Los clientes HTTP tenant-aware (`tenant-crm-api`, `tenant-tickets-api`, `tenant-campaigns-api`, `tenant-templates-api`, `tenant-notifications-api`, `tenant-bulk-api`) **existían pero ninguna pantalla los consumía**; todo el workspace seguía sobre APIs legacy de plataforma. No existía cliente de messaging tenant. El trabajo de esta fase fue cablear pantallas, no crear infraestructura paralela.

## Matriz pantalla → API

| Pantalla (`/admin/*`) | API antes | API privada ahora | Método clave | Permiso | Capability | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| `indicadores/atencion` | analytics legacy | agregados acotados por módulo | GET×5 (limit 1–20) | lectura por módulo | por módulo | ✅ integrada |
| `ciudadanos` (+`[id]`) | citizens legacy | `/tenant/crm/contacts` | GET/POST/PATCH, tags | `tenant.crm.read/write` | `crm` | ✅ integrada |
| `departamentos` | departments legacy | `/tenant/crm/departments` | GET/POST/PATCH/deactivate, availability | `tenant.crm.*` | `crm` | ✅ integrada |
| `etiquetas` | tags legacy | `/tenant/crm/tags` | GET/POST/PATCH/DELETE | `tenant.crm.*` | `crm` | ✅ integrada |
| `barrios` | neighborhoods legacy | `/tenant/crm/neighborhoods` | GET (catálogo compartido) | `tenant.crm.read` | `crm` | ✅ integrada (lectura) |
| `conversaciones`, `conversaciones/list` | conversations legacy | `/tenant/messaging/conversations` | GET list/detail/messages; POST read/status/assign/transfer/release/send(gate) | `tenant.messaging.read`, `tenant.conversations.manage`, `tenant.messaging.send` | `messagingRead` (+`messagingOutbound` para enviar) | ✅ integrada; envío bloqueado por gate |
| `tickets` (+`[id]`) | tickets legacy | `/tenant/tickets` | GET/POST/PATCH status, close, assign, transfer | `tenant.tickets.read/manage` | `tickets` | ✅ integrada |
| `notificaciones` | store/mock legacy | `/tenant/notifications` | GET, unread-count, read, read-all | `tenant.tickets.read/manage` | `tickets` | ✅ integrada |
| `campanas` (+`nueva`, `[id]`) | campaigns legacy | `/tenant/campaigns` | GET/POST, results, execute(gate), media | `tenant.campaigns.read/manage/execute` | `campaigns` | ✅ integrada sin envío real |
| `plantillas` | templates legacy | `/tenant/templates` | GET lines/list/analytics, POST, DELETE | `tenant.templates.read/manage` | `templates` | ✅ integrada (proveedor Meta responde error honesto sin credenciales) |
| `mensajes-masivos` | bulk legacy | `/tenant/bulk` (cliente existe) | — | — | — | ⏸ pantalla legacy no migrada; cliente listo para Phase 3 |
| `eventos`, `accesos/*`, `equipo`, `configuracion`, `ai/*` | legacy plataforma | sin equivalente tenant completo | — | — | — | ⏸ sin cambios; no se presentan como datos del tenant |
| `inventario`, `catalogo`, `documentos`, `cotizaciones`, `suscripcion` | no existen | sin backend (Phases 4–6) | — | — | — | ⏸ deshabilitadas con motivo (2.9B) |

## Entregado

### 2.9C — Acceso y onboarding (verificado, sin cambios de flujo)
Landing, registro de empresa, branding inicial, login, forgot/reset, activación e invitación continuan sobre `/auth/*` y `POST /public/tenants` existentes. El flujo de invitación del propietario no se modificó; la contraseña temporal sigue generándola el servidor. Planes/checkout permanecen marcados como pendientes de Phase 4; no se anuncia contratación comercial real.

### 2.9D — Dashboard y configuración
`TenantDashboardView` en `/admin/indicadores/atencion`: totales reales y acotados (CRM `meta.count` con limit 1, tickets `pagination.totalItems`, campañas `total`, notificaciones sin leer, conversaciones de la primera página etiquetadas como tales), estado por módulo según capability+permiso del usuario, accesos rápidos y branding de la empresa. Sin cifras inventadas ni estadísticas globales: cada tarjeta muestra `—` con el motivo cuando el módulo no está habilitado para ese usuario.

### 2.9E — CRM
`TenantCrmView` + detalle + catálogos (`tenant-crm-catalog-views.tsx`): listado con búsqueda y paginación por cursor, creación/edición, etiquetas (crear/editar/eliminar/asignar/quitar/bulk), departamentos (crear/editar/desactivar/horarios y excepciones en JSON/disponibilidad), barrios de solo lectura. La eliminación de contactos **no se habilita**: el botón muestra el motivo y el backend responde `409 CRM_DELETE_BLOCKED_DEPENDENCY` (verificado). Cliente extendido en `tenant-crm-api.ts` (get/update/tag-assign/bulk/departments) reutilizando `apiClient` y pasando `X-Tenant-ID` del contexto ya autorizado.

### 2.9F — Conversaciones, tickets y notificaciones
- `tenant-messaging-api.ts` (nuevo): list/get/messages/read/status/assign/transfer/release/send sobre `/tenant/messaging`. El envío solo se intenta con permiso `tenant.messaging.send` **y** capability `messagingOutbound`, y el gate operativo del servidor manda (403 verificado); la UI muestra el bloqueo, nunca éxito falso.
- Tickets: listado con filtros/paginación, creación, detalle con cambio de estado, cierre confirmado, asignación/desasignación, transferencia e historial de mensajes. Reabrir/eliminar quedan fuera (backend los bloquea).
- Notificaciones: listado paginado, contador de no leídas, marcar una/todas. Reutiliza el cliente existente.

### 2.9G — Campañas y plantillas
- Campañas: listado, creación con audiencia por contactos o importación CSV (archivo o pegado), confirmación de consentimiento obligatoria, línea y plantilla por ID de la empresa, detalle con conteos de destinatarios y tasas del endpoint `results`. `execute` requiere permiso propio + confirmación y su respuesta se muestra como autorizada/preparada, **nunca como enviada**.
- Plantillas: selector de línea autorizada, listado, creación mínima (nombre/idioma/categoría/cuerpo), analítica por plantilla y eliminación confirmada. Sin credenciales Meta locales, el listado de plantillas del proveedor devuelve error honesto (la pantalla no inventa datos).

### IA y workflows
Sin cambios: las pantallas existentes se conservan, no se habilitaron modelos ni agentes, y ningún gate externo se abrió.

### Cambio de tenant
`useTenantFetch` (`hooks/workspace/use-tenant-data.ts`) usa tenantId + generación del store como clave de cancelación: al cambiar de empresa aborta lo pendiente y descarta respuestas tardías aunque el fetch resuelva después (probado en test). `TenantModuleGate` exige contexto listo + capability + permiso de lectura para montar cada módulo; sin tenant, con capability apagada o sin permiso muestra el estado explícito correspondiente. La sidebar suma visibilidad tenant-aware y `requiredCapabilities` (la visibilidad nunca reemplaza la autorización backend).

## Backend: sin cambios de runtime

No se modificó código de runtime del backend. Único cambio backend: seeder local **`backend/prisma/seed/dev/tenant-workspace.seed.ts`** (+ registro opt-in en `seed/index.ts` detrás de `SEED_TENANT_WORKSPACE=1`, con guarda anti-producción). Idempotente por claves naturales (slug, email, tenant+teléfono…), verificado con doble ejecución. Crea 2 tenants sintéticos activos (`nexo-demo-alfa`, `nexo-demo-beta`), propietario con permisos comerciales explícitos (sin `messaging.send`), lector de solo lectura, capacidades habilitadas explícitamente (crm/tickets/campaigns/templates/messaging_read/inbound/media/realtime; **outbound y AI apagadas**), y datos mínimos: contactos, etiquetas, departamento con horario, conversación con mensajes, ticket asignado al propietario, notificación, línea demo y campaña en cola.

> Corrección aprendida al verificar: las notificaciones tenant solo son visibles si el ticket está asignado al destinatario (`ownedWhere` exige `ticket.assignedUserId = usuario`); el seeder asigna el ticket al propietario.

## Evidencia (ejecutada en esta sesión, Node local v24.22.3)

| Verificación | Resultado |
| --- | --- |
| Frontend typecheck (`tsc --noEmit`) | ✅ 0 errores |
| Frontend tests (`vitest run`) | ✅ **706/706** (693 base + 13 nuevos en `tests/workspace/`: cliente messaging, cliente CRM extendido, gate por estados, hook de cambio de tenant) |
| Frontend ESLint (archivos tocados) | ✅ limpio tras `--fix` acotado |
| Frontend build (`next build`) | ✅ exit 0, todas las rutas |
| Backend typecheck + seed tsconfig | ✅ 0 errores |
| Backend focalizado (`tenant-outbound-authorization`) | ✅ 14/14 |
| Migraciones sobre DB aislada `nexo_saas_local` | ✅ 108 aplicadas (`migrate deploy`) |
| Smoke HTTP frontend (`next start`) | ✅ 200 en `/`, `/login`, `/platform`, `/admin/*` cableadas; `/admin` 307 |

### Verificación funcional real (API, contra backend+PostgreSQL locales)

```
login SUPER_ADMIN → 200; GET /tenants → [nexo-demo-alfa, nexo-demo-beta]
login propietario Alfa → 200; GET /auth/tenants → 1 tenant, capabilities correctas
propietario GET /tenants (plataforma) → 403            (denegación /platform)
CRM contactos/tickets/conversaciones/campañas/líneas → 200 con datos Alfa
unread-count → 1 (tras asignar ticket al propietario en el seeder)
token Alfa + X-Tenant-ID Beta → 403                    (aislamiento cross-tenant)
lector: GET contactos → 200 · POST contacto → 403      (lectura ≠ escritura)
DELETE contacto tenant → 409 CRM_DELETE_BLOCKED_DEPENDENCY
POST mensaje saliente → 403                            (gate operativo apagado)
```

### Seguridad probada
Acceso directo a rutas restringidas · tenant sin membresía (403) · capability deshabilitada (gate UI + 403 backend) · escritura sin permiso (403) · recurso de otro tenant (403) · respuesta tardía tras cambio de tenant (test de hook + store) · fallback global: **ninguno** (las vistas nuevas solo llaman `/tenant/*` con el tenant del contexto) · llamadas externas reales: **ninguna** (sin credenciales de proveedor en el entorno local).

### Pendiente manual en navegador
No hay automatización de navegador disponible en este entorno y no se autorizó instalar herramientas. Queda como smoke manual: login visual SUPER_ADMIN/Owner, selector de tenant con dos empresas, responsive y persistencia tras recargar (los datos ya persisten en PostgreSQL; falta la pasada visual).

## Entorno local aislado (estado al cierre)

- PostgreSQL: contenedor dev existente, base **nueva** `nexo_saas_local` (la base dev `nexocomercial` no se tocó).
- Backend: `src/server.ts` en `:8000` con `DATABASE_URL` a la base aislada, `WORKERS_ENABLED=false`, Pub/Sub contra emulador local inactivo (`PUBSUB_EMULATOR_HOST=127.0.0.1:8680`, sin ADC ni contactos externos).
- Frontend: `next start` en `:3000` (build de producción).
- `docker_nuke.sh`: intacto. Sin proveedores, pagos ni envíos reales.

### Cómo iniciar (reproducible)

```bash
# 1) Base aislada + migraciones + seed (desde backend/)
docker exec nexo-comercial-dev-postgres-1 createdb -U nexo nexo_saas_local
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local npx prisma migrate deploy
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local \
SUPERADMIN_EMAIL=admin@demo.local SUPERADMIN_PASSWORD='DemoSuper2026!' \
SEED_TENANT_WORKSPACE=1 npx ts-node --project prisma/seed/tsconfig.json prisma/seed/index.ts all

# 2) Backend (desde backend/)
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local \
WORKERS_ENABLED=false REALTIME_DURABLE_ENABLED=false SOCKETIO_PUBSUB_ADAPTER_ENABLED=false \
PUBSUB_EMULATOR_HOST=127.0.0.1:8680 GOOGLE_CLOUD_PROJECT_ID=nexo-demo-local \
npx ts-node --transpile-only src/server.ts

# 3) Frontend (desde frontend/)
npx next build && npx next start        # http://localhost:3000
```

### Credenciales sintéticas locales (solo demo, regenerables con el seeder)

| Cuenta | Correo | Contraseña |
| --- | --- | --- |
| SUPER_ADMIN | `admin@demo.local` | `DemoSuper2026!` |
| Owner Alfa | `ana.alfa@demo.local` | `DemoOwner2026!` |
| Lector Alfa | `lector.alfa@demo.local` | `DemoLector2026!` |
| Owner Beta | `bruno.beta@demo.local` | `DemoOwner2026!` |
| Lector Beta | `lector.beta@demo.local` | `DemoLector2026!` |

Sobreescribibles con `SUPERADMIN_PASSWORD`, `DEMO_OWNER_PASSWORD`, `DEMO_READER_PASSWORD`. Nunca usar fuera de local.

## Bloqueos y handoff a Phase 3

1. **Sin contrato todavía:** usuarios globales, auditoría consultable, planes/suscripciones/consumo (Phase 3/4), inventario y catálogo (5/6).
2. **Pantallas legacy no migradas:** `mensajes-masivos` (cliente `/tenant/bulk` listo), `eventos`, `accesos/*`, `equipo`, `configuracion`, `ai/*`: conservan su comportamiento de plataforma y no se presentan como datos del tenant seleccionado.
3. **Envíos y ejecución comercial:** gate operativo de mensajería apagado por diseño; campañas solo se crean/preparan. Habilitarlos requiere decisión comercial explícita (bloqueos 2.7/2.8 siguen abiertos).
4. **Plantillas contra Meta:** sin credenciales locales el listado del proveedor falla honestamente; se necesita línea con credencial real solo en un entorno autorizado.
5. **Runtime:** local v24.22.3 vs aprobado 24.24.0 — alinear en Phase 7 y re-correr build.
6. Phase 3 puede comenzar desde aquí: administración central (usuarios globales/auditoría) sobre la base ya integrada.

**No se declara** aprobación comercial de mensajería/campañas, ni de pantallas solo documentadas. Sin commit, push ni despliegue productivo.

> **Nota operativa (hallazgo, preexistente):** `server.ts` crea un cliente Pub/Sub incondicionalmente al arrancar; sin `PUBSUB_EMULATOR_HOST` ni Application Default Credentials locales, la primera operación gRPC rechaza sin handler y el `unhandledRejection` global termina el proceso (exit 1, verificado dos veces). Con el emulador configurado el stub no busca ADC, no sale tráfico externo y el backend queda estable (login y rutas tenant verificados tras >2 min sin fatales). Corregir el arranque incondicional queda fuera de este checkpoint.
