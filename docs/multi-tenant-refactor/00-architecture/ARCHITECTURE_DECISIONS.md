# Decisiones de arquitectura

| Estado | Decisión | Implicación verificable |
|---|---|---|
| Aprobada | Base PostgreSQL nueva, esquema compartido y Prisma | Generar una línea base para bases vacías. Los registros históricos quedan fuera de la carga. [Línea base activa](../../../backend/prisma/docs/MIGRATION_HISTORY.md) |
| Aprobada | `tenant_id`, FK compuestas y RLS | Cada recurso empresarial tiene alcance explícito. Las FK también validan contexto de línea y conversación cuando corresponde. [Esquema actual](../../../backend/prisma/schema.prisma) |
| Aprobada | Identidades globales y roles en membresías | Reutilizar sesiones y credenciales. Trasladar rol y equipo a la empresa. [AuthService](../../../backend/src/services/auth.service.ts) |
| Aprobada | Módulos por plan y branding independiente | Un permiso habilita una acción únicamente si el módulo está disponible para la empresa. [Catálogo actual de permisos](../../../backend/prisma/seed/core/permissions.seed.ts) · [Diseño SaaS](../02-core/PLANS_AND_MODULES.md) |
| Aprobada | Monolito modular, WhatsApp crítico y multilínea | API, worker y relay pueden desplegarse por separado, con la misma lógica de dominio. Preservar campañas. [Worker](../../../backend/src/worker.ts) · [Relay](../../../backend/src/realtime-relay.ts) |
| Aprobada | Retiro exclusivamente electoral | Conservar perfiles, atención, eventos reutilizables, campañas y almacenamiento genérico. Sucursales, dominios personalizados y pagos corresponden a fases posteriores. [Retiro previo](../../../odd/tasks/remove-campaign-modules.md) |
| Propuesta | Fuente de línea en `Conversation`, con espejo protegido si sigue siendo útil | Mantener dos índices parciales y el historial. Comparar la compatibilidad con el SQL del lock y los casos nulos. [Diseño](../04-whatsapp/DATABASE_DESIGN.md) |
| Propuesta | Resolución previa con registro técnico mínimo y transacciones por empresa | API, webhook y tareas tienen puntos de entrada independientes con el mismo contrato de contexto. [RLS](../05-security/RLS_POLICIES.md) · [Webhook](../04-whatsapp/WEBHOOK_ROUTING.md) |

Las propuestas abiertas y sus criterios de elección se mantienen en [decisiones pendientes](../07-implementation/PENDING_DECISIONS.md).
