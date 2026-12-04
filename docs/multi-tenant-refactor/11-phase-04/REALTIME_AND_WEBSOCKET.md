# Realtime SaaS: invalidaciones por línea y conversación

La simulación SaaS notifica cambios mediante Socket.IO **sin enviar contenido de conversaciones**. Cada instancia vuelve a autorizar a cada destinatario en PostgreSQL y envía la notificación únicamente a su socket. La lectura de mensajes, adjuntos y otros datos privados sigue en el HTTP autenticado de Fase 03. El flujo no cambia el servidor ni las salas administrativas legacy.

## Suscripción y lectura

1. Abrir Socket.IO en `/api/saas/whatsapp/realtime` con transporte `websocket` y `auth: { accessToken }`. Debe ser un token de acceso SaaS vigente; no se toma la identidad, la empresa ni la línea de una cookie o de la URL.
2. Para la bandeja, emitir `whatsapp:subscribe-line` con `{ tenantId, lineId }`. Esperar `{ ok: true }` y refrescar por HTTP, incluso si aún no existe ninguna conversación. `whatsapp:line-changed` contiene únicamente esos dos identificadores y provoca una lectura autenticada de la línea vigente. No contiene recuentos, tipo de evento ni ID de conversación.
3. Las integraciones que solo observan un hilo conservan `whatsapp:subscribe` con `{ tenantId, lineId, conversationId }`. El evento `whatsapp:changed` conserva su contrato: ámbito exacto, `type`, `id` y `version`. Los tipos son `messages_changed`, `delivery_changed`, `attachment_changed` y `assignment_changed`.
4. Un cambio o fin de suscripción invalida las respuestas de su ámbito anterior. Ante `whatsapp:subscription-ended`, la bandeja descarta la lista y el hilo; una reconexión requiere comprobar nuevamente la línea por HTTP y suscribirse con un token vigente. El servidor no restaura automáticamente una suscripción que haya denegado.

Cada socket tiene como máximo una selección local, de línea o de hilo; no usa una sala de difusión. La revisión de línea avanza en la misma transacción que los eventos confirmados. La incorporación al transportador es explícita: `attachWhatsappRealtime(http, { prisma, identity, allowedOrigins })`, con identidad SaaS, rol runtime y orígenes permitidos. Requiere servidor inyectado e integración simulada con `realtime` habilitado.

El estado de despacho vive en la página autenticada de mensajes; no depende del último centenar de envíos del hilo. La vista revalida esa página cada 2,5 s solo mientras muestra un envío no terminal. Así observa recuperación y cancelación sin que el recuperador necesite bloquear la conversación para emitir un evento.

## Garantías y límites

| Situación | Comportamiento |
| --- | --- |
| Cambio sin confirmar o revertido | Las instancias solo leen eventos y revisiones confirmados; no se envía un cambio revertido. |
| Versionado | La suscripción toma una versión inicial. Cada instancia envía la versión confirmada más reciente solo si supera la última que encoló para ese socket. Puede agrupar varias versiones en una invalidación. No ofrece reproducción ni entrega exactamente una vez; la nueva lectura HTTP cubre reconexiones y desconexiones. |
| Revocación concurrente | La consulta toma bloqueos compartidos sobre la autorización vigente: empresa, sesión, usuario, membresía, permisos, concesión de línea, integración e indicadores aplicables. Si la revocación toma primero el bloqueo incompatible, la consulta espera y vuelve a comprobar la autorización. Si la lectura lo toma primero, encola localmente antes de liberar el bloqueo; la revocación aún no se había confirmado. No se pueden retirar los paquetes que ya estaban en tránsito. |
| Expiración y logout | Antes de encolar se comprueba la expiración del JWT y el plazo de validez de sesión y suscripción que informó la base de datos. El logout revoca la sesión compartida; cada instancia deja de encolar cambios y desconecta al constatar que la sesión ya no está vigente. |
| Cambio de ámbito o respuesta tardía | Una selección nueva, incluso si se rechaza, elimina la anterior de inmediato. La consulta pendiente solo puede activar o emitir para la misma generación local. Una suscripción eliminada tras observar la revocación no vuelve aunque se restituya el acceso: requiere una nueva solicitud. |
| Detección distribuida | Cada socket se comprueba cada 500 ms por defecto, sin consultas de sondeo solapadas en ese socket. En condiciones sanas, el aviso de pérdida de ámbito llega en el siguiente ciclo más el tiempo de consulta. Las lecturas limitan la espera de conexión a 1 s, la transacción a 2 s y la sentencia de autorización a 1,5 s; errores o tiempos de espera invalidan el ámbito. Estos límites no garantizan entrega frente a pausas del proceso o fallos de red. Si un permiso se revoca y se concede de nuevo entre dos comprobaciones, el sondeo puede no avisar del cambio transitorio; ninguna emisión se autoriza mientras el permiso esté revocado. |

La carrera está definida en el momento de **encolar** en Socket.IO bajo una transacción viva, no en el momento en que llega el paquete al navegador. El aviso no incluye contenido privado. Incluso si el cliente ya recibió una invalidación autorizada y luego pierde el acceso, la lectura HTTP vuelve a aplicar la autorización vigente.

## Verificación

- La prueba con dos servidores Socket.IO locales valida autenticación, aislamiento por ámbito, deduplicación, reconexión y descarte de respuestas tardías.
- La prueba con PostgreSQL desechable utiliza los roles reales, comprueba que no hay lectura directa del outbox ni acceso para el worker, y verifica los bloqueos de línea contra una revocación concurrente, además de pérdida de membresía, permiso, expiración y logout.
