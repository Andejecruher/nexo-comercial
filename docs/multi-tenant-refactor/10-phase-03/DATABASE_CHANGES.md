# Cambios de base de datos

Una [migración incremental SaaS](../../../backend/prisma/saas/migrations/00000000000006_conversation_isolation/migration.sql) y el [modelo Prisma](../../../backend/prisma/saas/schema.prisma) correspondiente. La migración SQL es la autoridad de RLS, grants, triggers, restricciones diferidas e índices parciales. No se cambian migraciones previas.

| Tabla en `saas` | Invariante principal |
|---|---|
| `communication_line_memberships` | Grant por empresa, línea y membresía; revocación sin reasignar identidad. |
| `conversations`, `conversation_meta` | Contacto del tenant, línea inmutable, canonicalización por línea y exactamente un meta del mismo scope. |
| `messages`, `message_statuses` | Mensaje y estado inequívocos; clave de idempotencia e ID externo por línea; orden estable por fecha e ID. |
| `tickets`, `ticket_messages` | Un activo por conversación y una asociación única por mensaje; FK al ticket y al mensaje en la misma conversación. |
| `conversation_assignments`, `conversation_reads` | Asignación activa única y lectura propia por membresía; FK de cursor al mensaje de la conversación. |
| `conversation_attachments` | FK al mensaje y namespace generado con UUID de objeto independiente. |

Todas se protegen con RLS forzada. La base excluye la tabla de grants del acceso runtime, mantiene el resto en sólo lectura y no da acceso a los workers. Los índices de identidad canónica, conversación activa y ticket activo son parciales; los índices de lectura respetan las claves de scope y el orden de cada consulta.

La eliminación de un contacto o una línea referenciada se restringe para no destruir historial. No se introduce un borrado en cascada.
