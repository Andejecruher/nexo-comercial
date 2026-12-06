# Aislamiento PostgreSQL

[La unidad de trabajo](../../../backend/src/saas/context.ts) resuelve la membresía e instala tenant, usuario, sesión, membresía y solicitud con `set_config(..., true)` dentro de la misma transacción Prisma que usa el repositorio. No se persiste el tenant en el JWT, en la sesión HTTP ni en una conexión reutilizada.

- Las tablas de negocio tienen `ENABLE` y `FORCE ROW LEVEL SECURITY`. Las políticas de CRM separan lectura, inserción, actualización y eliminación. Las claves compuestas no dependen de las políticas.
- El runtime no obtiene acceso directo a identidades, invitaciones, escritura de roles, ni a auditoría global. Las funciones que elevan privilegios acotan la operación, usan `search_path` fijo y tienen grants específicos.
- Sin contexto válido o con sesión revocada no hay filas de negocio visibles. Un ID ajeno se trata como un recurso no visible; los repositorios filtran también por tenant.

Pruebas reproducibles: [SQL runtime](../../../backend/prisma/saas/tests/runtime.sql), [escrituras y FK](../../../backend/prisma/saas/tests/vertical.sql), [HTTP y pool](../../../backend/src/__tests__/saas/phase01.postgres.test.ts). El contexto SQL solo es una defensa adicional: las credenciales runtime quedan en el servidor y no deben entregarse a usuarios del producto. No se prueba aislamiento de WhatsApp con estas políticas.
