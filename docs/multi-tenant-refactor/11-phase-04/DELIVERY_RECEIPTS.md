# Recibos de entrega de WhatsApp SaaS

Los recibos firmados se confirman después de persistir el Inbox. El procesador de simulación aplica cada recibo únicamente a un mensaje saliente de una conversación cuyo despacho simulado ya fue confirmado. No usa identificadores legacy, de campañas ni de envíos con resultado desconocido.

## Vinculación y recuperación

1. El adaptador conserva tenant, integración, cuenta de WhatsApp, línea, teléfono del destinatario, identificador externo del mensaje, estado, instante del proveedor e identificador del evento cuando existe. El Inbox deduplica por ámbito, destinatario e identidad del evento; en ausencia de un ID del evento usa estado e instante.
2. El procesador vuelve a validar el vínculo actual de la línea y localiza un solo despacho aceptado por tenant, integración, línea, identificador externo y teléfono del destinatario fijado al encolar. Los cambios posteriores del teléfono en el CRM no reasignan el recibo. El Inbox de otros tenants y líneas nunca interviene.
3. Un recibo adelantado al registro del resultado del despacho permanece pendiente. El worker puede recuperarlo sin una notificación nueva. Después de 16 intentos con espera exponencial limitada a cinco minutos, se conserva como `unmatched`; no se inventa un mensaje ni se cambia a un destinatario alternativo.

## Estados

La precedencia es `sent < failed < delivered < read`. La confirmación positiva posterior puede superar un fallo, pero un fallo tardío nunca revoca una entrega ni una lectura confirmada. Una repetición o un estado de menor precedencia se registra como procesado sin insertar otro estado ni emitir otro cambio. Las marcas de tiempo originales se conservan en el historial y no deciden la precedencia.

El estado del mensaje, el evento mínimo de actualización y el consumo del recibo comparten una transacción. La fila del Inbox y la conversación se bloquean durante la aplicación; el procesador no retiene una concesión entre transacciones ni permite una confirmación tardía. La simulación necesita la habilitación expresa de recepción. Legacy y campañas quedan fuera de este flujo.
