# Seguridad de adjuntos

Los binarios y las credenciales de almacenamiento no forman parte de la API. `conversation_attachments` referencia un mensaje de la misma conversación y línea. PostgreSQL genera una clave independiente a partir del UUID del objeto:

```text
tenants/{tenantId}/communications/{lineId}/{conversationId}/attachments/{objectId}
```

RLS verifica la autoridad de la línea. El rol runtime sólo puede seleccionar columnas de metadatos; no puede leer la clave de objeto ni generar una URL. La consulta de detalle devuelve nombre, tipo, tamaño y `downloadAvailable: false`. Un nombre de fichero es texto, nunca un destino de almacenamiento. Un ID ajeno produce 404.

No se reutiliza el fallback legacy por ID de medio, porque no lleva tenant. No se accedió a GCS, Meta ni a binarios reales. La descarga futura necesitará una autorización fresca sobre la misma tupla y una entrega aislada de corta duración, no sólo un namespace.
