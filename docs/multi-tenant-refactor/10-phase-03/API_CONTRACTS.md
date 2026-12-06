# API HTTP de historial · sólo GET

Base: `/api/saas/communications/lines`. Todas las rutas requieren bearer y encabezado `X-Tenant-Id`; todas responden con `Cache-Control: no-store`. Los errores de autorización empresarial conservan el contrato de Fase 02. Un ID ajeno, inexistente o de línea desactivada devuelve `404 not_found`.

| Ruta relativa | Respuesta |
|---|---|
| `/` | `{ items: [{ id, name }], operational: false }` para líneas visibles. |
| `/:lineId/conversations` | Página de conversaciones con contacto, estado, canónica e hilos no leídos de la membresía. Acepta `q` literal de 1–120 caracteres (nombre, teléfono o cuerpo), `status`, `scope=all\|canonical\|historical`, `limit` y `cursor`. |
| `/:lineId/conversations/:conversationId` | Detalle, estado de atención, meta/versiones, marcador propio y hasta 50 tickets y 50 asignaciones más recientes. |
| `/:lineId/conversations/:conversationId/messages` | Página de mensajes, ticket, estados y metadatos de adjuntos. Acepta `limit` y `cursor`. |
| `/:lineId/conversations/:conversationId/attachments/:attachmentId` | Metadatos exactos y `downloadAvailable: false`. |

Las páginas retornan `items`, `total` decimal como cadena y `nextCursor` sólo cuando quedan registros. El orden descendente por `created_at,id` es estable. El cursor debe existir en el mismo scope y filtro activo; si no, se devuelve `400 invalid_cursor`. El tamaño de página es de 1–100 (30 por defecto). No se aceptan filtros listados fuera del esquema de la ruta paginada. No hay POST/PUT/PATCH/DELETE, descarga ni suscripción de eventos relacionados.

[Registro de rutas](../../../backend/src/saas/app.ts) · [Consultas SQL parametrizadas](../../../backend/src/saas/conversation-history.ts).
