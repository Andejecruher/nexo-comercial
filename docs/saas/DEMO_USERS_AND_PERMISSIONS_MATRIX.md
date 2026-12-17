# Cuentas y permisos demostrativos

Todos los identificadores abreviados terminan en `@demo.example.test`. Las claves se eligen localmente
mediante variables de entorno y solo se usan al crear cada cuenta.

| Cuenta | Empresa | Rol / permisos esperados | Variable de contraseña |
| --- | --- | --- | --- |
| `NEXO_SEED_ADMIN_EMAIL` | Plataforma | SUPER_ADMIN: empresas, usuarios, membresías, roles, planes, suscripciones, cuotas, consumo, proveedores y auditoría | `NEXO_SEED_ADMIN_PASSWORD` |
| `owner.alfa` | Alfa | Owner; acceso operativo a los módulos contratados | `NEXO_SEED_OWNER_PASSWORD` |
| `owner.beta` | Beta | Owner; su propio CRM, inventario y catálogo, con inbound deshabilitado | `NEXO_SEED_OWNER_PASSWORD` |
| `administrator.alfa` | Alfa | Admin tenant; mismos permisos operativos del fixture Owner, sin rol global ni ownership | `NEXO_SEED_MEMBER_PASSWORD` |
| `supervisor.alfa` | Alfa | Consulta CRM; administración de tickets y conversaciones | `NEXO_SEED_MEMBER_PASSWORD` |
| `operator.alfa` | Alfa | Lectura y gestión de tickets/conversaciones, sin envío | `NEXO_SEED_MEMBER_PASSWORD` |
| `sales.alfa` | Alfa | CRM, preparación de campañas, plantillas y lectura del catálogo | `NEXO_SEED_MEMBER_PASSWORD` |
| `inventory.alfa` | Alfa | Lectura y gestión de productos, almacenes y movimientos | `NEXO_SEED_MEMBER_PASSWORD` |
| `catalog.alfa` | Alfa | Lectura/gestión/publicación de catálogo y lectura de inventario | `NEXO_SEED_MEMBER_PASSWORD` |
| `reader.alfa` | Alfa | Lectura de módulos, sin permisos de escritura de dominio | `NEXO_SEED_MEMBER_PASSWORD` |
| `restricted.alfa` | Alfa | `tenant.workspace.read`; sin módulos operativos | `NEXO_SEED_MEMBER_PASSWORD` |
| `suspended.alfa` | Alfa | Usuario activo, membresía suspendida: no puede seleccionar Alfa | `NEXO_SEED_MEMBER_PASSWORD` |
| `dual` | Alfa / Beta | Rol comercial en Alfa; lector en Beta. El tenant activo define los permisos. | `NEXO_SEED_MEMBER_PASSWORD` |
| `owner.gamma` | Gamma | Owner con acceso operativo bloqueado por suscripción vencida | `NEXO_SEED_OWNER_PASSWORD` |
| `owner.delta` | Delta | Owner con acceso denegado por suspensión administrativa | `NEXO_SEED_OWNER_PASSWORD` |

Los permisos se toman del catálogo real. Ningún rol tenant recibe `tenant.messaging.send`,
`tenant.campaigns.execute` ni un rol de plataforma. Los grants de ejemplo son privados de los
fixtures y no cambian la política de rol inicial del aprovisionamiento comercial.

> **Política inicial del Owner (Phase 7.3, aprobada e implementada):** el aprovisionamiento real y
> estos fixtures usan la misma allowlist cerrada y versionada (`tenant-owner-v1`). Incluye
> workspace, CRM, tickets, lectura de mensajería, gestión de conversaciones, campañas y plantillas
> (sin ejecución), inventario y catálogo. Excluye `tenant.messaging.send`,
> `tenant.campaigns.execute`, ejecución de IA, workflows, herramientas externas, reconciliaciones
> privilegiadas y toda administración global o de secretos. El acceso efectivo sigue sujeto a
> tenant, membresía, suscripción, entitlement, capability, RBAC, gates y presupuestos.
> Detalle: [aceptación de Phase 7.3](PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md#4-política-inicial-del-owner-implementada).
