# Informe · Conversation & Message Isolation

**GO técnico para avanzar a Fase 04 sólo con autorización explícita.** La Fase 03 entrega persistencia aislada y consulta de solo lectura. Pasaron las pruebas requeridas y la revisión adversarial no encontró HIGH ni CRITICAL en el alcance habilitado. No se inició Fase 04 y no hay autorización de despliegue o tráfico real.

- **Modelo:** tenant → línea WhatsApp existente → conversación → mensaje. Contacto del mismo tenant; meta, ticket, asignación, lectura y adjunto usan las claves de su conversación. Las líneas desactivadas conservan su historial pero no se consultan.
- **Compatibilidad:** migración SaaS aditiva con 10 tablas; perfil legacy y migraciones previas intactos. La canonicalización conserva el UUID y actualiza por separado las versiones al reabrir; no se activa el bot ni se ejecuta el handoff. Las rutas y el panel sólo consultan.
- **Validación:** 1.732 pruebas backend, 665 frontend, 4 estructurales, 75 PostgreSQL legacy y 30 HTTP SaaS. Ambos clientes Prisma, migraciones desde cero y upgrade, tipado, lint y builds satisfactorios. Backend conserva 14 advertencias de lint heredadas.
- **Frontera:** el resolver no está montado. No hay envío, recepción, descarga, workers de mensajería, WebSocket, campañas ni IA SaaS. Meta real y Daybreak no se validaron; no hay recibo nativo de revisión.

- [Diseño y modelo](CONVERSATION_ISOLATION_DESIGN.md) · [Tablas y migración](DATABASE_CHANGES.md) · [Canonicalización y meta](CANONICALIZATION_AND_METADATA.md)
- [Mensajes y estados](MESSAGE_ISOLATION.md) · [Tickets, asignaciones y lectura](TICKET_AND_ASSIGNMENT_ISOLATION.md) · [Adjuntos](ATTACHMENT_SECURITY.md)
- [Autorización por línea](LINE_ACCESS_CONTROL.md) · [API](API_CONTRACTS.md) · [Frontend](FRONTEND_IMPLEMENTATION.md)
- [Migraciones](MIGRATION_VALIDATION.md) · [Pruebas](TEST_RESULTS.md) · [Seguridad](SECURITY_VALIDATION.md) · [Legacy](LEGACY_COMPATIBILITY.md)
- [Dependencias](PHASE_04_DEPENDENCIES.md) · [Riesgos](REMAINING_RISKS.md) · [Registro](IMPLEMENTATION_LOG.md)

Rama local `feature/whatsapp-conversation-isolation`; base `saas-phase-02-validated` en `edaf649d`. Diez cambios preexistentes preservados. Sin commits ni push.
