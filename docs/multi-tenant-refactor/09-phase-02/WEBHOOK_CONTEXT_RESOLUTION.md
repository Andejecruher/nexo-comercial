# Resolver de contexto de webhooks

**No hay endpoint SaaS para recibir mensajes.** [`resolveWhatsAppWebhook`](../../../backend/src/saas/whatsapp-webhook.ts) es una función no montada y sin cliente de base de datos ni de Meta. El puerto de directorio inyectado se prueba con fixtures.

1. Valida tamaño, selector opaco de callback y formato de firma. El selector elige una sola autoridad; no se usa un tenant del payload.
2. Comprueba HMAC SHA-256 de los bytes originales antes de interpretar JSON o consultar WABA/líneas.
3. Comprueba cada fragmento bajo la misma autoridad. Mensajes y estados necesitan WABA y `metadata.phone_number_id`. Los cambios de estado de plantilla admitidos requieren una WABA, no una línea.
4. Un único fragmento desconocido, ambiguo, desactivado o inconsistente rechaza el sobre completo. Un lote con varias líneas o WABA es válido sólo dentro de la misma autoridad. El resultado incluye IDs y posiciones, sin payload ni secretos, con `operational: false`.

Un adaptador real futuro debe recibir un selector de confianza de su propia ruta, manejar el acceso mínimo a la clave de firma e impedir que el resultado se convierta automáticamente en una sesión empresarial. El manejo del desafío HTTP de Meta, la persistencia, la ingestión, los workers y el envío quedan fuera de esta fase.
