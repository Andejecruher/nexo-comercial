# Phase 7.1 — Aprovisionamiento de módulos contratados

**P1-01 corregido:** un checkout con pago confirmado proyecta `inventory` y `catalog` desde la
versión contratada. Una renovación o un cambio de plan conserva las decisiones administrativas.
El `Owner` inicial sigue sujeto a RBAC; la autorización comercial productiva permanece bloqueada.

Fecha: 2026-12-16 · Rama `develop` · Datos sintéticos y proveedores simulados.

## Validación del hallazgo

- [Phase 4](PHASE_4_SUBSCRIPTIONS_AND_BILLING_ACCEPTANCE.md) fijó el checkout del lado servidor y la
  versión del plan por suscripción. La activación materializaba los entitlements directos de tipo
  `capability`.
- [Phase 5](PHASE_5_INVENTORY_ACCEPTANCE.md) y [Phase 6](PHASE_6_COMMERCIAL_CATALOG_ACCEPTANCE.md)
  mapearon los módulos `inventory` y `catalog` en el gate comercial. Una fila de capability
  habilitada y el RBAC seguían siendo necesarios; el gate no creaba la fila.
- [Phase 7](PHASE_7_LOCAL_DEPLOYMENT_ACCEPTANCE.md#12-incidencias-pendientes) encontró que un checkout
  Profesional confirmaba la suscripción y aprovisionaba CRM, pero no creaba las filas de inventario
  y catálogo.

**Reproducción PostgreSQL:** durante la primera pasada se aisló el comportamiento anterior en
PostgreSQL desechable: se desactivó temporalmente la proyección de `kind = module` y se ejecutó
`cd backend && npm run test:postgres -- entitlement-provisioning -t P1-01`. La aserción de
`inventory` falló con `Received has value: null` (una prueba fallida y 13 omitidas). La reproducción
se hizo después de introducir el primer parche, restaurando el comportamiento anterior; no es una
ejecución sobre un checkout Git limpio previo al parche. La regresión final verifica ambas filas.

La baseline histórica de Phase 7 fue de 111 migraciones y 2704 / 1218 / 723 / 101 comprobaciones
aprobadas (backend / PostgreSQL / frontend / navegador). Los resultados de Phase 7.1 se registran
por separado.

## Modelo y reglas

La migración aditiva `00000000000111_tenant_capability_source` agrega `tenant_capabilities.source`.
El campo `reason` es texto libre y `enabled_by` registra la identidad vinculada a la operación;
ninguno permite determinar con seguridad si la fila expresa una suspensión humana o una
proyección del plan. Las filas anteriores se tratan como administrativas para preservarlas,
aunque su origen histórico no siempre pueda determinarse. Una fila inexistente devuelve
`source: null` en la API de administración. Hay 112 migraciones, desde 0 hasta 111.

| Operación | Comportamiento |
| --- | --- |
| Checkout confirmado | Usa el precio y la versión persistidos; proyecta ambos módulos si corresponden. Un entitlement directo equivalente se deduplica. Se conserva la habilitación de las capabilities de workspace preexistentes admitidas por checkout. |
| Pago pendiente, rechazado o checkout sin confirmar | No crea tenant ni capabilities; un intento de mandar módulos en el payload se rechaza. |
| Asignación de plataforma | Proyecta los módulos cuando la asignación deja una suscripción activa o en prueba. Una asignación pendiente no crea filas comerciales. |
| Renovación aprobada | Reconcilia `inventory` y `catalog` contra la versión vigente. Mantener el mismo estado no añade auditoría de capability. Un intento pendiente o rechazado no cambia la proyección. |
| Cambio de plan | Se programa y se aplica al confirmar una renovación a partir del límite del periodo. Se toma el precio y la periodicidad del nuevo plan. Las altas/bajas modifican solo filas de origen `plan`; los entitlements ausentes también quedan bloqueados por el gate comercial. |
| Cancelación o vencimiento | La cancelación inmediata deniega acceso desde el cambio de estado. Una cancelación programada conserva acceso hasta el límite del periodo y bloquea la renovación. La caducidad del periodo deniega acceso aun antes del mantenimiento. Las filas conservan su estado y origen para auditoría. |
| Suspensión | Suspender un tenant revoca su contexto operativo. Suspender una capability establece una decisión administrativa incluso si la fila no existía o la proyección ya estaba apagada; renovaciones y cambios de plan la conservan. |

La confirmación del pago y su auditoría se comprometen primero. El tenant, el propietario, la
invitación, el enlace al checkout, la suscripción, las capabilities, la factura y la auditoría de
activación se comprometen juntos. Un replay compatible reintenta la activación revertida sin
duplicar el pago; una vez activado, solo reutiliza el enlace propio del checkout. La reconciliación
y la administración serializan cambios por tenant y publican invalidez de autorización en la
misma transacción.

## Fronteras de autorización y decisión pendiente

- El acceso operativo sigue requiriendo el estado de empresa correspondiente, una membresía
  activa, una suscripción usable, el entitlement de su versión, la fila de capability, el gate
  global (si existe), RBAC y ownership. Las restricciones y presupuestos siguen a cargo de sus
  servicios. En producción, inventario/catálogo no tienen un flag global propio; en PostgreSQL se
  comprobó con un gate inyectado que un switch apagado prevalece sobre una fila habilitada.
- Las capabilities de IA, workflows, herramientas externas, reconciliación de proveedores,
  aprobación humana y mensajería saliente no se aprovisionan desde un checkout, incluso si
  aparecen como entitlement directo.
- `Owner` recibe `tenant.workspace.read`. Para el MVP manual, un administrador puede conceder
  permisos específicos a cada empresa de prueba. Hace falta una decisión explícita de producto
  sobre si el Owner recibe permisos de los módulos contratados al solicitar el alta o si la
  concesión permanece a cargo de plataforma. La segunda opción permite aprobación individual;
  la primera reduce la fricción del onboarding. Esta fase no cambia esa política.

## Cobertura de aceptación

| Requisito | Evidencia |
| --- | --- |
| Alta con y sin módulos; pago pendiente/rechazado; payload manipulado | Pruebas PostgreSQL de checkout y alta; el recorrido en navegador sobre base desechable confirma ambos módulos con origen comercial. |
| Replay compatible y alta concurrente | Dos confirmaciones del mismo evento dejan un tenant, una suscripción, una factura, una invitación y una activación. Una repetición no duplica las filas ni su auditoría. |
| Rollback y recuperación | PostgreSQL fuerza el fallo de la escritura de auditoría al final de la activación. El pago queda aprobado; se revierten el tenant, el usuario, la suscripción y las filas/auditoría de capabilities. Una repetición incompatible no activa; el replay compatible sí. Otra prueba verifica que un checkout no se adjunta a una empresa creada fuera de ese checkout. |
| Renovación, cambio de plan, cancelación y vencimiento | Renovación sin duplicado, downgrade/upgrade en el límite con precio anual, ambas cancelaciones, acceso revocado por vencimiento. |
| Tenant suspendido, capability suspendida y aislamiento | Contexto denegado tras suspensión, renovación preserva la intervención y una suspensión concurrente prevalece sobre el alta de un módulo. Un tenant sin entitlement no obtiene acceso. |
| RBAC y gate global | `catalog` está disponible sin otorgar `tenant.catalog.read`. Un gate inyectado apagado deniega el módulo. |
| Persistencia | PostgreSQL valida con un cliente nuevo; el recorrido en navegador se repite tras reiniciar la API y el contenedor PostgreSQL. |

Pruebas nuevas: `backend/src/__tests__/postgres/entitlement-provisioning.postgres.test.ts`.

## Comandos y resultados

Node 24.24.0, PostgreSQL 16. Las suites completas se corren en secuencia, sin superposición
con el recorrido en navegador.

| Comando | Resultado |
| --- | --- |
| `cd backend && npm run test:postgres -- 'entitlement-provisioning\|billing\|tenant-capabilities'` | 3 suites, **37 aprobadas**; salida 1 por logs de Prisma al cerrar la base desechable después del resumen. |
| `cd backend && npm run test:postgres` | **106/106 suites; 1238 aprobadas, 1 omitida, 0 fallidas**; salida 1 solo por logs de teardown de Prisma. |
| `cd backend && npm test` | **2704 aprobadas**, 3 omitidas, 254 suites aprobadas. |
| `cd frontend && npm test` | **125 archivos; 723 aprobadas, 0 fallidas**. |
| `cd backend && npm run typecheck && npm run typecheck:test && npm run lint && npm run build` | 0 errores; lint 0 errores y 62 warnings; build OK. |
| Navegador real aislado (playwright-core + Brave) sobre base desechable | **13/13** en el alta completa y **4/4** tras reiniciar API y PostgreSQL. |

El recorrido en navegador usa el plan publicado en la landing, completa el formulario de registro,
confirma el pago simulado, abre la invitación capturada localmente, activa la cuenta, inicia sesión,
entra al workspace y comprueba la suscripción. Verifica que el `Owner` inicial recibe
`Sin permiso para esta sección` y HTTP 403 en inventario y catálogo pese a tener ambas capabilities.
Un administrador concede después solo `tenant.inventory.read` y `tenant.catalog.read` a esa empresa
sintética; ambas pantallas cargan y obtienen datos con 200. Tras el reinicio se repiten el login,
la suscripción, las filas persistidas y las dos pantallas.

## Veredictos

| Veredicto | Estado |
| --- | --- |
| A. Corrección de P1-01 | Aprobado con evidencia PostgreSQL |
| B. Aprovisionamiento automático e idempotencia | Aprobado con evidencia PostgreSQL |
| C. Ciclo de vida de suscripciones | Aprobado con evidencia PostgreSQL |
| D. Preservación de fronteras de seguridad | Aprobado; no se modifica la política RBAC |
| E. Aceptación funcional en navegador | **Aprobado**: alta completa, RBAC, módulos y reinicio (13/13 + 4/4) |
| F. Regresión integral | **Aprobado**: 2704 backend · 1238 PostgreSQL · 723 frontend · builds OK |
| G. Preparación para pruebas manuales del MVP | **Aprobado con condiciones**: cada empresa de prueba requiere permiso RBAC explícito hasta que se decida la política inicial |
| H. Autorización comercial productiva | Bloqueada |

## Limitaciones y riesgos

- Las suscripciones antiguas con módulos faltantes convergen en su siguiente renovación
  aprobada. La migración no otorga retroactivamente capacidades ni reinterpreta filas existentes.
  Si un alta anterior dejó una empresa sin vínculo a su checkout, requiere revisión manual:
  el sistema no la adopta por coincidencia de slug o correo.
- La notificación se entrega después del commit. Ante un corte entre commit y entrega, la
  invitación persistida puede reemitirse por el flujo existente de reenvío.
- El acceso a módulos tras comprar un plan sigue condicionado al estado operativo de la empresa
  y al grant RBAC explícito descrito arriba. Phase 7.1 no cambia esos pasos.
- Esta evidencia no cubre cobros reales ni autorización comercial para producción.

## Actualización Phase 7.3 (2026-12-16) — política inicial del Owner aprobada

La condición G quedó cerrada. El propietario del proyecto aprobó una allowlist explícita, cerrada
y versionada (`tenant-owner-v1`) de permisos tenant existentes: workspace, CRM, tickets, lectura
de mensajería, gestión de conversaciones, campañas y plantillas (sin ejecución), inventario y
catálogo. Excluye `tenant.messaging.send`, `tenant.campaigns.execute`, ejecución de IA, workflows,
herramientas/proveedores externos, reconciliaciones privilegiadas, administración global y
secretos productivos.

Se aplica en el aprovisionamiento por checkout, la creación de empresas, la activación de la
invitación del propietario y los seeders centralizados. El backfill histórico no amplía
propietarios existentes. Las fronteras de autorización no cambian: un plan sin
`inventory`/`catalog` sigue bloqueado aunque el Owner tenga el permiso RBAC, y el envío saliente o
la ejecución de campañas siguen denegados. Un recorrido real desde la landing confirmó la
operación de inventario y la publicación de catálogo por el propietario nuevo sin intervención
del SUPER_ADMIN (`saas-local.sh onboarding` 45/45).

Evidencia completa: [aceptación de Phase 7.3](PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md).
