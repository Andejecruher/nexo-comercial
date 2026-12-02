# Informe de auditoría · Fase 00

Nexo Comercial ya dispone de contactos, CRM, tickets, atención por departamento, campañas de WhatsApp, agentes IA y proyecciones realtime reutilizables. El diseño separa identidad de membresía e introduce aislamiento en repositorios y PostgreSQL, preservando contratos de línea, conversación, colas y campañas. Las tablas de campaña examinadas corresponden a WhatsApp y siguen en uso. [Dependencias](00-architecture/MODULE_DEPENDENCIES.md) · [Arquitectura objetivo](00-architecture/TARGET_ARCHITECTURE.md)

## Estado del repositorio

Rama `work`, commit `147edece2dcd7f7b22e9b62979e4434436ef9d9e`, árbol limpio al inicio. La línea base actual ya consolida 78 migraciones históricas en 60 SQL activos. El inventario identificó 58 modelos y 58 tablas de aplicación, sin contar `_prisma_migrations`. La clasificación es 3 GLOBAL, 4 IDENTITY, 33 TENANT, 6 TENANT_USER, 12 SYSTEM y 0 LEGACY activas. Varias filas SYSTEM contienen datos empresariales y requieren RLS. El catálogo físico no contiene actualmente RLS. [Arquitectura actual](00-architecture/CURRENT_ARCHITECTURE.md) · [Matriz](01-database/TABLE_CLASSIFICATION.md) · [Comparación anterior](../database-refactor/DATABASE_SCHEMA_COMPARISON.md)

## Hallazgos prioritarios

| Severidad | Hallazgo y consecuencia para SaaS |
|---|---|
| CRITICAL | Falta frontera de tenant en datos, relaciones y autorización. La versión actual no puede separar dos empresas dentro de la misma base. [R1](05-security/CROSS_TENANT_RISKS.md) |
| CRITICAL | Ciertas emisiones realtime llegan al namespace admin. Ese fanout debe sustituirse por audiencias verificadas antes de habilitar dos tenants. [R2](05-security/CROSS_TENANT_RISKS.md) |
| HIGH | Batching comparte ventana, claim, lock y recuperación por teléfono. El orquestador separa fragmentos de IA por línea, pero una demora o fallo sigue afectando a otros grupos del claim. [Concurrencia](04-whatsapp/CONCURRENCY_ANALYSIS.md) |
| HIGH | Estados de chat y reacciones hacen lookup por WAMID y los recibos de chat pierden línea al parsear. El outbox puede resolver por default global cuando falta contexto. [Webhook](04-whatsapp/WEBHOOK_ROUTING.md) · [R4](05-security/CROSS_TENANT_RISKS.md) |
| HIGH | El phone ID efectivo y el identificador externo pueden divergir, las mutaciones de línea devuelven campos cifrados en el modelo completo, y la campaña usa URLs públicas para medios. El alcance técnico y externo necesita controles específicos. [Diseño DB WhatsApp](04-whatsapp/DATABASE_DESIGN.md) · [Seguridad](05-security/TENANT_SECURITY_DESIGN.md) |

Las severidades califican el riesgo de habilitar SaaS sobre el código actual. Las colisiones de clave, los predicados y el fanout se comprobaron en fuentes. El impacto en una instalación desplegada queda fuera de la evidencia de Fase 00. [Registro de riesgos completo](05-security/CROSS_TENANT_RISKS.md)

## Garantías que debe conservar el cambio

Canonicalización y reapertura por línea, historia, ticket activo único, trigger vigente y herencia de línea para el lock FSM, optimistic locking, handoff, bot guard y leases. Mantener recepción antes de ACK, replay/recuperación, orden de mensajes, batching por alcance, idempotencia, reintentos, resultado incierto, callbacks, media, bulk y publicación después de commit. Para campañas, conservar importación, consentimiento, mapeos, snapshot, concurrencia y estados. [Flujos](04-whatsapp/CURRENT_ARCHITECTURE.md) · [Preservación](04-whatsapp/PRESERVATION_MATRIX.md) · [Campañas](04-whatsapp/CAMPAIGN_PRESERVATION.md)

## Propuesta y validación

Base PostgreSQL nueva y compartida, Prisma, FK compuestas y RLS. Roles por membresía, permisos y capacidad por plan. Registro mínimo de integraciones para derivar empresa y línea; contexto transaccional para datos y workers. Propuesta de batching por tenant, línea y teléfono. Branding 1:1 y por slug con proyección pública, reutilizando tokens y componentes actuales. [Seguridad](05-security/RLS_POLICIES.md) · [Flujos asíncronos](04-whatsapp/EVENT_PROCESSING.md) · [Branding](03-branding/TENANT_BRANDING_DESIGN.md)

Pasaron `prisma validate`, 207 pruebas en 18 suites de backend y 73 pruebas en 6 suites de frontend. Se cotejaron esquema y DDL en análisis estático. Las suites PostgreSQL quedaron fuera de esta ejecución porque el bootstrap relevante aplica las migraciones activas. El catálogo observado en entornos desplegados, consumidores externos y comportamiento real de Meta quedan fuera de lo verificado. La Fase 00 no creó ni ejecutó migraciones, no consultó producción y no alteró aplicación ni configuración. [Validaciones](06-testing/REGRESSION_BASELINE.md)

La Fase 01 propone aprovisionar el núcleo en una base aislada, demostrar RLS con dos empresas, introducir membresías y un corte vertical de contactos/etiquetas, y validar selección y branding. Antes de iniciarla deben acordarse contratos de selección de tenant, planes, credenciales de ejecución y compatibilidad de Contact. ACL de línea, ownership WABA, manejo de tareas pendientes y entrega de media tienen gates posteriores. [Plan de Fase 01](07-implementation/PHASE_01_PLAN.md) · [Decisiones pendientes](07-implementation/PENDING_DECISIONS.md) · [Índice de entregables](README.md)
