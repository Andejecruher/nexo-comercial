# Procesamiento de WhatsApp en el perfil SaaS

El perfil legacy conserva sus entradas, workers y canales de eventos. La simulación SaaS usa el resolver firmado de Fase 02 y los contratos de escritura de Fase 03; no hereda el alcance global del teléfono ni las rutas de campañas e IA.

## Inventario y límite de reutilización

| Tramo | Implementación de referencia | Decisión para SaaS |
| --- | --- | --- |
| Webhook e Inbox | `resolveWhatsAppWebhook` verifica HMAC y recibe la posición de cada cambio. El controlador legacy usa WAMID global para algunas comprobaciones. | Usar el resolver sin montar el controlador legacy. Derivar el alcance de cada cambio firmado y deduplicar por empresa, línea y evento. |
| Ventanas y claims | `InboxProcessorService` usa claims legacy por teléfono/generación y separa líneas más tarde en la orquestación. | Acotar ventana, predecesor, token de fencing y recuperación antes de orquestar: empresa, línea, teléfono normalizado y generación. |
| Conversación, mensajes, tickets y asignación | Fase 03 aporta `ensure_canonical_conversation`, `ensure_active_conversation_ticket`, versiones, FK compuestas y permisos de consulta. | Reutilizar esos contratos dentro de una transacción que confirma el claim y sus efectos juntos. Una asignación no es un grant de línea. |
| Despacho y recibos | `OutboxProcessorService` distingue algunos resultados inciertos. Los estados del parser legacy no conservan sistemáticamente la línea. | Enlazar el trabajo al mensaje y su línea persistida; separar reintentos seguros de resultados desconocidos. No buscar recibos por WAMID global. |
| Multimedia | El adjunto de Fase 03 sólo expone metadatos. El fallback legacy por ID no incluye empresa. | Resolver el archivo con la identidad persistida del adjunto y de su línea. No reutilizar fallback por ID ni aceptar URL de origen del webhook. |
| Realtime | El relay legacy tiene emisiones administrativas globales. | Las notificaciones de broker sólo despiertan lectores. La versión y la autorización vigente se resuelven en la base; no se difunde el contenido privado a salas globales. |

## Propagación de autoridad

Un cambio firmado identifica aplicación, WABA y línea. La persistencia vuelve a comprobar esa asociación con los registros de la base, en lugar de aceptar un identificador de empresa del cuerpo. Un wake-up no concede autoridad ni reemplaza el barrido duradero. El trabajo se vuelve a resolver desde su fila persistida y conserva el alcance compuesto en todos sus efectos. Despacho operativo, medios y publicación tienen límites independientes y no se habilitan por activar una línea.

Campañas e IA no pueden consumir una ruta paralela ni el callback de simulación. Las futuras fases deben identificar el actor (humano o servicio), comprobar su capacidad y pasar por la misma frontera de línea, persistencia, idempotencia y despacho. Este contrato no habilita ninguno de esos consumidores.
