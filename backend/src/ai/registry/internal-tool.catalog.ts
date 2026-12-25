import { z } from 'zod';
import { assignDepartmentV2Schema } from '../tools/assign-department-v2.tool';
import { closeTicketSchema } from '../tools/close-ticket.tool';
import { confirmContactRegistrationSchema } from '../tools/confirm-contact-registration.tool';
import { createLeadSchema } from '../tools/create-lead.tool';
import { escalateToHumanSchema } from '../tools/escalate-to-human.tool';
import { searchCatalogSchema } from '../tools/search-catalog.tool';
import { searchKnowledgeBaseSchema } from '../tools/search-knowledge-base.tool';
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
  searchKnowledgeBase: entry(
    'Busca información oficial del negocio: preguntas frecuentes, horarios, sucursales, políticas de envío, devoluciones, garantías, métodos de pago o requisitos. Úsala siempre antes de responder políticas o datos operativos. NO la uses para consultar precios ni stock de productos (para eso usa searchCatalog).',
    searchKnowledgeBaseSchema,
  ),
  searchCatalog: entry(
    'Busca productos o servicios activos del catálogo del negocio para consultar precios, descripciones, promociones o disponibilidad. Úsala cuando el cliente pregunte qué venden, cuánto cuesta algo o busque una recomendación.',
    searchCatalogSchema,
  ),
  createLead: entry(
    'Registra una oportunidad comercial, solicitud de cotización o intención de pedido para el contacto actual cuando haya mostrado interés concreto en comprar, cotizar o ser contactado por ventas. No la llames para consultas genéricas sin intención de compra.',
    createLeadSchema,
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
