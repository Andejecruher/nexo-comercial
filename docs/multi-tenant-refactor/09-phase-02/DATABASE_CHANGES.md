# Base de datos · Fase 02

La [migración aditiva 00000000000005](../../../backend/prisma/saas/migrations/00000000000005_whatsapp_foundation/migration.sql) agrega cinco tablas al esquema aislado `saas`. No altera ningún archivo de las seis decenas de migraciones legacy ni las cinco migraciones SaaS de Fase 01.

| Tabla | Responsabilidad |
| --- | --- |
| `whatsapp_asset_claims` | Preasignación de confianza de ID externo por tipo, tenant y padre exacto. No legible ni editable por runtime. |
| `whatsapp_integrations` | Aplicación Meta, nombre y estado administrativos. |
| `whatsapp_business_accounts` | WABA asociada a una integración de la misma empresa. |
| `whatsapp_lines` | Identidad de línea, WABA, nombre, teléfono visible opcional, estado, canal y proveedor fijos, predeterminada. |
| `whatsapp_credentials` | Únicamente sobres cifrados, separados por tipo e integración. |

Las claves foráneas compuestas fijan tenant y relación parental en cada nivel. Los IDs externos materializados son únicos aun al desactivar. No se concede DELETE ni la modificación de las claves externas a runtime; los FKs de propiedad no tienen borrado en cascada. Hay índices para relaciones, capacidad de líneas activas y predeterminada parcial. Las cinco tablas habilitan y fuerzan RLS. Sólo la tabla de líneas admite lectura directa de runtime bajo permiso y contexto; el resto se accede por funciones acotadas o no tiene acceso runtime.

La misma migración agrega el módulo administrativo y los permisos, y vincula los planes existentes. [El catálogo de desarrollo](../../../backend/prisma/saas/seed-catalog.sql) materializa el vínculo en instalaciones vacías; el núcleo existente concede los permisos de catálogo a roles de sistema owner/admin en nuevos tenants.
