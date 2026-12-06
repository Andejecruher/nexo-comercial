# Roles PostgreSQL

| Rol | Alcance |
|---|---|
| `nexo_migrator` | Dueño del esquema nuevo; administra el datamodel y ejecuta las migraciones desde una conexión separada. |
| `nexo_runtime` | Login de API; grants de lectura y escritura por tabla o columna según superficie, RLS y funciones limitadas. No es dueño, superusuario ni tiene `BYPASSRLS`. |
| `nexo_platform` | Login opcional de plataforma; puede ejecutar el aprovisionamiento autorizado, no leer las identidades ni tablas empresariales directamente. |
| `nexo_worker` | Reservado; conexión sin permisos sobre objetos SaaS ni entradas HTTP de procesamiento. |

[Bootstrap de roles](../../../backend/prisma/saas/roles.sql): ejecutar como administrador inicial de una base **vacía y exclusiva**, antes de Prisma. El SQL no almacena contraseñas. En entorno de prueba se asignan logins sintéticos distintos; en un entorno posterior deben aprovisionarse fuera del código. No pasar al proceso el DSN de migración ni imprimir parámetros de autenticación en el registro SQL.

Las funciones propias revocan la ejecución predeterminada a `PUBLIC`. Las defensas de arranque no sustituyen la revisión de catálogo y ACL; consultar [pruebas de runtime](../../../backend/prisma/saas/tests/runtime.sql) y [auditoría](SECURITY_VALIDATION.md).
