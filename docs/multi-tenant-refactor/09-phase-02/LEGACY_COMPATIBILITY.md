# Compatibilidad legacy

El punto de integración es el perfil SaaS, no el motor de comunicación. No se cambian rutas, configuración, credenciales, modelos o migraciones legacy. Siguen vigentes el enrutamiento por línea, ConversationMeta, canonicalización, FSM, historial, ticket activo, handoff, locks, leases, idempotencia, reintentos, campañas, plantillas, multimedia y agentes IA existentes.

El resolver de Fase 02 reutiliza únicamente la primitiva pura de HMAC del repositorio. No invoca el controlador legacy, no añade hooks de WebSocket ni Pub/Sub, y no despacha trabajo. La prueba de integración HTTP comprueba ausencia de ingreso de WhatsApp, envío y conversaciones en el perfil SaaS.
