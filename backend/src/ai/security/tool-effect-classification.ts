import { AIToolDefinition, ToolEffectClass } from '../core/types';

/**
 * Clasificación confiable de efecto por herramienta.
 *
 * La clasificación se deriva de metadatos confiables (contrato en código o
 * configuración persistida), nunca del nombre de la herramienta ni del método
 * HTTP. Una herramienta sin clasificación explícita adopta `unknown` y, por
 * tanto, la política conservadora (0 retries automáticos, sin reejecución
 * automática ante resultado incierto).
 */

/**
 * Catálogo estático de herramientas internas con efecto conocido.
 * Las herramientas externas se clasifican por metadatos de configuración
 * (`effectClass`/`idempotency` en `config`) o, en su ausencia, `unknown`.
 */
const INTERNAL_TOOL_EFFECT_CLASS: Record<string, ToolEffectClass> = {
  // Lecturas verificadas
  validateNeighborhood: 'verified_read',
  search_products: 'verified_read',
  get_product_detail: 'verified_read',
  search_contacts: 'verified_read',
  list_orders: 'verified_read',
  get_order_detail: 'verified_read',
  get_board_schema: 'verified_read',
  list_board_items: 'verified_read',
  create_contact: 'non_idempotent_write',
  create_order: 'non_idempotent_write',
  adjust_stock: 'non_idempotent_write',
  cancel_order: 'non_idempotent_write',
  create_board_item: 'non_idempotent_write',
  update_board_item: 'non_idempotent_write',
  delete_board_item: 'non_idempotent_write',
  // Escrituras sin idempotencia demostrada (mutaciones de dominio/estado)
  upsertContactProfile: 'non_idempotent_write',
  tagContact: 'non_idempotent_write',
  closeTicket: 'non_idempotent_write',
  assignDepartment: 'non_idempotent_write',
  escalateToHuman: 'non_idempotent_write',
  confirmContactRegistration: 'non_idempotent_write',
};

export function classifyToolEffect(tool: AIToolDefinition): ToolEffectClass {
  if (tool.effectClass) return tool.effectClass;

  // Metadatos confiables provenientes de configuración persistida (DB).
  const cfg = (tool as unknown as { config?: Record<string, unknown> }).config;
  // AIToolDefinition no lleva config; se acepta vía campo opcional en runtime.
  if (cfg && typeof cfg === 'object') {
    const ec = cfg['effectClass'];
    if (typeof ec === 'string') {
      const allowed: ToolEffectClass[] = [
        'llm_generation',
        'verified_read',
        'idempotent_write',
        'non_idempotent_write',
        'unknown',
      ];
      if (allowed.includes(ec as ToolEffectClass)) return ec as ToolEffectClass;
    }
    const idemp = cfg['idempotency'];
    if (idemp && typeof idemp === 'object') {
      const demonstrated = (idemp as Record<string, unknown>)['demonstrated'];
      if (demonstrated === true) return 'idempotent_write';
      if (demonstrated === false) return 'non_idempotent_write';
    }
  }

  if (tool.kind === 'internal') {
    const key = tool.internalKey ?? tool.name;
    if (INTERNAL_TOOL_EFFECT_CLASS[key]) return INTERNAL_TOOL_EFFECT_CLASS[key];
    if (INTERNAL_TOOL_EFFECT_CLASS[tool.name]) return INTERNAL_TOOL_EFFECT_CLASS[tool.name];
  }

  // Default conservador: comportamiento desconocido.
  return 'unknown';
}

export function isWriteEffect(cls: ToolEffectClass): boolean {
  return cls === 'idempotent_write' || cls === 'non_idempotent_write' || cls === 'unknown';
}

export function isUncertaintySensitive(cls: ToolEffectClass): boolean {
  // Escrituras no idempotentes y desconocidas no deben repetirse automáticamente.
  return cls === 'non_idempotent_write' || cls === 'unknown';
}

export function maxAdditionalRetries(cls: ToolEffectClass): number {
  switch (cls) {
    case 'llm_generation':
      return 2;
    case 'verified_read':
      return 2;
    case 'idempotent_write':
      return 1;
    case 'non_idempotent_write':
    case 'unknown':
      return 0;
    default:
      return 0;
  }
}

export const UNCERTAIN_EXTERNAL_EFFECT_CODE = 'UNCERTAIN_EXTERNAL_EFFECT';
