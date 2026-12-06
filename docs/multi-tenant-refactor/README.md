# Nexo Comercial · Fase 00 multi-tenant

Auditoría y diseño sobre el commit `147edece2dcd7f7b22e9b62979e4434436ef9d9e` de la rama `work`. El estado actual se deriva del esquema, las migraciones activas y los puntos de entrada ejecutables. Las pruebas de Fase 00 y las de la consolidación histórica se identifican por separado. [Resumen ejecutivo](AUDIT_REPORT.md) · [Historial de migraciones activo](../../backend/prisma/docs/MIGRATION_HISTORY.md)

**Roadmap vigente de WhatsApp SaaS:** [Fases 02–04 y puertas de avance](10-phase-03/ROADMAP_PHASE_03.md).

| Dominio | Documentos |
|---|---|
| Arquitectura | [Decisiones](00-architecture/ARCHITECTURE_DECISIONS.md) · [Actual](00-architecture/CURRENT_ARCHITECTURE.md) · [Objetivo](00-architecture/TARGET_ARCHITECTURE.md) · [Dependencias y transformación comercial](00-architecture/MODULE_DEPENDENCIES.md) |
| Base de datos | [Clasificación de 58 tablas](01-database/TABLE_CLASSIFICATION.md) · [Esquema objetivo](01-database/TARGET_DATABASE_SCHEMA.md) · [Restricciones e índices](01-database/CONSTRAINTS_AND_INDEXES.md) · [Línea base futura](01-database/MIGRATION_STRATEGY.md) |
| Núcleo SaaS | [Tenant y auditoría](02-core/TENANT_CORE_DESIGN.md) · [Identidad y RBAC](02-core/IDENTITY_AND_RBAC.md) · [Planes y módulos](02-core/PLANS_AND_MODULES.md) |
| Branding | [Diseño](03-branding/TENANT_BRANDING_DESIGN.md) · [Frontend](03-branding/FRONTEND_INTEGRATION.md) |
| WhatsApp | [Flujos actuales](04-whatsapp/CURRENT_ARCHITECTURE.md) · [Preservación](04-whatsapp/PRESERVATION_MATRIX.md) · [Aislamiento](04-whatsapp/TENANT_ISOLATION_DESIGN.md) · [Modelo DB](04-whatsapp/DATABASE_DESIGN.md) · [Procesamiento](04-whatsapp/EVENT_PROCESSING.md) · [Webhooks](04-whatsapp/WEBHOOK_ROUTING.md) · [Campañas](04-whatsapp/CAMPAIGN_PRESERVATION.md) · [Concurrencia](04-whatsapp/CONCURRENCY_ANALYSIS.md) |
| Seguridad | [Diseño y recursos externos](05-security/TENANT_SECURITY_DESIGN.md) · [RLS](05-security/RLS_POLICIES.md) · [Hallazgos y severidad](05-security/CROSS_TENANT_RISKS.md) |
| Pruebas | [Línea base ejecutada](06-testing/REGRESSION_BASELINE.md) · [Regresión WhatsApp](06-testing/WHATSAPP_REGRESSION_TESTS.md) · [Aislamiento](06-testing/TENANT_ISOLATION_TESTS.md) |
| Implementación | [Hoja de ruta](07-implementation/ROADMAP.md) · [Plan de Fase 01](07-implementation/PHASE_01_PLAN.md) · [Decisiones pendientes](07-implementation/PENDING_DECISIONS.md) |

La Fase 00 entrega documentación. La Fase 01 comienza tras aprobación explícita y se desarrolla en una base nueva. [Esquema de referencia](../../backend/prisma/schema.prisma)
