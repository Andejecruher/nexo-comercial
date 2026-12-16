import { canonicalJson } from './quotation.canonical';
import { findQuotationField, type QuotationFieldDefinition } from './quotation.contract';

/**
 * Deterministic commercial projection.
 *
 * It never picks "the first available result": two different extraction values
 * for the same field become `contradictory`, an explicitly ambiguous extraction
 * stays `ambiguous`, and an operator/customer decision is a separate layer with
 * its own provenance. Original extraction rows are read, never rewritten.
 */

export type QuotationFieldState =
  | 'extracted'
  | 'validated'
  | 'confirmed'
  | 'operator_entered'
  | 'customer_provided'
  | 'ambiguous'
  | 'contradictory'
  | 'missing';

export type QuotationFieldSourceKind = 'extraction' | 'operator' | 'customer' | 'system';

export interface ExtractionFieldSnapshot {
  extractionResultId: string;
  fieldId: string;
  fieldName: string;
  /** Structured extraction field state: missing|candidate|validated|confirmed|ambiguous|contradictory|rejected */
  state: string;
  value: unknown;
  normalizedValue: unknown;
  decisionValue: unknown;
  decisionNormalizedValue: unknown;
  provenance?: Record<string, unknown>;
  evidenceCount: number;
}

export interface CaseFieldOverride {
  fieldName: string;
  state: QuotationFieldState;
  sourceKind: QuotationFieldSourceKind;
  value: unknown;
  normalizedValue: unknown;
  provenance: Record<string, unknown>;
  version: number;
}

export interface ConsolidatedField {
  fieldName: string;
  fieldType: QuotationFieldDefinition['type'];
  state: QuotationFieldState;
  sourceKind: QuotationFieldSourceKind;
  value: unknown;
  normalizedValue: unknown;
  provenance: Record<string, unknown>;
  reviewRequired: boolean;
  reviewReason?: string;
  evidenceCount: number;
}

export interface ConsolidationInput {
  extractionFields: readonly ExtractionFieldSnapshot[];
  overrides: readonly CaseFieldOverride[];
}

const DECISION_STATES: ReadonlySet<QuotationFieldState> = new Set([
  'confirmed',
  'operator_entered',
  'customer_provided',
]);

function valueOf(field: ExtractionFieldSnapshot): unknown {
  if (field.decisionValue !== null && field.decisionValue !== undefined) {
    return field.decisionValue;
  }
  if (field.decisionNormalizedValue !== null && field.decisionNormalizedValue !== undefined) {
    return field.decisionNormalizedValue;
  }
  if (field.normalizedValue !== null && field.normalizedValue !== undefined) {
    return field.normalizedValue;
  }
  return field.value;
}

function fromExtraction(
  definition: QuotationFieldDefinition,
  fields: readonly ExtractionFieldSnapshot[],
): ConsolidatedField {
  const usable = fields.filter(
    (field) => field.state !== 'rejected' && field.state !== 'missing',
  );
  if (usable.length === 0) {
    return {
      fieldName: definition.name,
      fieldType: definition.type,
      state: 'missing',
      sourceKind: 'system',
      value: null,
      normalizedValue: null,
      provenance: { reason: 'no_usable_extraction' },
      reviewRequired: definition.required,
      reviewReason: definition.required ? 'FIELD_MISSING' : undefined,
      evidenceCount: 0,
    };
  }

  const provenance = {
    source: 'extraction',
    candidates: usable.map((field) => ({
      extractionResultId: field.extractionResultId,
      fieldId: field.fieldId,
      state: field.state,
      evidenceCount: field.evidenceCount,
      quoteSha256:
        typeof field.provenance?.quoteSha256 === 'string'
          ? field.provenance.quoteSha256
          : undefined,
    })),
  };
  const evidenceCount = usable.reduce((total, field) => total + field.evidenceCount, 0);

  if (usable.some((field) => field.state === 'contradictory')) {
    return {
      fieldName: definition.name,
      fieldType: definition.type,
      state: 'contradictory',
      sourceKind: 'extraction',
      value: null,
      normalizedValue: null,
      provenance: {
        ...provenance,
        reason: 'extraction_contradictory',
      },
      reviewRequired: true,
      reviewReason: 'FIELD_CONTRADICTORY',
      evidenceCount,
    };
  }

  if (usable.some((field) => field.state === 'ambiguous')) {
    return {
      fieldName: definition.name,
      fieldType: definition.type,
      state: 'ambiguous',
      sourceKind: 'extraction',
      value: null,
      normalizedValue: null,
      provenance,
      reviewRequired: true,
      reviewReason: 'FIELD_AMBIGUOUS',
      evidenceCount,
    };
  }

  const distinct = new Map<string, ExtractionFieldSnapshot[]>();
  for (const field of usable) {
    const value = valueOf(field);
    if (value === null || value === undefined) continue;
    const key = canonicalJson(value);
    const bucket = distinct.get(key) ?? [];
    bucket.push(field);
    distinct.set(key, bucket);
  }
  if (distinct.size > 1) {
    return {
      fieldName: definition.name,
      fieldType: definition.type,
      state: 'contradictory',
      sourceKind: 'extraction',
      value: null,
      normalizedValue: null,
      provenance: {
        ...provenance,
        reason: 'multiple_distinct_values',
        candidateCount: distinct.size,
      },
      reviewRequired: true,
      reviewReason: 'FIELD_CONTRADICTORY',
      evidenceCount,
    };
  }
  if (distinct.size === 0) {
    return {
      fieldName: definition.name,
      fieldType: definition.type,
      state: 'missing',
      sourceKind: 'extraction',
      value: null,
      normalizedValue: null,
      provenance,
      reviewRequired: definition.required,
      reviewReason: definition.required ? 'FIELD_MISSING' : undefined,
      evidenceCount,
    };
  }

  const [valueKey, bucket] = [...distinct.entries()][0];
  const confirmed = bucket.some(
    (field) => field.state === 'confirmed' && field.decisionValue !== null,
  );
  const validated = bucket.some((field) => field.state === 'validated');
  return {
    fieldName: definition.name,
    fieldType: definition.type,
    state: confirmed ? 'confirmed' : validated ? 'validated' : 'extracted',
    sourceKind: 'extraction',
    value: JSON.parse(valueKey) as unknown,
    normalizedValue: JSON.parse(valueKey) as unknown,
    provenance,
    reviewRequired: !confirmed && definition.required,
    reviewReason: confirmed ? undefined : definition.required ? 'FIELD_NOT_CONFIRMED' : undefined,
    evidenceCount,
  };
}

export function consolidateQuotationFields(
  input: ConsolidationInput,
): ConsolidatedField[] {
  const byName = new Map<string, ExtractionFieldSnapshot[]>();
  for (const field of input.extractionFields) {
    const bucket = byName.get(field.fieldName) ?? [];
    bucket.push(field);
    byName.set(field.fieldName, bucket);
  }
  const overrides = new Map(input.overrides.map((entry) => [entry.fieldName, entry]));
  const names = new Set<string>([
    ...byName.keys(),
    ...overrides.keys(),
  ]);

  const result: ConsolidatedField[] = [];
  for (const name of [...names].sort()) {
    const definition = findQuotationField(name);
    if (!definition) continue;
    const override = overrides.get(name);
    if (override && DECISION_STATES.has(override.state)) {
      result.push({
        fieldName: name,
        fieldType: definition.type,
        state: override.state,
        sourceKind: override.sourceKind,
        value: override.value,
        normalizedValue: override.normalizedValue,
        provenance: {
          ...override.provenance,
          version: override.version,
          extraction: byName.get(name)?.map((field) => ({
            extractionResultId: field.extractionResultId,
            fieldId: field.fieldId,
            state: field.state,
          })) ?? [],
        },
        reviewRequired: false,
        evidenceCount:
          byName.get(name)?.reduce((total, field) => total + field.evidenceCount, 0) ?? 0,
      });
      continue;
    }
    const extraction = fromExtraction(definition, byName.get(name) ?? []);
    if (override && extraction.state === 'missing') {
      result.push({
        ...extraction,
        state: override.state,
        sourceKind: override.sourceKind,
        value: override.value,
        normalizedValue: override.normalizedValue,
        provenance: { ...override.provenance, version: override.version },
      });
      continue;
    }
    result.push(extraction);
  }
  return result;
}
