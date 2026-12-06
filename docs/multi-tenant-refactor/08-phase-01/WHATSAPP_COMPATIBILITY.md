# WhatsApp y componentes legacy

El perfil SaaS no construye proveedores de WhatsApp ni registra webhooks, campañas, plantillas, mensajes, tickets, multimedia, tareas, batching, inbox/outbox o WebSocket. La [aplicación SaaS](../../../backend/src/saas/app.ts) solo monta el catálogo anterior de [rutas autorizadas](API_CONTRACTS.md). El derecho contractual de WhatsApp **no cambia** el bloqueo técnico.

[El guard de perfil](../../../backend/src/saas/legacy-only.ts) se carga antes de inicializar API, worker y relay legacy cuando `NEXO_RUNTIME_PROFILE=saas`. El proceso SaaS usa otra URL y otro esquema; no reutiliza un pool legacy.

La [matriz de preservación](../04-whatsapp/PRESERVATION_MATRIX.md) sigue vigente. Las 60 migraciones legacy, las relaciones con líneas y conversaciones canónicas, `ConversationMeta`, triggers, índices parciales de tickets, FSM, versión, locks, leases, handoff, control del bot, reintentos, idempotencia, campañas y plantillas no se reescribieron ni eliminaron. Las pruebas del perfil anterior y del emulador local constan en [resultados](TEST_RESULTS.md). No se enviaron mensajes reales ni se inició la Fase 02.
