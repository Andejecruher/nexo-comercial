import {
  QUOTATION_RULESET,
  QUOTATION_RULESET_ID,
  QUOTATION_RULESET_VERSION,
  QUOTATION_SCHEMA_DIGEST,
  QUOTATION_SCHEMA_ID,
  QUOTATION_SCHEMA_VERSION,
  VEHICLE_QUOTATION_FIELDS,
  findQuotationField,
  isTerminalStatus,
  type QuotationCaseStatus,
} from './quotation.contract';
import type { ConsolidatedField } from './quotation-field.consolidation';
import { hashJson } from './quotation.canonical';

/**
 * Deterministic readiness decision.
 *
 * It is a pure function of persisted facts plus an explicit evaluation date
 * and an explicit authority fact supplied by the server. No model output and
 * no free text can declare a case ready: a hostile AI output is just another
 * unconfirmed field value.
 */

export type ReadinessReasonCode =
  | 'CASE_TERMINAL'
  | 'CASE_STATUS_NOT_EVALUABLE'
  | 'SCHEMA_NOT_PINNED'
  | 'SCHEMA_VERSION_UNSUPPORTED'
  | 'SCHEMA_DIGEST_MISMATCH'
  | 'FIELD_MISSING'
  | 'FIELD_NOT_CONFIRMED'
  | 'FIELD_AMBIGUOUS'
  | 'FIELD_CONTRADICTORY'
  | 'FIELD_EVIDENCE_MISSING'
  | 'FIELD_VALUE_INVALID'
  | 'CATALOG_AMBIGUOUS'
  | 'INVOICE_VALUE_REQUIRED'
  | 'PRIVATE_USE_NOT_CONFIRMED'
  | 'CONFIGURATION_NOT_DECLARED'
  | 'COMMERCIAL_AUTHORITY_REQUIRED';

export interface ReadinessReason {
  code: ReadinessReasonCode;
  field?: string;
  detail?: string;
}

export interface MissingInformationItem {
  field: string;
  reason: ReadinessReasonCode;
  expectedType: string;
  constraints: Record<string, unknown>;
  requiresConfirmation: boolean;
  existingEvidence: number;
}

export interface ReadinessInput {
  status: QuotationCaseStatus;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  fields: readonly ConsolidatedField[];
  /** Explicit, reproducible evaluation instant. Never the wall clock inside. */
  evaluationDate: Date;
  /** Server-derived: the actor holds commercial quotation authority. */
  canQuote: boolean;
}

export interface ReadinessDecision {
  ready: boolean;
  reasons: ReadinessReason[];
  missingInformation: MissingInformationItem[];
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  rulesetId: string;
  rulesetVersion: number;
  evaluatedAt: string;
  decisionHash: string;
}

/** Synthetic catalogue: two valid matches for the same make/model/version. */
export const SYNTHETIC_VEHICLE_CATALOG: readonly {
  make: string;
  model: string;
  version: string;
  yearFrom: number;
  yearTo: number;
}[] = Object.freeze([
  { make: 'Nexo', model: 'Compacto', version: 'Base', yearFrom: 2015, yearTo: 2030 },
  { make: 'Nexo', model: 'Compacto', version: 'Base', yearFrom: 2018, yearTo: 2030 },
  { make: 'Nexo', model: 'Sedan', version: 'Plus', yearFrom: 2010, yearTo: 2030 },
]);

const CONFIRMED_STATES = new Set(['confirmed', 'operator_entered', 'customer_provided']);

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function validateValue(field: ConsolidatedField): ReadinessReason | undefined {
  const definition = findQuotationField(field.fieldName);
  if (!definition || field.value === null || field.value === undefined) return undefined;
  switch (definition.type) {
    case 'string': {
      const value = asString(field.value);
      if (!value) return { code: 'FIELD_VALUE_INVALID', field: field.fieldName };
      if (definition.pattern && !new RegExp(definition.pattern).test(value)) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'pattern' };
      }
      return undefined;
    }
    case 'integer': {
      const value = asNumber(field.value);
      if (value === undefined || !Number.isInteger(value)) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'integer' };
      }
      if (definition.min !== undefined && value < definition.min) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'min' };
      }
      if (definition.max !== undefined && value > definition.max) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'max' };
      }
      return undefined;
    }
    case 'money': {
      const value = asNumber(field.value);
      if (value === undefined || value < (definition.min ?? 0)) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'money' };
      }
      return undefined;
    }
    case 'boolean':
      return asBoolean(field.value) === undefined
        ? { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'boolean' }
        : undefined;
    case 'enum': {
      const value = asString(field.value);
      if (!value || !definition.enumValues?.includes(value)) {
        return { code: 'FIELD_VALUE_INVALID', field: field.fieldName, detail: 'enum' };
      }
      return undefined;
    }
  }
}

function catalogMatches(fields: Map<string, ConsolidatedField>): number {
  const make = asString(fields.get('make')?.value);
  const model = asString(fields.get('model')?.value);
  const version = asString(fields.get('version')?.value);
  const year = asNumber(fields.get('year')?.value);
  if (!make || !model) return 0;
  return SYNTHETIC_VEHICLE_CATALOG.filter(
    (entry) =>
      entry.make.toLowerCase() === make.toLowerCase() &&
      entry.model.toLowerCase() === model.toLowerCase() &&
      (version === undefined || entry.version.toLowerCase() === version.toLowerCase()) &&
      (year === undefined || (year >= entry.yearFrom && year <= entry.yearTo)),
  ).length;
}

export function evaluateQuotationReadiness(input: ReadinessInput): ReadinessDecision {
  const reasons: ReadinessReason[] = [];
  const fieldMap = new Map(input.fields.map((field) => [field.fieldName, field]));

  if (isTerminalStatus(input.status)) {
    reasons.push({ code: 'CASE_TERMINAL' });
  } else if (input.status === 'quoting' || input.status === 'quoted') {
    reasons.push({ code: 'CASE_STATUS_NOT_EVALUABLE' });
  }

  if (input.schemaId !== QUOTATION_SCHEMA_ID) {
    reasons.push({ code: 'SCHEMA_NOT_PINNED', detail: 'schema_id' });
  }
  if (input.schemaVersion !== QUOTATION_SCHEMA_VERSION) {
    reasons.push({ code: 'SCHEMA_VERSION_UNSUPPORTED', detail: String(input.schemaVersion) });
  }
  if (input.schemaDigest !== QUOTATION_SCHEMA_DIGEST) {
    reasons.push({ code: 'SCHEMA_DIGEST_MISMATCH' });
  }

  for (const definition of VEHICLE_QUOTATION_FIELDS) {
    const field = fieldMap.get(definition.name);
    if (!field) {
      // An optional field that was never mentioned is not a blocker; its
      // commercial rules (private use, declarations, invoice value) are
      // evaluated separately below when they apply.
      if (definition.required) reasons.push({ code: 'FIELD_MISSING', field: definition.name });
      continue;
    }
    if (field.state === 'contradictory') {
      reasons.push({ code: 'FIELD_CONTRADICTORY', field: definition.name });
      continue;
    }
    if (field.state === 'ambiguous') {
      reasons.push({ code: 'FIELD_AMBIGUOUS', field: definition.name });
      continue;
    }
    if (field.state === 'missing') {
      if (definition.required) reasons.push({ code: 'FIELD_MISSING', field: definition.name });
      continue;
    }
    const invalid = validateValue(field);
    if (invalid) {
      reasons.push(invalid);
      continue;
    }
    if (
      (QUOTATION_RULESET.customerConfirmationFields as readonly string[]).includes(
        definition.name,
      ) &&
      field.value !== null &&
      field.value !== undefined &&
      !CONFIRMED_STATES.has(field.state)
    ) {
      reasons.push({
        code: 'FIELD_NOT_CONFIRMED',
        field: definition.name,
        detail: field.state,
      });
      continue;
    }
    if (definition.required && !CONFIRMED_STATES.has(field.state)) {
      reasons.push({ code: 'FIELD_NOT_CONFIRMED', field: definition.name, detail: field.state });
    }
    if (field.sourceKind === 'extraction' && field.evidenceCount === 0) {
      reasons.push({ code: 'FIELD_EVIDENCE_MISSING', field: definition.name });
    }
  }

  const matches = catalogMatches(fieldMap);
  if (matches > 1) {
    reasons.push({ code: 'CATALOG_AMBIGUOUS', field: 'version', detail: String(matches) });
  }

  const year = asNumber(fieldMap.get('year')?.value);
  const invoiceValue = fieldMap.get('invoiceValue');
  const armored = asBoolean(fieldMap.get('armored')?.value);
  const specialEquipment = asBoolean(fieldMap.get('specialEquipment')?.value);
  const adaptations = asBoolean(fieldMap.get('adaptations')?.value);
  const age = year === undefined ? undefined : input.evaluationDate.getUTCFullYear() - year;
  const invoiceRequired =
    (age !== undefined && age >= QUOTATION_RULESET.invoiceValueRequiredAgeYears) ||
    armored === true ||
    specialEquipment === true ||
    adaptations === true;
  if (invoiceRequired && (!invoiceValue || invoiceValue.state === 'missing' || invoiceValue.value === null)) {
    reasons.push({ code: 'INVOICE_VALUE_REQUIRED', field: 'invoiceValue' });
  }

  const privateUse = fieldMap.get('privateUse');
  if (
    !privateUse ||
    asBoolean(privateUse.value) === undefined ||
    !CONFIRMED_STATES.has(privateUse.state)
  ) {
    reasons.push({ code: 'PRIVATE_USE_NOT_CONFIRMED', field: 'privateUse' });
  }

  for (const name of ['adaptations', 'specialEquipment', 'armored'] as const) {
    const field = fieldMap.get(name);
    if (!field || asBoolean(field.value) === undefined || !CONFIRMED_STATES.has(field.state)) {
      reasons.push({ code: 'CONFIGURATION_NOT_DECLARED', field: name });
    }
  }

  if (!input.canQuote) reasons.push({ code: 'COMMERCIAL_AUTHORITY_REQUIRED' });

  const missingInformation: MissingInformationItem[] = [];
  const seen = new Set<string>();
  for (const reason of reasons) {
    if (!reason.field || seen.has(reason.field)) continue;
    seen.add(reason.field);
    const definition = findQuotationField(reason.field);
    const field = fieldMap.get(reason.field);
    missingInformation.push({
      field: reason.field,
      reason: reason.code,
      expectedType: definition?.type ?? 'unknown',
      constraints: {
        ...(definition?.enumValues ? { enumValues: definition.enumValues } : {}),
        ...(definition?.pattern ? { pattern: definition.pattern } : {}),
        ...(definition?.min !== undefined ? { min: definition.min } : {}),
        ...(definition?.max !== undefined ? { max: definition.max } : {}),
        ...(definition?.required ? { required: true } : {}),
      },
      requiresConfirmation:
        reason.code === 'FIELD_NOT_CONFIRMED' ||
        reason.code === 'FIELD_AMBIGUOUS' ||
        reason.code === 'FIELD_CONTRADICTORY' ||
        reason.code === 'PRIVATE_USE_NOT_CONFIRMED' ||
        reason.code === 'CONFIGURATION_NOT_DECLARED' ||
        reason.code === 'CATALOG_AMBIGUOUS',
      existingEvidence: field?.evidenceCount ?? 0,
    });
  }

  const decision = {
    ready: reasons.length === 0,
    reasons,
    missingInformation,
    schemaId: input.schemaId,
    schemaVersion: input.schemaVersion,
    schemaDigest: input.schemaDigest,
    rulesetId: QUOTATION_RULESET_ID,
    rulesetVersion: QUOTATION_RULESET_VERSION,
    evaluatedAt: input.evaluationDate.toISOString(),
  };
  return { ...decision, decisionHash: hashJson(decision) };
}
