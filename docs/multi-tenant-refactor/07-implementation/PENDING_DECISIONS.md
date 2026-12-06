# Decisiones pendientes

Las decisiones aprobadas están en [arquitectura](../00-architecture/ARCHITECTURE_DECISIONS.md). Las siguientes resuelven contratos de implementación y producto.

## Decisiones implementadas en Fase 01; verificación de cierre pendiente

| Decisión | Alcance aprobado | Pendiente de demostrar |
|---|---|---|
| D01 · Selección de empresa | Identidad global y selección por `X-Tenant-Id` en cada solicitud; la cabecera no autoriza. | Evidencia de membresía, contexto y cambio de empresa en [pruebas](../08-phase-01/TEST_RESULTS.md). |
| D02 · Planes | Catálogo idempotente `starter`, `business` y `pro`, con disponibilidad técnica independiente del derecho contractual. | Límites y vigencia del catálogo, módulos bloqueados y ausencia de acceso por rutas asíncronas. |
| D03 · Privilegios DB | Roles separados de migración, runtime, workers y plataforma, con privilegio mínimo. | Consultas reales bajo runtime sin propiedad, superusuario ni `BYPASSRLS`, y mecanismos limitados antes del contexto. |
| D04 · Contactos | Conservar `Citizen` y `citizens` para compatibilidad inicial; contratos nuevos pueden usar Contact. | Unicidad por empresa, claves compuestas y preservación de dependencias. |

La aplicación incorpora estas decisiones en el perfil SaaS. Consultar [registro](../08-phase-01/IMPLEMENTATION_LOG.md) y [límites](../08-phase-01/REMAINING_RISKS.md); una implementación existente no sustituye la aceptación de seguridad.

## Detalles de diseño y operación aún abiertos

| Cuándo | Decisión | Propuesta inicial y evidencia necesaria |
|---|---|---|
| En Fase 01 | Entrada por slug y enlaces existentes | El slug puede identificar la entrada pública; el contexto autorizado se resuelve por solicitud. Confirmar enlaces, redirects e invitaciones. [Login actual](../../../frontend/app/(auth)/login/page.tsx) |
| Antes de Fase 01 | Catálogo comercial, límites, vigencia y suspensión | Versiones inmutables de planes. Definir capacidad mínima, límite por módulo y efectos sobre pendientes, lecturas, webhooks y marca. [Planes](../02-core/PLANS_AND_MODULES.md) |
| Antes de Fase 01 | Granularidad de cuentas y credenciales DB | Identidades separadas y funciones de discovery/reconciliación mínimas. Confirmar proveedor, pooling, despliegue de roles y condiciones de operaciones de plataforma auditadas. [Conexión actual](../../CLOUD_SQL_CONNECTION.md) |
| Antes de Fase 01 | Identidad, privacidad y compatibilidad de Contact | Confirmar alta/invitación de usuario existente, reglas de registro con colonia, tratamiento de CURP, consumidores externos, geografía compartida y copy de privacidad. [Transformación](../00-architecture/MODULE_DEPENDENCIES.md#transformación-comercial) |
| En Fase 01 antes de publicar branding | Slug de entrada, visibilidad y defaults visuales | Opt-in de publicación, soporte limitado, revisión de contraste y política de assets/TTL. [Branding](../03-branding/TENANT_BRANDING_DESIGN.md) |
| Antes de Fase 02 | ACL por línea | Confirmar si los campos de departamento y el scope de asignación cubren el producto. En caso de excepciones por persona, acordar precedencia y revocación antes de tabla adicional. [Aislamiento WhatsApp](../04-whatsapp/TENANT_ISOLATION_DESIGN.md) |
| Antes de Fase 02 | Identidad de app Meta, WABA y credenciales | Definir si cada WABA activa debe tener propietario exclusivo o requiere asignación explícita de plantilla/línea en otra relación, si una app puede servir a varios tenants y cómo manejar sobres mixtos. Preferir ownership inequívoco y callback por integración. [Webhook](../04-whatsapp/WEBHOOK_ROUTING.md) |
| Antes de Fase 02 | Tratamiento de conversaciones legítimamente sin línea y paridad de espejo | Revisar consumidores existentes, incluida compatibilidad de SQL de lock, y confirmar cómo demostrar inmutabilidad y cuándo retirar el espejo. [Diseño DB WhatsApp](../04-whatsapp/DATABASE_DESIGN.md) |
| Antes de Fase 02 | Drenaje y compatibilidad de tareas, políticas de retención | Determinar checkpoints de jobs, recibos/locks vencidos, replay y retención de snapshots, logs, IA y media. Acordar si se invalidan o reconcilian jobs pendientes al suspender línea o empresa. [Procesamiento](../04-whatsapp/EVENT_PROCESSING.md) |
| Antes de Fase 03 | Entrega de media de campañas y consentimiento | Probar media ID de Meta o URL corta en sandbox, TTL de recuperación, CSV y evidencia de opt-in. [Campañas](../04-whatsapp/CAMPAIGN_PRESERVATION.md) |
| Antes de piloto | Consumidores externos y operación | Inventariar integraciones y enlaces existentes con propietarios. Acordar ventana de corte, observabilidad, recurso de reversión y proceso de suspensión. [Plan de migración](../01-database/MIGRATION_STRATEGY.md) |
