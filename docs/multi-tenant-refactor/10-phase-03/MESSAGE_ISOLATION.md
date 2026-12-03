# Mensajes, idempotencia y estados

`messages` define la dirección y tipo compatibles con los valores legacy, cuerpo de texto y metadatos JSON de importación. El runtime no puede leer el JSON interno, la clave de idempotencia ni el identificador externo directamente. Guardar mensajes no es una operación HTTP y no emite eventos.

Un WAMID y una clave de idempotencia se reivindican dentro de la línea, no del contacto ni del perfil entero. Dos líneas pueden tener el mismo valor sin compartir mensajes. Cada estado es un registro vinculado por `(tenant_id,line_id,conversation_id,message_id)`, deduplicado por `event_key` dentro del mensaje. Los próximos recibos deberán identificar primero la línea y después el mensaje de esa línea, en una transacción con autoridad confiable. No se monta un webhook para procesarlos.

La consulta usa orden descendente por fecha inmutable e ID, con cursor validado dentro del mismo alcance. La lista devuelve el ticket asociado, los últimos 20 estados y hasta 50 adjuntos por mensaje; no expone tokens, claves de objetos ni IDs de proveedor. Véase [contrato HTTP](API_CONTRACTS.md).
