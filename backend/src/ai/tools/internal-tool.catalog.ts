/**
 * Closed catalogue of internal AI tool handlers registered in
 * `InternalToolRunner`. A database `AiTool.internalKey` may only reference one
 * of these keys: an arbitrary string can never select a handler.
 *
 * The handler catalogue is the platform-level reusable definition. The
 * `ai_tools` row is configuration (name, description, schema, timeout) and has
 * its own owner; belonging to this catalogue never authorizes execution.
 */
export const INTERNAL_AI_TOOL_HANDLER_KEYS = [
  'createCitizen',
  'validateNeighborhood',
  'updateCitizenProfile',
  'confirmCitizenRegistration',
  'tagCitizen',
  'sendMessage',
  'closeConversation',
  'closeTicket',
  'assignDepartment',
  'escalateToHuman',
  'getMunicipalInfo',
  'getWeeklyEvents',
] as const;

export type InternalAiToolHandlerKey = (typeof INTERNAL_AI_TOOL_HANDLER_KEYS)[number];

export function isInternalAiToolHandlerKey(
  value: unknown,
): value is InternalAiToolHandlerKey {
  return (
    typeof value === 'string' &&
    (INTERNAL_AI_TOOL_HANDLER_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Handlers whose semantics are specific to the historical civic/municipal
 * product. They stay available to the historical partition but are not
 * automatically part of a commercial tenant catalogue.
 */
export const HISTORICAL_DOMAIN_TOOL_HANDLER_KEYS: readonly InternalAiToolHandlerKey[] = [
  'getMunicipalInfo',
  'getWeeklyEvents',
  'validateNeighborhood',
];
