import type { QuotationFieldDefinition } from './quotation.contract';

export type QuotationValueCheck =
  | { ok: true; normalized: string | number | boolean }
  | { ok: false; code: string };

/**
 * Server-side type and shape validation for one commercial field. It never
 * coerces a missing boolean to false and never turns free text into a
 * commercial value without an explicit, typed transformation.
 */
export function validateQuotationValue(
  definition: QuotationFieldDefinition,
  value: unknown,
): QuotationValueCheck {
  switch (definition.type) {
    case 'string': {
      if (typeof value !== 'string') return { ok: false, code: 'type_string' };
      const normalized = value.trim();
      if (normalized.length === 0 || normalized.length > 255) {
        return { ok: false, code: 'length' };
      }
      if (definition.pattern && !new RegExp(definition.pattern).test(normalized)) {
        return { ok: false, code: 'pattern' };
      }
      return { ok: true, normalized };
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { ok: false, code: 'type_integer' };
      }
      if (definition.min !== undefined && value < definition.min) {
        return { ok: false, code: 'min' };
      }
      if (definition.max !== undefined && value > definition.max) {
        return { ok: false, code: 'max' };
      }
      return { ok: true, normalized: value };
    }
    case 'money': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return { ok: false, code: 'type_money' };
      }
      if (definition.max !== undefined && value > definition.max) {
        return { ok: false, code: 'max' };
      }
      return { ok: true, normalized: value };
    }
    case 'boolean': {
      if (typeof value !== 'boolean') return { ok: false, code: 'type_boolean' };
      return { ok: true, normalized: value };
    }
    case 'enum': {
      if (typeof value !== 'string' || !definition.enumValues?.includes(value)) {
        return { ok: false, code: 'enum' };
      }
      return { ok: true, normalized: value };
    }
  }
}
