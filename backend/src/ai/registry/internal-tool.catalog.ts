import { z } from 'zod';
import { assignDepartmentV2Schema } from '../tools/assign-department-v2.tool';
import { closeTicketSchema } from '../tools/close-ticket.tool';
import { confirmContactRegistrationSchema } from '../tools/confirm-contact-registration.tool';
import { escalateToHumanSchema } from '../tools/escalate-to-human.tool';
import { tagContactSchema } from '../tools/tag-contact.tool';
import { upsertContactProfileSchema } from '../tools/upsert-contact-profile.tool';

function entry(description: string, schema: z.ZodType) {
  return {
    description,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-07' }),
  };
}

/** Catálogo del servidor compartido por el registry y el seed, no configurable por el LLM. */
export const INTERNAL_TOOL_CATALOG = {
  upsertContactProfile: entry(
    'Crea o actualiza los datos de perfil del contacto actual en la conversación (nombre, correo, dirección, intereses o consentimiento).',
    upsertContactProfileSchema,
  ),
  confirmContactRegistration: entry(
    'Confirma el registro del contacto actual cuando su perfil está completo.',
    confirmContactRegistrationSchema,
  ),
  tagContact: entry('Asigna etiquetas al contacto actual de la conversación.', tagContactSchema),
  assignDepartment: entry(
    'Transfiere la conversación a un departamento activo del negocio usando su slug exacto según los departamentos disponibles y valida su horario de atención.',
    assignDepartmentV2Schema,
  ),
  escalateToHuman: entry(
    'Escala de inmediato la conversación a un agente humano cuando el usuario lo solicite explícitamente, muestre frustración o sea un caso fuera de alcance. No usar si corresponde transferir a un departamento específico.',
    escalateToHumanSchema,
  ),
  closeTicket: entry(
    'Cierra el ticket activo de la conversación actual usando un motivo y un resumen. Devuelve su folio y no cierra la conversación.',
    closeTicketSchema,
  ),
  // Se conserva la tool geográfica sin cambios; solo los tópicos de dirección la habilitan.
  validateNeighborhood: {
    description: 'Valida colonia o código postal contra el catálogo SEPOMEX.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 120 },
        codigoPostal: { type: 'string', pattern: '^[0-9]{5}$' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
} as const;

export type InternalToolKey = keyof typeof INTERNAL_TOOL_CATALOG;

export function getInternalToolContract(
  key: string | undefined,
): (typeof INTERNAL_TOOL_CATALOG)[InternalToolKey] | undefined {
  return key && Object.prototype.hasOwnProperty.call(INTERNAL_TOOL_CATALOG, key)
    ? INTERNAL_TOOL_CATALOG[key as InternalToolKey]
    : undefined;
}
