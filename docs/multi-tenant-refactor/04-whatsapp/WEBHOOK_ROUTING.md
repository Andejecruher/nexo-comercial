# Enrutamiento de webhooks

Hoy `createMetaSignatureMiddleware` lee identificadores antes de verificar la firma, recorre líneas de todos los changes y compara HMAC sobre el buffer crudo con secretos de línea. Para plantillas consulta líneas activas de cada WABA presente cuando hay eventos de plantilla, y admite coincidencia con algún secreto de esas líneas. El handler GET usa un token global, y un header puede participar en el lookup de un POST sin identificador inicial. El controller procesa entradas verificadas y rechaza con 500 si falla persistencia crítica. El parser de recibos de chat conserva WAMID/teléfono/estado/tiempo, sin `phoneNumberId` por recibo. Una firma válida autentica el sobre, y todavía se requiere comprobar pertenencia de cada cambio al persistir. [Firma](../../../backend/src/middlewares/metaSignature.middleware.ts) · [Parser](../../../backend/src/utils/wa-message-parser.ts) · [Controlador](../../../backend/src/controllers/webhook.controller.ts)

```mermaid
sequenceDiagram
  participant M as Meta
  participant H as Entrada webhook
  participant R as Registro mínimo de integraciones
  participant D as Servicio de tenant
  M->>H: Solicitud firmada con bytes crudos
  H->>R: Identidad pública de callback y versión activa
  R-->>H: Referencia de secreto habilitada
  H->>H: Verifica HMAC y valida estructura
  H->>R: Valida cada WABA y phone_number_id de la app
  R-->>H: Contexto autorizado por cambio
  H->>D: Persiste grupos autorizados por tenant
  D-->>H: Commit durable
  H-->>M: ACK
```

1. Preferir URL con identificador opaco de integración Meta provisionado. La credencial de entrada consulta solo el registro mínimo y obtiene una referencia de secreto para esa app y época de rotación. El challenge GET valida su token por integración en tiempo constante cuando sea aplicable. Una alternativa transitoria requiere prelectura de campos tipados y acotados, usada solo para encontrar un candidato a secreto.
2. Limitar cuerpo y cantidad de entries/changes. Validar HMAC-SHA256 de bytes exactos en tiempo constante antes de encolar, persistir, interpretar contenido de negocio o ejecutar acciones. Limitar secretos activos durante rotación. Resolver cada elemento a una cuenta/phone activos de la app verificada, comprobar que entry WABA concuerda con la línea cuando aplique y validar datos de objeto. Rechazar identificación desconocida, contradictoria o de otra app antes de mutar, con respuesta genérica. Evitar fallback a línea default y tratar campos tenant del payload como datos no confiables.
3. Conservar metadatos verificados por mensaje, reacción y recibo, incluido `tenantId,lineId` y, para plantillas, `wabaId` e integración. Un callback WABA necesita ownership inequívoco. Aplicar política aprobada para un sobre legítimo con varios tenants: dividir en transacciones válidas después de autenticar todos los cambios, o exigir callbacks separados. Si falla una partición tras confirmar otras, devolver error transitorio y deduplicar al reintentar. No mezclar los contextos en la misma transacción.
4. Persistir inbox, receipt o estado de plantilla verificable antes de ACK rápido y delegar IA/descarga. Deduplicar entradas por su tipo y contexto. Los recibos tempranos mantienen un registro durable con línea que se reintenta si el mensaje aún no tiene bind. Asegurar que reacción y estado verifican la conversación propietaria antes de cambiarla.
5. Para rechazos guardar un código acotado y correlación aleatoria. No registrar firma, tokens, cuerpos, teléfonos ni URL firmadas. Usar acceso por tenant, retención definida, vistas redaccionadas y privilegios separados para replay. Distinguir payload estrictamente necesario para recuperación de los eventos de auditoría técnica. [Entrega actual](../../../backend/src/services/whatsapp/delivery-status.service.ts) · [Estados de plantilla](../../../backend/src/services/templates/template-status.service.ts) · [Decisiones](../07-implementation/PENDING_DECISIONS.md)
