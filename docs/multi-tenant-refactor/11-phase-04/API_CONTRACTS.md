# Contratos HTTP y de eventos para simulación

Las rutas operativas sólo existen en la composición de simulación. La ruta firmada de proveedores no acepta una empresa del cliente; las de atención usan `Authorization: Bearer` y `X-Tenant-Id`. Las rutas preexistentes de consulta siguen operando en el perfil normal.

Sea `C = /api/saas/communications/lines/:lineId/conversations/:conversationId`.

| Método | Ruta | Contrato |
| --- | --- | --- |
| POST | `/api/saas/simulation/webhooks/whatsapp/:callbackId` | Firma `X-Hub-Signature-256` sobre el cuerpo sin compresión; 204 tras persistir. |
| GET | `C/simulation` | Modo, capacidades de la conversación, destinos internos de asignación y estados de trabajos. |
| POST | `C/simulation/messages` | `Idempotency-Key` y `{ "body": "..." }`; 202 no representa entrega. La misma clave no puede cambiar de conversación ni contenido. |
| PUT | `C/simulation/assignment` | `{ "membershipId": "..." }`; devuelve el ID de la asignación vigente. |
| POST | `C/simulation/read` | Marca de lectura para la membresía vigente; 204. |
| GET | `C/simulation/messages/:messageId/attachments/:attachmentId` | Binario no cacheable, servido como adjunto tras autorización fresca de toda la tupla. |

Socket.IO usa `/api/saas/whatsapp/realtime`, exclusivamente WebSocket, bearer en el handshake y suscripción por empresa, línea y conversación. Los eventos son invalidaciones, no un transporte de mensajes. Pub/Sub sólo despierta workers: cualquier autoridad se obtiene de la base. Véase [realtime](REALTIME_AND_WEBSOCKET.md).
