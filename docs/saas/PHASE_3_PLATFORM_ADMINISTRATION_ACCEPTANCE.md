# Phase 3 — Platform Administration Acceptance

Fecha: 2026-12-16. Rama: `develop` (sin commit, sin push, sin despliegue).
Runtime local observado: Node.js v24.22.3 (objetivo 24.24.0; evidencia histórica
de baseline no re-ejecutada salvo regresión focalizada indicada).

## Veredicto

La administración central quedó funcional sobre PostgreSQL local: un
SUPER_ADMIN puede administrar empresas, propietarios, usuarios, membresías,
roles tenant, capacidades, cuotas/presupuestos operativos, consumo,
metadata de proveedores y auditoría desde `/platform/*`, con autorización
backend real (`requireRole(['SUPER_ADMIN'])`), persistencia y auditoría.
Planes, suscripciones, pagos e ingresos permanecen pendientes para Phase 4.

**Sin migración nueva.** Se reutilizaron los modelos existentes
(`Tenant`, `TenantBranding`, `TenantMembership`, `TenantRole`,
`TenantMembershipRole`, `TenantRolePermission`, `TenantCapability`,
`ResourceBudgetPolicy`, `ResourceBudgetPeriod`, `UsageReservation`,
`ProviderCredential`, `AuditLog`). Última migración efectiva: 107.

## Baseline verificado antes de modificar

- Rama `develop`; working tree con cambios previos de Phase 2.9C–G preservados
  (no se tocaron). 108 migraciones en disco (0–107).
- Frontend `/platform/*` existente con dashboard/lista/detalle/capabilities
  operativos contra `GET/PATCH/PUT /tenants…`; usuarios, consumo, proveedores
  y auditoría eran placeholders `PlatformModulePending`.
- Sin endpoints de membresías, roles tenant, presupuestos, consumo
  administrativo, credenciales ni consulta de auditoría.

## Backend implementado

Router nuevo `backend/src/routes/platform-admin.routes.ts`, montado en
`/platform` (guard `authMiddleware + requireRole(['SUPER_ADMIN'])`), servicio
`backend/src/services/tenants/platform-admin.service.ts`. Toda mutación
escribe cambio + fila de auditoría append-only + invalidación de
autorización distribuida en la misma transacción.

| Ruta | Uso |
|---|---|
| `GET /platform/summary` | Dashboard: conteos por estado, usuarios, membresías activas, distribución de capabilities, consumo por unidad, incidencias (suspendidas/pendientes), empresas y auditoría recientes |
| `GET /platform/users` | Usuarios globales buscables/paginados con membresías y roles tenant |
| `GET /platform/tenants/:id/memberships` | Propietario, usuarios, estado, roles, última invitación |
| `POST /platform/tenants/:id/memberships` | Invitar: cuenta existente → membresía; cuenta nueva → usuario `isActive=false`, contraseña temporal generada y hasheada en servidor, invitación hasheada; entrega best-effort vía `EmailService` (`sent`/`failed`/`pending` honesto) |
| `POST /platform/tenants/:id/memberships/:membershipId/resend-invitation` | Reemite invitación (revoca pendientes) para cuentas no activas |
| `PATCH /platform/tenants/:id/memberships/:membershipId/status` | Suspender/reactivar/inactivar; membresía del propietario protegida (409); transiciones validadas |
| `PUT/DELETE /platform/tenants/:id/memberships/:membershipId/roles/:roleId` | Asignar/retirar rol tenant; rol Owner del propietario no removible |
| `GET/POST /platform/tenants/:id/roles`, `PATCH …/:roleId` | Roles tenant con permisos; rol `owner` inmutable; slug derivado y único por tenant; permisos validados contra catálogo `tenant.*` activo |
| `GET /platform/tenant-permissions` | Catálogo de permisos tenant asignables |
| `GET /platform/tenants/:id/budget-policies` | Políticas `ResourceBudgetPolicy` (límite como string entero exacto) |
| `POST /platform/tenants/:id/budget-policies` | Nueva versión: valida catálogo cerrado operación/unidad, entero positivo ≤ 2^62, vigencia; supersede a la activa de la misma dimensión; digest SHA-256 |
| `POST /platform/tenants/:id/budget-policies/:policyId/disable` | Deshabilita (solo desde `active`); no borra evidencia |
| `GET /platform/usage` | Periodos de consumo (filtros tenant/operación/unidad, paginado); disponible = límite − consumido − reservado por fila; nunca suma unidades distintas |
| `GET /platform/provider-credentials` | Solo metadata: proveedor, owner scope, propósito, tipo, revisión, última versión (versión/estado/activación). Nunca `externalReference` ni valores secretos |
| `GET /platform/audit-logs` | Filtros tenant/actor/acción/recurso, paginado; metadata saneada (sin ip/user-agent ni claves secretas/correo); `correlationId` solo si el evento lo registró |
| `GET /platform/budget-catalogues` | Catálogos cerrados de operaciones/unidades |

Reutilizados sin cambios de contrato salvo adiciones compatibles:

- `PATCH /tenants/:id` (datos generales) y `PATCH /tenants/:id/branding`:
  ya existían; ahora se usan desde la UI.
- `PATCH /tenants/:id/status`: acepta `reason` opcional (retrocompatible),
  audita `from`/`to`/`reason`, y rechaza volver a `pending` (409
  `TENANT_STATUS_TRANSITION_INVALID`). La invalidación `tenant.status_changed`
  ya existía en `TenantRepository.updateStatus` dentro de la transacción.
- `GET/PUT /tenants/:id/capabilities…`: sin cambios; activar no habilita
  proveedores ni ignora gates globales (verificado por la suite existente).

Errores de validación Zod se normalizan a 400 `ValidationError`, igual que
en `TenantsController`.

## Frontend implementado

Cliente `frontend/lib/platform/platform-admin-api.ts` (Zod en cada respuesta)
y hook genérico abort-safe `frontend/hooks/platform/use-platform-admin.ts`.
Secciones reutilizables en `components/platform/tenant-admin-sections.tsx`
(membresías/roles, presupuestos, consumo, controles de paginación) y
`components/platform/tenant-selector.tsx`.

| Ruta | Estado |
|---|---|
| `/platform` | Dashboard con agregados reales de `/platform/summary`; alerta de suspendidas; sin métrica inventada |
| `/platform/tenants` | Búsqueda, filtro por estado y paginación por cursor (anterior/siguiente) |
| `/platform/tenants/:id` | Datos generales y branding editables, estado con motivo, capabilities con descripción/gate/efectiva, propietario, membresías (invitar, suspender/reactivar, reenviar invitación, asignar roles), roles tenant, cuotas y consumo de la empresa |
| `/platform/usuarios` | Listado global buscable/paginado con membresías enlazadas a la empresa |
| `/platform/cuotas` | Nueva: selector de empresa + administración de políticas (crear versión/deshabilitar) |
| `/platform/consumo` | Selector de empresa + filtros, tabla de periodos |
| `/platform/proveedores` | Metadata de credenciales, solo lectura, sin secretos |
| `/platform/auditoria` | Filtros por empresa/acción/recurso + paginación (acepta `?tenantId=`) |
| `/platform/planes`, `/platform/suscripciones`, `/platform/configuracion` | Siguen como módulos pendientes honestos (Phase 4 / configuración por entorno) |

Navegación: se quitaron los badges «Pronto» de usuarios, cuotas, consumo,
proveedores y auditoría.

## Evidencia de autorización y persistencia

Suite PostgreSQL desechable nueva
`backend/src/__tests__/postgres/platform-admin.postgres.test.ts` (**10/10**):

1. Owner tenant → 403 en `/platform/summary`, membresías y `GET /tenants`;
   sin token → 401; UUID inválido → 400.
2. Summary con agregados persistidos.
3. Membresías: propietario identificado, sin hashes en respuestas.
4. Suspensión del propietario bloqueada (409); suspensión/reactivación de
   miembro OK.
5. Invitación a cuenta nueva: usuario pending creado en servidor, hash nunca
   expuesto, reenvío OK.
6. Roles: crear/asignar OK, duplicado 409, rol Owner inmutable (409).
7. Presupuestos: límite no entero 400, operación fuera de catálogo 400,
   v1 superseded al crear v2, deshabilitar OK y doble disable 409.
8. Consumo: lista de periodos; credenciales sin `externalReference` en la
   respuesta (se crea una fila con referencia centinela y se verifica su
   ausencia).
9. Auditoría: filtros por tenant devuelven las acciones administrativas, sin campo `ip`.
10. Ciclo de vida: activación OK, volver a `pending` 409, suspensión con
    motivo persistido en auditoría.

Regresión focalizada: `tenant-management.postgres` +
`tenant-capabilities.postgres` **15/15**; unit `tenant.service` +
integración `tenants.routes` **40/40**.

## Smoke HTTP local (solo lectura sobre tenants demo)

Backend :8000 y frontend (build en :3100 durante el smoke) contra la base
`nexo_saas_local`: login SUPER_ADMIN local 200; `GET /platform/summary` 200
(`tenants: 2 active`, usuarios y membresías reales); users/memberships/roles/
budget-policies/usage/provider-credentials/audit-logs/tenant-permissions/
budget-catalogues 200; membresías demo Alfa: owner `ana.alfa@demo.local`
activa/propietario y `lector.alfa@demo.local` activa. Rutas frontend
`/platform`, `/platform/cuotas`, `/platform/usuarios`, `/platform/consumo`,
`/platform/proveedores`, `/platform/auditoria`, `/platform/tenants` → 200.
Nota: el servidor frontend en :3000 es un `next start` previo al build nuevo
(sirve el build anterior; reiniciarlo para ver Phase 3) y el backend local es
`ts-node` sin watcher (no se reinició; la evidencia de rutas nuevas viene de
la suite PostgreSQL y de procesos equivalentes). Sin tráfico a proveedores,
pagos ni mensajes reales.

## Resultados de pruebas (frescos, Node v24.22.3)

| Comando | Resultado |
|---|---|
| `prisma validate` | OK (sin cambios de schema, sin migración) |
| backend `tsc --noEmit` y `tsc -p tsconfig.test.json` | OK |
| backend ESLint (archivos tocados) | 0 errores (17 warnings `explicit-module-boundary-types` en el servicio nuevo) |
| backend `npm run build` | OK |
| `platform-admin.postgres.test.ts` | 10/10 |
| Regresión focalizada backend (postgres tenants/capabilities + unit/integración) | 15/15 + 40/40 |
| frontend `tsc --noEmit` | OK |
| frontend ESLint (`app/(platform)`, `components/platform`, `hooks/platform`, `lib/platform`, `tests/platform`) | OK |
| frontend `vitest run` | **709/709** (706 baseline + 3 nuevos de `platform-admin-api`) |
| frontend `npm run build` | OK, rutas `/platform/*` incluidas (`cuotas` nueva) |
| frontend `test:structure` | 3/4: **falla preexistente** `components/workspace has no matching route section`, de los cambios sin commitear de Phase 2.9C–G — ajena a Phase 3, no modificada |

Históricos de baseline (no re-ejecutados en esta fase): backend 2638 unit,
PostgreSQL 1169, frontend 706 (el conteo vitest fresco es 709 incluyendo los
3 tests nuevos).

## Límites y condiciones

- Sin automatización de navegador disponible: la validación visual de las
  pantallas queda como smoke manual (las rutas y datos se verificaron por
  HTTP/build). No se declara validación visual completada.
- Invitación por correo depende del `EmailService` configurado; sin
  proveedor de correo el estado honesto es `pending`/`failed`, nunca `sent`.
- `AuditLog` no tiene columna de tenant ni correlation ID propios: el filtro
  por empresa usa `targetId`/`targetId:`/`metadata.tenantId`, y el
  correlation ID se muestra solo cuando el evento lo trae en metadata.
- Configuración de plataforma sigue por entorno (sin panel de escritura).
- Gates globales de proveedores/IA/mensajería saliente default-off intactos;
  las campañas comerciales de WhatsApp no se tocaron.

## Cómo probar localmente

1. Reiniciar backend (`npm run dev:api` en `backend/`) y frontend
   (`npm run build && npm run start` o `npm run dev` en `frontend/`) para
   cargar el código nuevo.
2. Entrar con el SUPER_ADMIN local documentado en
   `PHASE_2.9C_G_WORKSPACE_ACCEPTANCE.md` → `/platform` muestra agregados reales.
3. Administrar una empresa demo desde `/platform/tenants/:id` (datos,
   branding, estado con motivo, membresías, roles, cuotas, consumo).
4. Verificar denegación entrando con el Owner demo: `/platform` no renderiza
   administración y las APIs `/platform/*` responden 403.
5. Sin scripts destructivos: no se requiere migración ni reseed para Phase 3.

## Handoff a Phase 4

- Puntos de integración listos: navegación `/platform/planes` y
  `/platform/suscripciones` (placeholders honestos), `Tenant.status` y
  capabilities como base de entitlements futuros, y consumo operativo por
  unidad **sin** precios — Phase 4 debe definir planes, medición comercial,
  checkout y billing sin reutilizar los límites operativos locales como
  límites comerciales.
- No se creó ningún modelo de plan/suscripción/pago en esta fase.
