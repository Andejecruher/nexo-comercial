# Nexo Comercial — Backlog local del producto SaaS

Hallazgos de la aceptación local (Phase 7, 2026-12-16). Prioridades: **P0** impide usar el
producto · **P1** defecto funcional importante · **P2** experiencia de usuario · **P3** mejora
futura. No convierte P2/P3 en nuevas fases extensas.

## P0 abiertos

Ninguno.

## P1 abiertos

Ninguno.

## P1 corregidos

### Política de permisos iniciales del Owner

- **Observado:** la compra aprovisionaba `inventory` y `catalog`, pero el rol `Owner` de una
  empresa nueva recibía solo `tenant.workspace.read`; operar los módulos exigía una concesión
  manual del SUPER_ADMIN.
- **Aprobado e implementado en Phase 7.3:** allowlist explícita, cerrada y versionada
  (`tenant-owner-v1`) de 18 permisos tenant existentes (workspace, CRM, tickets, lectura de
  mensajería, conversaciones, campañas y plantillas sin ejecución, inventario y catálogo).
  Excluye `tenant.messaging.send`, `tenant.campaigns.execute`, IA, workflows, herramientas
  externas y administración global. Se aplica en checkout, creación de empresas, activación del
  propietario y seeders; el backfill histórico no amplía permisos.
- **Límite:** no existen permisos tenant para configuración, branding, usuarios, membresías,
  roles tenant, departamentos, notificaciones ni suscripción; hoy son rutas de plataforma.
- **Evidencia:** recorrido real desde la landing con operación de inventario y publicación de
  catálogo por el propietario nuevo (`onboarding` 45/45) y suite PostgreSQL con plan sin módulos
  bloqueado pese al permiso RBAC. Detalle:
  [aceptación de Phase 7.3](PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md#4-política-inicial-del-owner-implementada).

### P1-01 · Los módulos contratados de inventario y catálogo no habilitan su fila de capability

- **Pantalla/módulo:** Compra de plan → workspace → `/admin/inventario`, `/admin/catalogo`.
- **Pasos:** contratar el plan demo Profesional con pago simulado, activar la cuenta del
  propietario, iniciar sesión y abrir inventario o catálogo.
- **Observado:** el entitlement de módulo (`inventory`, `catalog`) existe en el plan, pero la fila
  `tenant_capabilities` no se crea; el workspace responde 403 `TENANT_CAPABILITY_DISABLED`.
- **Esperado:** el módulo pagado queda disponible si además se cumplen RBAC, suscripción usable y
  gate global.
- **Prioridad:** P1.
- **Evidencia:** `saas-local.sh onboarding` → `NOTE module entitlements inventory/catalog did not
  create capability rows`; las capabilities del plan sí se proyectan (CRM = true).
- **Estado:** **corregido en Phase 7.1** (migración 111 y reconciliación idempotente). El
  checkout confirmado crea filas `inventory`/`catalog` con `source = plan`; la renovación
  conserva suspensiones administrativas. Detalle:
  [aceptación de Phase 7.1](PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md).

## P2 abiertos

### P2-01 · Marcar imagen como principal requiere publicarla primero

- **Pantalla/módulo:** `/admin/catalogo` → editor → imágenes.
- **Pasos:** subir una imagen y enviar `{isPrimary:true, isPublished:true}` en una sola llamada.
- **Observado:** 409 `CATALOG_IMAGE_NOT_PUBLISHED` (se valida el estado previo).
- **Esperado:** aceptar ambas intenciones en una operación, o explicarlo en la UI.
- **Prioridad:** P2.
- **Evidencia:** smoke HTTP del catálogo.
- **Estado:** abierto. Workaround: publicar la imagen y luego marcarla principal.

### P2-02 · El buzón de correo local es solo CLI

- **Pantalla/módulo:** invitaciones locales.
- **Pasos:** generar una invitación y querer leer el correo.
- **Observado:** `backend/scripts/local/mailbox.mjs` lista/lee el buzón; no hay bandeja web.
- **Esperado:** opcionalmente una vista local de correos capturados.
- **Prioridad:** P2.
- **Evidencia:** quickstart §6.
- **Estado:** abierto (el flujo funcional ya se puede completar).

### P2-03 · Caché de Next dev no hidrata en este entorno de desarrollo

- **Pantalla/módulo:** frontend en `next dev` (:3000) con navegador headless.
- **Pasos:** abrir `/login` en `next dev` y esperar hidratación.
- **Observado:** el HMR websocket falla y la hidratación no completa; el formulario hizo un submit
  nativo. El build de producción (:3100) hidrata correctamente.
- **Esperado:** `next dev` hidrata también.
- **Prioridad:** P2 (afecta solo desarrollo, no el build entregado).
- **Evidencia:** comparación dev vs `next start` en la misma sesión de Brave.
- **Estado:** abierto; la aceptación visual se ejecutó sobre el build de producción.

## P1 corregidos en Phase 7.2

### Bucle de actualización en conversaciones y notificaciones

- **Pantalla/módulo:** `/admin/conversaciones` y `/admin/notificaciones`.
- **Observado:** el smoke de navegador registró `Maximum update depth exceeded`: los selectores
  de `useTenantWorkspaceStore` devolvían un objeto nuevo en cada render.
- **Corregido:** se usó `useShallow` en ambas vistas; el workspace del navegador volvió a pasar
  **41/41** comprobaciones, incluidas las dos pantallas.
- **Evidencia:** [aceptación de Phase 7.2](PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md).

### Inicialización local sin perfiles ni protección de destino

- **Observado:** el orquestador trataba cualquier argumento desconocido como `core`, el perfil dev
  reescribía contraseñas y estados existentes, reactivaba líneas y solo distinguía `NODE_ENV`.
- **Corregido:** entrypoint con perfiles, autorización de destino, dataset determinista,
  verificador y pruebas PostgreSQL. Detalle: [guía](DATABASE_SEEDING_GUIDE.md).
- **Pendiente:** la consulta de plantillas contra Meta sigue fuera del entorno local y la
  autorización comercial productiva permanece bloqueada.

## P3 (mejoras futuras)

- Carrito, órdenes de venta, pagos reales, CFDI y Meta Commerce: fuera del alcance del MVP.
- Object store gestionado para imágenes (mismo puerto), TLS/Caddy y despliegue productivo.
- Proveedor real de pagos con webhooks firmados.
- Bandeja web de correo local y automatización E2E permanente en CI.
- IA avanzada: sigue diferida con sus gates intactos.

## Corregidos durante Phase 7

Se documentan aquí como evidencia de que no quedaron abiertos:
desenvoltura del sobre `ok()` en clientes tenant, CORS de `X-Tenant-ID`, CORP de imágenes públicas,
membresía pendiente tras activación, acceso del propietario al workspace, autoselección de empresa
única, CTA de bienvenida, llamadas legacy globales, preferencias de notificación del propietario,
unhandled rejection del poller al reiniciar PostgreSQL, captura de correo local, títulos del panel y
redirect de `/admin/indicadores`. Detalle: `PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md` §9.
