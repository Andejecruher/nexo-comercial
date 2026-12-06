# Hoja de ruta

**Estado de Fase 01: incompleta; NO-GO para la Fase 02.** La [remediación](../08-phase-01/SECURITY_REMEDIATION_REPORT.md) contiene el alta no verificada y corrige el control de carreras y la separación de identidades. Falta recuperar desde el cliente una revocación cuyo primer logout falló. Consultar el [informe](../08-phase-01/PHASE_01_REPORT.md) y [pruebas](../08-phase-01/TEST_RESULTS.md).

**Pruebas funcionales locales:** el [entorno Docker SaaS](../../saas-local.md) ejecuta el checkpoint de la Fase 04 con datos ficticios, Pub/Sub emulado y WhatsApp simulado. No constituye validación real de Meta, no cierra los casos reales pendientes y no habilita la Fase 05 ni un despliegue.

| Fase | Resultado esperado y orden | Puerta de salida |
|---|---|---|
| 00 · Auditoría | Evidencia actual, inventario, contratos por dominio y pruebas planificadas. | Documentación validada. Fase 01 requiere aprobación explícita. |
| 01 · Núcleo y primer dominio | Base nueva con roles DB, RLS/núcleo SaaS y una ruta vertical de CRM. Extender dentro de la fase, con gates, a geografía, equipos, contactos, eventos y configuración IA; exportación acotada cuando sus controles de entrega estén listos. Branding mínimo e identidad/login seleccionable. | Pruebas de dos empresas, pool, grants y auditoría superadas. La base nueva permanece aislada de ingress y workers WhatsApp actuales. [Plan 01](PHASE_01_PLAN.md) |
| 02 · WhatsApp y atención | Líneas, registro y credenciales, conversación/meta, tickets, mensajes, adjuntos, webhooks/estados. Luego batching/colas de procesamiento, salida e IA, bulk y realtime con audiencia empresarial. Validar circuito completo en fixtures. | [Matriz de preservación](../04-whatsapp/PRESERVATION_MATRIX.md) y pruebas de dos tenants/cuatro líneas, incluyendo fallo de worker y estados tardíos. |
| 03 · Campañas y plantillas | WABA y plantillas, CSV y consentimiento, media, despacho y callbacks. Validar alcance antes de despacho. | Regresión de campañas y sondas con mocks/sandbox autorizados. |
| 04 · Activación progresiva | Aprovisionamiento y pilotos con datos nuevos, revisión de retención, privacidad y operación. Corte por integración con aprobación operativa. | Observabilidad de backlog, tiempos de ACK, reintentos/DLQ, errores de integridad y permisos. Procedimiento de reversión por integración probado. |

Cada fase conserva el despliegue anterior como referencia separada y deja evidencias de prueba. Sucursales, dominios y pagos se planificarán después. El despliegue multi-tenant de WhatsApp depende de culminar las fases de preservación y campañas. [Línea base SQL](../01-database/MIGRATION_STRATEGY.md) · [Entradas actuales](../../../backend/src/routes/index.ts) · [Worker](../../../backend/src/worker.ts)
