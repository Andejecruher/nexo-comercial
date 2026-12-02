# Esquema de datos objetivo

```mermaid
erDiagram
  USER ||--o{ TENANT_MEMBERSHIP : integra
  TENANT ||--o{ TENANT_MEMBERSHIP : autoriza
  TENANT_MEMBERSHIP ||--o{ TENANT_MEMBER_ROLE : tiene
  TENANT ||--|| TENANT_BRANDING : publica
  TENANT ||--o{ SUBSCRIPTION : contrata
  PLAN ||--o{ SUBSCRIPTION : aplica
  TENANT ||--o{ CONTACT : registra
  TENANT ||--o{ COMMUNICATION_LINE : opera
  COMMUNICATION_LINE ||--o{ CONVERSATION : contiene
  CONTACT ||--o{ CONVERSATION : participa
  CONVERSATION ||--o{ MESSAGE : contiene
  CONVERSATION ||--o{ TICKET : agrupa
  COMMUNICATION_LINE ||--o{ CAMPAIGN : despacha
```

Se propone un único esquema de aplicación. Los catálogos de plataforma tienen grants de lectura restrictivos. Identidad global conserva usuarios y sesiones. Configuración, roles, equipos, CRM y atención llevan `tenant_id` obligatorio. Infraestructura que almacena payload empresarial también lleva el identificador, mientras los registros técnicos de resolución guardan los campos mínimos descritos en seguridad. La taxonomía convencional de tipos, claves, defaults y estados de las nuevas entidades vive en los [contratos del núcleo](../02-core/TENANT_CORE_DESIGN.md). [Datos actuales](../../../backend/prisma/schema.prisma) · [Matriz](TABLE_CLASSIFICATION.md)

| Agregado | Referencias a preservar y reforzar |
|---|---|
| CRM | Contacto, tags y eventos retienen sus relaciones; la geografía compartida usa FK global de catálogo. La participación se ata al mismo evento y empresa. |
| Equipos | Membresía y asignaciones apuntan al departamento empresarial. Horarios e intervalos son hijos compuestos. Los slugs quedan acotados a empresa. |
| WhatsApp | Las FK tenant/línea/conversación y sus invariantes se especifican en el [diseño WhatsApp](../04-whatsapp/DATABASE_DESIGN.md). |
| IA | Agentes, tópicos, prompts y tools pertenecen a una empresa. La relación agente–tópico valida el prompt de ese tópico. Runs validan conversación, línea, contacto y agente, y calls validan run y tool. |
| Notificaciones y trabajos | Las proyecciones validan referencias disponibles a conversación/ticket/línea. Lecturas y preferencias pertenecen a la membresía. El estado que se recupera o publica conserva claves de contexto tipadas. |

Los hijos que replican `tenant_id`, línea o conversación validan esa redundancia por FK y se crean desde el recurso ya verificado. Las columnas de alcance deben ser inmutables en runtime. Los cambios de propiedad o de línea activa se representan mediante operaciones explícitas de baja y nueva alta, con auditoría. Las sustituciones de relaciones incompletas se detallan en la [matriz](TABLE_CLASSIFICATION.md) y la [estrategia de migración](MIGRATION_STRATEGY.md).
