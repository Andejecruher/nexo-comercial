-- Limpieza idempotente de tools internas obsoletas (eliminadas o renombradas).
-- Catálogo vigente (backend/src/ai/registry/internal-tool.catalog.ts):
--   upsertContactProfile, confirmContactRegistration, tagContact,
--   assignDepartment, escalateToHuman, closeTicket, searchKnowledgeBase,
--   searchCatalog, createLead, validateNeighborhood.
-- Cualquier otra internal_key con kind = 'internal' (p. ej. getMunicipalInfo,
-- getWeeklyEvents, sendMessage, closeConversation, createCitizen,
-- updateCitizenProfile, confirmCitizenRegistration, tagCitizen) se considera
-- obsoleta en cualquier entorno.
--
-- FKs hacia ai_tools: ai_topic_tools.tool_id y ai_tool_calls.tool_id son
-- ON DELETE CASCADE. Para no destruir historial de ejecución, las tools con
-- filas en ai_tool_calls solo se desactivan (is_active = false); las que no
-- tienen historial se eliminan. Las tools externas no se tocan.
-- Idempotente: DELETE/UPDATE sin efecto al re-ejecutarse o sin filas obsoletas.

-- 1. Eliminar las asociaciones a tópicos de tools internas obsoletas.
DELETE FROM "ai_topic_tools" AS tt
USING "ai_tools" AS t
WHERE tt."tool_id" = t."id"
  AND t."kind" = 'internal'
  AND t."internal_key" IS NOT NULL
  AND t."internal_key" NOT IN (
    'upsertContactProfile',
    'confirmContactRegistration',
    'tagContact',
    'assignDepartment',
    'escalateToHuman',
    'closeTicket',
    'searchKnowledgeBase',
    'searchCatalog',
    'createLead',
    'validateNeighborhood'
  );

-- 2. Desactivar las tools obsoletas con historial de ejecución (ai_tool_calls).
UPDATE "ai_tools" AS t
SET "is_active" = false,
    "updated_at" = now()
WHERE t."kind" = 'internal'
  AND t."internal_key" IS NOT NULL
  AND t."internal_key" NOT IN (
    'upsertContactProfile',
    'confirmContactRegistration',
    'tagContact',
    'assignDepartment',
    'escalateToHuman',
    'closeTicket',
    'searchKnowledgeBase',
    'searchCatalog',
    'createLead',
    'validateNeighborhood'
  )
  AND EXISTS (
    SELECT 1 FROM "ai_tool_calls" AS c WHERE c."tool_id" = t."id"
  );

-- 3. Eliminar las tools obsoletas sin historial de ejecución.
DELETE FROM "ai_tools" AS t
WHERE t."kind" = 'internal'
  AND t."internal_key" IS NOT NULL
  AND t."internal_key" NOT IN (
    'upsertContactProfile',
    'confirmContactRegistration',
    'tagContact',
    'assignDepartment',
    'escalateToHuman',
    'closeTicket',
    'searchKnowledgeBase',
    'searchCatalog',
    'createLead',
    'validateNeighborhood'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "ai_tool_calls" AS c WHERE c."tool_id" = t."id"
  );
