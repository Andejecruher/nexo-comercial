# Despacho simulado y resultados desconocidos

El mensaje, el vínculo con el ticket y el trabajo se escriben juntos. La clave de solicitud se acota por empresa, línea y membresía; reutilizarla con otro contenido o conversación se rechaza. La línea se toma de la conversación y nunca del teléfono. Se conserva el destinatario con el trabajo: si el contacto cambia antes de iniciar el despacho, no se redirige el envío.

La simulación admite sólo texto de respuesta. Se revalida la ventana de 24 horas al encolar y al iniciar el intento. Fuera de ella no se admiten textos libres ni se activan plantillas. Véase la [Política de mensajes de WhatsApp Business](https://business.whatsapp.com/policy/preview?lang=es_LA).

| Resultado | Efecto |
| --- | --- |
| Aceptado en simulación | Se fija el ID externo simulado y se registra el estado inicial. |
| Rechazo confirmado | Termina sin reintento automático. |
| Fallo transitorio sin aceptación | Backoff acotado; como máximo cinco intentos. |
| Se agotan los intentos sin aceptación o vence el último lease antes del despacho | `retry_exhausted`, distinto de un rechazo del proveedor. Los estados históricos no se reclasifican. |
| Resultado desconocido, vence el plazo del proveedor o vence el lease después de autorizar el intento | Queda desconocido; no se reenvía automáticamente. Requiere conciliación. |

Cada intento concede al adaptador simulado hasta **5 segundos** de espera, frente a un lease de 30 segundos. Al vencer el plazo, el worker registra `unknown` con el token del intento y notifica la cancelación al adaptador. La decisión no depende de que éste acepte la cancelación: una respuesta tardía no modifica el trabajo ni origina un reenvío. Si el registro no llega a confirmarse, el recuperador existente deja el intento vencido como desconocido.

El sondeo mantiene un trabajo activo por etapa. Una espera en despacho no detiene lotes, recibos ni medios. El bombeo manual comparte un trabajo de la misma etapa si coincide con un sondeo; la siguiente pasada recupera trabajo todavía pendiente. El cierre detiene el sondeo y espera el trabajo ya iniciado; el dueño del perfil no debe invocar el bombeo manual después de detenerlo.

## Qué se cancela y cómo se recupera

| Frontera | Límite o recuperación |
| --- | --- |
| Adquisición de conexión | Prisma acota la admisión a 1 s. Si no hay conexión, esa operación no inicia. |
| Consulta y transacción | PostgreSQL cancela locks a los 500 ms y sentencias a los 1.500 ms. Prisma limita la transacción a 2 s; PostgreSQL también protege sesiones que quedan inactivas dentro de la transacción. Los parámetros son locales a la transacción y no cambian el pool ni la instancia. |
| Proveedor | Los 5 s se miden fuera de la transacción. El vencimiento fija la decisión local antes de notificar el aborto. No supone que un efecto externo se haya cancelado. |
| Escritura fallida o commit sin confirmación al cliente | Un error de escritura revierte el cambio si no se confirmó. Si no se conoce el commit, manda el estado durable: `accepted` no se repite; un `sending` vencido se recupera como `unknown`, nunca como reintento. Un token vencido no puede finalizar. |

El plazo de la consulta y la admisión del pool se reprodujeron con PostgreSQL real. La pérdida de confirmación se inyectó después de un commit real; no fue una prueba de partición de red ni una garantía de plazo bajo suspensión del proceso.

La reautorización antes del intento verifica sesión, membresía, rol, línea, integración, plan y control operativo. La confirmación requiere el token vigente. El adaptador simulado no abre conexiones ni usa credenciales Meta. No hay promesa de entrega exactamente una vez; una revocación no revierte un efecto externo ya autorizado.

Referencias: [migración 10](../../../backend/prisma/saas/migrations/00000000000010_whatsapp_simulated_send/migration.sql), [recuperación en migración 14](../../../backend/prisma/saas/migrations/00000000000014_whatsapp_dispatch_recovery/migration.sql) y [puerto simulado](../../../backend/src/saas/whatsapp-events/send.ts).
