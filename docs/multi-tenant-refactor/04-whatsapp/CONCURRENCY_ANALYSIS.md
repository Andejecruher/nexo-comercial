# Concurrencia WhatsApp

## Hecho verificado en el código

`BatchWindow` tiene PK `phone`, y `BatchWindowClaim` tiene PK `(phone,batch_generation)`. `InboxProcessorService.enqueue` llama `upsertBatchWindow(parsedMessage.phone,inboxEventId)`. El INSERT usa `ON CONFLICT (phone)`. `processBatch` y eager ingestion usan el advisory lock transaccional `inbound:<phone>`. La consulta de predecesor, asignación de membresía, drenaje, finalización, retry y recuperación filtran por teléfono y generación, sin línea. El dispatcher envía `{phone,generation}`; el reconciler recompone esas mismas claves. Las filas se drenan en orden `created_at,id`. [DDL 05](../../../backend/prisma/migrations/00000000000005_create_batch_window_claims/migration.sql) · [DDL 06](../../../backend/prisma/migrations/00000000000006_create_batch_windows/migration.sql) · [Procesador](../../../backend/src/services/events/inbox-processor.service.ts) · [Ingreso](../../../backend/src/services/ingress/inbound-ingestion.service.ts) · [Reconciler](../../../backend/src/services/tasks/background-task-reconciler.service.ts)

`handleInboundBatch` agrupa por `phoneNumberId` antes de persistir/reutilizar y pasar texto a la FSM, y comprueba que cada mensaje reutilizado pertenezca a la conversación calculada, además de vincular la línea de la conversación. Es una protección funcional del turno. Los grupos se procesan secuencialmente dentro del claim compartido. Dentro de un grupo, quedan los locks de FSM, optimistic locking y guards de bot. [Orquestador](../../../backend/src/services/orchestrator/message-orchestrator.service.ts) · [Lease FSM](../../../backend/src/services/fsm-lock.service.ts)

## Efectos y pruebas pendientes

| Severidad | Consecuencia derivada | Límite de la evidencia |
|---|---|---|
| HIGH | Tráfico del mismo número en dos líneas comparte debounce, tope, generación y predecessor. Una línea puede demorar la otra aun con conversaciones separadas. | La colisión de clave y predicados se verificó estáticamente. Medir latencia en PostgreSQL aislado. |
| HIGH | Un error en un grupo afecta retry o DLQ del claim conjunto. Ya pudieron persistirse mensajes o ejecutarse acciones en grupos anteriores. | El handler marca filas según token de la misma generación. Probar alcance del replay y efectos de tools antes de modificar el mecanismo. |
| HIGH | Un lease vencido permite otro claim; la versión y los locks impiden determinadas carreras, pero no garantizan ejecución única de efectos externos. | Probar worker pausado y posterior reanudación en presencia de takeover y handoff. Añadir fencing de persistencia donde se verifique necesario. |
| HIGH | Los recibos de chat pierden el alcance de línea en el parser. Los lookups globales por WAMID y locks de entrega/reacción no prueban pertenencia en cada mutación. | Riesgo al incorporar múltiples empresas. Probar IDs sintéticos compartidos y verificar rechazos antes de activar la integración. |
| MEDIUM | Default global y cachés prolongan el efecto de una credencial o configuración obsoleta si cambia una línea. | Revisar rotación y resolución coherente con cambios concurrentes de configuración. [Resolver](../../../backend/src/services/whatsapp/whatsapp-line-config.resolver.ts) |

La propuesta de alcance íntegro y los lugares que deben cambiar están en [procesamiento de eventos](EVENT_PROCESSING.md). La [regresión WhatsApp](../06-testing/WHATSAPP_REGRESSION_TESTS.md) fija barreras, relojes, pruebas de crash y los resultados que se compararán. El modo sin batching también requiere validación de alcance, porque usa leases por fila y lookup de conversación/mensaje.
