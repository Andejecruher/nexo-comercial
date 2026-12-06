# Persistencia atómica de conversaciones y tickets

El worker obtiene el contexto desde el lote e Inbox persistidos. Bloquea la autoridad vigente de la línea antes del trabajo y revalida el lease al final de la transacción. Reutiliza la canonicalización de Fase 03 y conserva UUID, historial y unicidad de ticket activo. La operación confirma juntos mensaje, vínculo de ticket, versión de metadatos, invalidación de tiempo real y avance de Inbox.

La creación de contactos respeta la cuota existente y registra la procedencia del Inbox como auditoría de máquina. No suplanta a un usuario y no concede al worker escritura CRM genérica. La conservación del modo y los estados de reapertura de Fase 03 no habilita el bot ni invoca agentes; un mensaje queda disponible para atención humana.

Referencia: [migración 09](../../../backend/prisma/saas/migrations/00000000000009_whatsapp_fenced_conversations/migration.sql).
