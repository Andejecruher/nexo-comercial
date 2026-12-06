# Contratos que deberá consumir la Fase 04

No se implementa ni se activa ningún punto de esta tabla en Fase 03.

| Productor/consumidor | Contrato de entrada y condición previa |
|---|---|
| Resolución webhook / Inbox | Resolver HMAC y encontrar WABA/línea bajo autoridad única; persistir `(tenantId,lineId)` derivado por el servidor. Identidad de entrada por línea y WAMID. No usar valores de tenant del cliente ni montaje automático del resolver. |
| Batching / Claims | Aislar ventana y lock por `(tenantId,lineId,contactId)` o teléfono normalizado dentro de esa línea; la generación forma parte del claim. Trasladar predecessor, reaper y token de fencing al mismo scope. Los claims legacy sólo llevan teléfono/generación. |
| Ticket / Mensaje / Outbox | Transacción propia del escritor autorizado, no del rol de consulta. FK por tenant/línea/conversación, propiedad de la línea revalidada, clave de idempotencia por línea. Despacho externo fuera de la transacción; confirmar con token de claim y política de entrega ambigua. |
| Recibos | Lookup por tenant/línea/ID externo, después validar mensaje y estado. Dedupe por mensaje y evento. Implementar orden de estado y tratamiento de recibos tardíos antes de conectarlos. |
| WebSocket y replay | Audiencia autorizada por entidad y grant de línea, revocación en el servidor, contrato `(tenantId,lineId,conversationId,realtimeVersion)` y publicación sólo tras commit. Sin suscripción por UUID externo ni relay legacy. |
| IA, handoff, bulk y medios | Definir autoridad de ejecución separada de la de consulta. Importar destinatarios de departamento aislados, tratar leases por token y versionado, y revisar cada efecto externo. Ningún job legacy se conecta a estas tablas. |

Pendientes antes de considerar tráfico real: rol escritor mínimo (sin migrator en runtime), pruebas de replay/fencing, conciliación de IDs y reconciliación de adjuntos/credenciales. [Flujos legacy](../04-whatsapp/EVENT_PROCESSING.md) · [Concurrencia](../04-whatsapp/CONCURRENCY_ANALYSIS.md).
