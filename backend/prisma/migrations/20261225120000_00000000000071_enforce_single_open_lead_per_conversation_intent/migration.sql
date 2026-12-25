-- Fase 3 (fix auditoría) — Idempotencia de leads garantizada en DB.
-- A lo sumo un lead `open` por (tenant, conversación, intento): el índice
-- único parcial cierra la carrera entre el find previo y el create de
-- `createLead`. Prisma no modela índices parciales (ver precedentes en
-- schema.prisma); el `create` captura P2002 y deriva a actualizar el abierto.
-- Forward-only y aditivo: no toca tablas ni contratos de la migración 69.

CREATE UNIQUE INDEX "commercial_leads_one_open_per_conv_intent_key"
  ON "commercial_leads"("tenant_id", "conversation_id", "intent_type")
  WHERE "status" = 'open';
