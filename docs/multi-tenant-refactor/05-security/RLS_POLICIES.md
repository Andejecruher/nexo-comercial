# Políticas PostgreSQL RLS

Prisma sigue siendo el acceso normal. Incorporar una frontera `withTenantTransaction(context, work)` que abre una transacción interactiva y establece `app.tenant_id` con `set_config('app.tenant_id', tenantId, true)` vía SQL parametrizado en ese mismo cliente. Establecer identificador y tipo de actor cuando una política lo use. Todo acceso posterior del caso de uso, incluidos SQL directo, repositorios, triggers y outbox, recibe el cliente `tx` de esa transacción. Validar ID y actor antes de abrirla. Si un servicio ya está en transacción, propagar la misma instancia. [Prisma runtime](../../../backend/src/services/prisma.service.ts) · [Opciones actuales](../../../backend/src/database/transaction-options.ts) · [Patrón realtime](../../../backend/src/services/realtime/realtime-transaction.ts)

```sql
-- Ejemplo de diseño, por tabla empresarial y rol operativo.
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY contacts_tenant ON contacts
FOR ALL TO app_tenant
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
```

| Grupo | Política de acceso |
|---|---|
| Tablas empresariales y filas de jobs con datos privados | `USING` y `WITH CHECK` iguales al tenant de la transacción. La capa de servicio también valida la acción, membresía, plan, línea y scope de recurso. Para entidades con reglas self/admin, combinar en un predicado explícito o políticas restrictivas. Evitar políticas permisivas adicionales que amplíen el acceso por OR. |
| `tenants` y `subscriptions` | `tenants.id = current_tenant` para lectura de columnas permitidas. Suscripciones por tenant para lectura. Mutaciones de plataforma mediante operaciones específicas. |
| Identidad, catálogo y auditoría de plataforma | Grants separados por tipo de actor y vistas/procedimientos de columnas mínimas. El login puede usar la identidad global sin GUC de empresa. Auditores de empresa solo ven la tabla de empresa. |
| Resolución técnica | Registro de routing y localizadores mínimos de trabajo separados de filas de negocio. Índices por lookup, elegibilidad y versión. Superficie de ejecución acotada a funciones o vistas distintas de las tablas completas. |
| Publicación | Proyecciones públicas con grants a la credencial correspondiente y filtro fijo de publicado/activo. No dar SELECT general en tablas empresariales. |

Si se necesita `SECURITY DEFINER`, usar propietario técnico de privilegios mínimos, SQL calificado, `search_path` fijo, revocar EXECUTE de PUBLIC, grants explícitos, firmas tipadas, límites, auditar invocaciones y revisar privilegios de función y tablas. Las funciones de resolución evitan devolver payload, listados generales y secretos. Las credenciales runtime carecen de `BYPASSRLS`, superuser, ownership de tablas y altas a roles privilegiados. Separar ACL de migrador y credenciales por proceso. [Objetos SQL actuales](../01-database/CONSTRAINTS_AND_INDEXES.md) · [Runtimes actuales](../../../backend/src/worker.ts)

La marca `true` de `set_config` restringe el contexto a la transacción, incluyendo rollback, y evita dejar el valor activo para un siguiente uso de la conexión. Una GUC de aplicación es modificable por la propia sesión SQL. El código debe controlar qué consultas ejecuta, parametrizar SQL y no conceder ejecución SQL arbitraria. RLS protege contra filtros omitidos o contexto ausente en los paths de aplicación autorizados. No sustituye una separación de credenciales ante compromiso de un proceso. Con GUC nula o vacía el predicado no autoriza filas y bloquea escrituras empresariales. Un valor mal formado produce error y debe ser imposible tras validar contexto. [Conexiones actuales](../../CLOUD_SQL_CONNECTION.md)

En pruebas usar pooling real con conexión única y alternar A → sin contexto → B, con commit, rollback y error intermedio, además de paralelismo con varias conexiones. Verificar rol efectivo con `current_user`, función, grants y owner. Integrar detección de uso de Prisma global en rutas/SQL empresariales. Las rutas técnicas deben aceptar solo locators comprobables, vincular el claim a empresa y reanudar con nueva transacción válida para cada paso. [Plan de pruebas](../06-testing/TENANT_ISOLATION_TESTS.md)
