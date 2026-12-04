# Recepción firmada y simulada

La ruta `POST /api/saas/simulation/webhooks/whatsapp/:callbackId` sólo se monta al inyectar el perfil simulado. Recibe JSON sin descompresión y valida el HMAC sobre los bytes originales con el resolver de Fase 02. Un callback debe identificar una sola aplicación y cada cambio debe resolver exactamente una asociación entre empresa, integración, WABA y línea. Una entrega con un cambio no autorizado no se confirma parcialmente.

El adaptador conserva la posición de cada mensaje o recibo y envía a PostgreSQL únicamente campos normalizados. No confía en `tenant_id` del proveedor. La función de persistencia vuelve a resolver la autoridad de la línea y sus controles bajo bloqueo. Responde 204 tras el commit; un error de escritura responde 503 y un fallo del aviso después del commit no cambia la aceptación. No se almacenan firmas, secretos ni el cuerpo íntegro. Los eventos de plantillas no alimentan campañas SaaS.

Referencias: [adaptador](../../../backend/src/saas/whatsapp-events/ingress.ts), [resolver](../../../backend/src/saas/whatsapp-webhook.ts) y [migración 07](../../../backend/prisma/saas/migrations/00000000000007_whatsapp_simulated_inbox/migration.sql).

El banco de pruebas usa la interfaz HTTP local del emulador de Pub/Sub. No inicializa un cliente de Google ni busca credenciales del entorno; el polling de PostgreSQL sigue siendo el mecanismo de recuperación.
