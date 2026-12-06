# Inbox durable y deduplicación

`whatsapp_inbox` usa empresa, línea, tipo, identificador externo y clave de evento. Un WAMID repetido en otra línea tiene otra identidad. Los recibos incluyen el destinatario normalizado y el ID del evento, o el estado y timestamp si no hay ID. La duplicación de una entrega no asigna otro elemento de lote.

La recepción y la asignación a una ventana se confirman en la misma transacción. Los avisos Pub/Sub son señales sin autoridad ni carga empresarial. Aunque el broker pierda avisos, desconozca el trabajo, o no esté disponible, el barrido de PostgreSQL lo recupera. El runtime HTTP no puede consultar el Inbox directamente y el worker dispone sólo de rutinas específicas.

Referencias: [migración 07](../../../backend/prisma/saas/migrations/00000000000007_whatsapp_simulated_inbox/migration.sql) y [perfil simulado](../../../backend/src/saas/whatsapp-events/simulation.ts).
