import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../extraction/extraction-schema.registry';
import { hashJson } from './quotation.canonical';
import {
  QUOTATION_SCHEMA_DIGEST,
  QUOTATION_SCHEMA_ID,
  QUOTATION_SCHEMA_VERSION,
  findQuotationField,
} from './quotation.contract';
import type { ExtractionFieldSnapshot } from './quotation-field.consolidation';

/**
 * Phase 2.8F.5.4.2.1 - versioned extraction-schema -> quotation-schema mapping.
 *
 * This is a CLOSED registry in code, not a configurable transformation engine.
 * Every entry names one source field, one target field and one allowed
 * transformation. A successful mapping is an interpretation, never a
 * validation: it can only preserve or downgrade the server-owned field state,
 * it never invents a value and it never overwrites a human decision.
 */

export const EXTRACTION_QUOTATION_MAPPING_ID = 'vehicle-extraction-to-quotation';
export const EXTRACTION_QUOTATION_MAPPING_VERSION = 1;

export type ExtractionQuotationTransformation =
  | 'identity'
  | 'field_rename'
  | 'enum_equivalence'
  | 'explicit_boolean_declaration'
  | 'money_minor_units';

export type ExtractionQuotationMaxState = 'candidate' | 'validated';

export interface ExtractionQuotationMappingEntry {
  readonly sourceField: string;
  readonly targetField: string;
  readonly transformation: ExtractionQuotationTransformation;
  /** Closed equivalence table for `enum_equivalence`; unknown values stay unresolved. */
  readonly valueEquivalences?: Readonly<Record<string, string>>;
  /** Subject the declaration must be about for `explicit_boolean_declaration`. */
  readonly declarationSubject?: 'adaptations' | 'specialEquipment';
  /** The mapping can never produce a stronger state than this. */
  readonly maxState: ExtractionQuotationMaxState;
  readonly reviewRequired: boolean;
  readonly reviewReason?: string;
  /** Evidence rows are referenced, never copied or rewritten. */
  readonly evidencePolicy: 'preserve';
  readonly provenancePolicy: 'preserve_source_reference';
}

export interface ExtractionQuotationUnmappedField {
  readonly field: string;
  readonly reason: 'no_target_field' | 'sensitive_no_target';
}

export interface ExtractionQuotationMappingContract {
  readonly mappingId: string;
  readonly mappingVersion: number;
  readonly sourceSchemaId: string;
  readonly sourceSchemaVersion: number;
  readonly sourceSchemaDigest: string;
  readonly targetSchemaId: string;
  readonly targetSchemaVersion: number;
  readonly targetSchemaDigest: string;
  readonly entries: readonly ExtractionQuotationMappingEntry[];
  readonly unmappedSourceFields: readonly ExtractionQuotationUnmappedField[];
  readonly digest: string;
}

export interface MappingIdentity {
  sourceSchemaId: string;
  sourceSchemaVersion: number;
  sourceSchemaDigest?: string;
  targetSchemaId: string;
  targetSchemaVersion: number;
  targetSchemaDigest?: string;
}

export class ExtractionQuotationMappingError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ExtractionQuotationMappingError';
  }
}

/** States ordered by authority. Mapping never moves a field up this scale. */
const STATE_RANK: Readonly<Record<string, number>> = Object.freeze({
  missing: 0,
  rejected: 0,
  ambiguous: 1,
  contradictory: 1,
  candidate: 2,
  validated: 3,
  confirmed: 4,
});

function weakerState(sourceState: string, maxState: ExtractionQuotationMaxState): string {
  const sourceRank = STATE_RANK[sourceState] ?? 0;
  const maxRank = maxState === 'validated' ? STATE_RANK.validated! : STATE_RANK.candidate!;
  if (sourceRank <= maxRank) return sourceState;
  return maxState;
}

function contractDigest(
  definition: Omit<ExtractionQuotationMappingContract, 'digest'>,
): string {
  return hashJson({
    mappingId: definition.mappingId,
    mappingVersion: definition.mappingVersion,
    sourceSchemaId: definition.sourceSchemaId,
    sourceSchemaVersion: definition.sourceSchemaVersion,
    sourceSchemaDigest: definition.sourceSchemaDigest,
    targetSchemaId: definition.targetSchemaId,
    targetSchemaVersion: definition.targetSchemaVersion,
    targetSchemaDigest: definition.targetSchemaDigest,
    entries: definition.entries,
    unmappedSourceFields: definition.unmappedSourceFields,
  });
}

function defineContract(
  definition: Omit<ExtractionQuotationMappingContract, 'digest'>,
): ExtractionQuotationMappingContract {
  const seenSources = new Set<string>();
  const seenTargets = new Set<string>();
  for (const entry of definition.entries) {
    if (seenSources.has(entry.sourceField)) {
      throw new ExtractionQuotationMappingError('mapping_source_field_duplicated');
    }
    if (seenTargets.has(entry.targetField)) {
      throw new ExtractionQuotationMappingError('mapping_target_field_duplicated');
    }
    seenSources.add(entry.sourceField);
    seenTargets.add(entry.targetField);
    if (
      entry.transformation === 'enum_equivalence' &&
      (!entry.valueEquivalences || Object.keys(entry.valueEquivalences).length === 0)
    ) {
      throw new ExtractionQuotationMappingError('mapping_enum_table_missing');
    }
    if (
      entry.transformation === 'explicit_boolean_declaration' &&
      entry.declarationSubject === undefined
    ) {
      throw new ExtractionQuotationMappingError('mapping_declaration_subject_missing');
    }
  }
  return Object.freeze({ ...definition, digest: contractDigest(definition) });
}

function vehicleContract(
  sourceVersion: number,
  sourceDigest: string,
  unmappedSourceFields: readonly ExtractionQuotationUnmappedField[],
): ExtractionQuotationMappingContract {
  return defineContract({
    mappingId: EXTRACTION_QUOTATION_MAPPING_ID,
    mappingVersion: EXTRACTION_QUOTATION_MAPPING_VERSION,
    sourceSchemaId: 'vehicle-quotation',
    sourceSchemaVersion: sourceVersion,
    sourceSchemaDigest: sourceDigest,
    targetSchemaId: QUOTATION_SCHEMA_ID,
    targetSchemaVersion: QUOTATION_SCHEMA_VERSION,
    targetSchemaDigest: QUOTATION_SCHEMA_DIGEST,
    entries: Object.freeze([
      {
        sourceField: 'brand',
        targetField: 'make',
        transformation: 'field_rename',
        maxState: 'validated',
        reviewRequired: false,
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
      ...[
        'model',
        'version',
        'year',
        'postalCode',
        'state',
        'municipality',
        'armored',
      ].map(
        (field): ExtractionQuotationMappingEntry => ({
          sourceField: field,
          targetField: field,
          transformation: 'identity',
          maxState: 'validated',
          reviewRequired: false,
          evidencePolicy: 'preserve',
          provenancePolicy: 'preserve_source_reference',
        }),
      ),
      {
        sourceField: 'invoiceValue',
        targetField: 'invoiceValue',
        transformation: 'money_minor_units',
        maxState: 'validated',
        reviewRequired: true,
        reviewReason: 'customer_confirmation_required',
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
      {
        sourceField: 'personType',
        targetField: 'personType',
        transformation: 'enum_equivalence',
        valueEquivalences: Object.freeze({ fisica: 'individual', moral: 'company' }),
        maxState: 'candidate',
        reviewRequired: true,
        reviewReason: 'mapping_enum_interpreted',
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
      {
        sourceField: 'particularUse',
        targetField: 'privateUse',
        transformation: 'field_rename',
        maxState: 'validated',
        reviewRequired: true,
        reviewReason: 'private_use_requires_confirmation',
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
      {
        sourceField: 'adaptations',
        targetField: 'adaptations',
        transformation: 'explicit_boolean_declaration',
        declarationSubject: 'adaptations',
        maxState: 'candidate',
        reviewRequired: true,
        reviewReason: 'mapping_declaration_interpreted',
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
      {
        sourceField: 'specialEquipment',
        targetField: 'specialEquipment',
        transformation: 'explicit_boolean_declaration',
        declarationSubject: 'specialEquipment',
        maxState: 'candidate',
        reviewRequired: true,
        reviewReason: 'mapping_declaration_interpreted',
        evidencePolicy: 'preserve',
        provenancePolicy: 'preserve_source_reference',
      },
    ]),
    unmappedSourceFields,
  });
}

function sourceSchemaDigest(schemaId: string, version: number): string {
  const schema = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.get(schemaId, version);
  if (!schema) throw new ExtractionQuotationMappingError('mapping_source_schema_unknown');
  return schema.digest;
}

const V1_DIGEST = sourceSchemaDigest('vehicle-quotation', 1);
const V2_DIGEST = sourceSchemaDigest('vehicle-quotation', 2);

const CONTRACTS: readonly ExtractionQuotationMappingContract[] = Object.freeze([
  vehicleContract(1, V1_DIGEST, [
    { field: 'dateOfBirth', reason: 'sensitive_no_target' },
  ]),
  vehicleContract(2, V2_DIGEST, [
    { field: 'dateOfBirth', reason: 'sensitive_no_target' },
    { field: 'customerEmail', reason: 'sensitive_no_target' },
    { field: 'vin', reason: 'no_target_field' },
  ]),
]);

/**
 * Closed lookup. Every identity component (schema id, version and, when the
 * caller supplies it, digest) must match the pinned contract.
 */
export class ExtractionQuotationMappingRegistry {
  constructor(private readonly contracts: readonly ExtractionQuotationMappingContract[]) {}

  resolve(identity: MappingIdentity): ExtractionQuotationMappingContract | null {
    for (const contract of this.contracts) {
      if (
        contract.sourceSchemaId !== identity.sourceSchemaId ||
        contract.sourceSchemaVersion !== identity.sourceSchemaVersion ||
        contract.targetSchemaId !== identity.targetSchemaId ||
        contract.targetSchemaVersion !== identity.targetSchemaVersion
      ) {
        continue;
      }
      if (
        identity.sourceSchemaDigest !== undefined &&
        contract.sourceSchemaDigest !== identity.sourceSchemaDigest
      ) {
        continue;
      }
      if (
        identity.targetSchemaDigest !== undefined &&
        contract.targetSchemaDigest !== identity.targetSchemaDigest
      ) {
        continue;
      }
      return contract;
    }
    return null;
  }

  list(): readonly ExtractionQuotationMappingContract[] {
    return this.contracts;
  }
}

export const EXTRACTION_QUOTATION_MAPPING_REGISTRY =
  new ExtractionQuotationMappingRegistry(CONTRACTS);

// ── Value transformations ───────────────────────────────────────────────────

type ValueOutcome =
  | { kind: 'mapped'; value: unknown; interpretation: 'direct' | 'interpreted' }
  | { kind: 'unresolved'; reason: string }
  | { kind: 'contradictory'; reason: string };

function direct(value: unknown): ValueOutcome {
  return { kind: 'mapped', value, interpretation: 'direct' };
}

function normalizeDeclaration(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const DECLARATION_SUBJECTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  adaptations: ['adaptacion', 'adaptaciones'],
  specialEquipment: ['equipo especial', 'equipamiento especial', 'equipo'],
  armored: ['blindaje', 'blindado', 'armadura', 'blindada'],
});

const UNCERTAIN_MARKERS = [
  'no se',
  'no sabemos',
  'desconocido',
  'desconocida',
  'tal vez',
  'quizas',
  'posiblemente',
  'podria',
  'en su caso',
  'no aplica',
  'pendiente',
  'por confirmar',
];

const NEGATIVE_TOKENS = new Set(['no', 'sin', 'ninguna', 'ninguno', 'ningun', 'false', 'falso']);
const POSITIVE_TOKENS = new Set(['si', 'true', 'verdadero', 'con']);

function mentionsSubject(text: string, subject: keyof typeof DECLARATION_SUBJECTS): boolean {
  return DECLARATION_SUBJECTS[subject]!.some((word) => text.includes(word));
}

/**
 * Turns an explicit declaration into a boolean candidate.
 *
 * Only an explicit statement about the field's own subject is accepted:
 * `true` for an explicit presence, `false` for an explicit absence. Absence of
 * information, uncertainty, a statement about another subject, or conflicting
 * statements are never coerced. `Boolean(text)` is never used.
 */
export function classifyBooleanDeclaration(
  value: unknown,
  subject: 'adaptations' | 'specialEquipment',
): ValueOutcome {
  if (typeof value === 'boolean') return direct(value);
  if (typeof value !== 'string') return { kind: 'unresolved', reason: 'declaration_not_text' };
  const text = normalizeDeclaration(value);
  if (text.length === 0) return { kind: 'unresolved', reason: 'declaration_empty' };
  if (UNCERTAIN_MARKERS.some((marker) => text.includes(marker))) {
    return { kind: 'unresolved', reason: 'declaration_uncertain' };
  }
  for (const other of Object.keys(DECLARATION_SUBJECTS) as Array<keyof typeof DECLARATION_SUBJECTS>) {
    if (other !== subject && mentionsSubject(text, other)) {
      return { kind: 'unresolved', reason: 'declaration_other_subject' };
    }
  }

  // "no cuenta con X" is an explicit absence, not a positive "con X".
  const normalizedPolarity = text
    .replace(/\bno\s+(cuenta con|tiene|incluye|presenta|posee)\b/g, ' sin ')
    .trim();
  const tokens = normalizedPolarity.split(' ').filter((token) => token.length > 0);
  const hasNegativeToken = tokens.some((token) => NEGATIVE_TOKENS.has(token));
  const hasPositiveToken = tokens.some((token) => POSITIVE_TOKENS.has(token));
  const subjectWords = DECLARATION_SUBJECTS[subject]!;
  const subjectMentioned = subjectWords.some((word) => text.includes(word));

  const interpreted = (value: boolean): ValueOutcome => ({
    kind: 'mapped',
    value,
    interpretation: 'interpreted',
  });

  if (!subjectMentioned) {
    // A bare polarity word still declares the field's own subject:
    // "sí" / "no" in the adaptations field. Anything else is not a declaration.
    if (tokens.length === 1 && hasPositiveToken) return interpreted(true);
    if (tokens.length === 1 && hasNegativeToken) return interpreted(false);
    return { kind: 'unresolved', reason: 'declaration_not_explicit' };
  }

  if (hasNegativeToken && hasPositiveToken) {
    return { kind: 'contradictory', reason: 'declaration_conflicting_polarity' };
  }
  if (hasNegativeToken) return interpreted(false);
  if (hasPositiveToken) return interpreted(true);
  // "Adaptaciones" alone states the subject but not its polarity.
  return { kind: 'unresolved', reason: 'declaration_polarity_missing' };
}

function mapMoney(value: unknown): ValueOutcome {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    return { kind: 'unresolved', reason: 'money_not_integer_minor_units' };
  }
  return direct(value);
}

function targetValueValid(targetField: string, value: unknown): { ok: true } | { ok: false; reason: string } {
  const definition = findQuotationField(targetField);
  if (!definition) return { ok: false, reason: 'target_field_unknown' };
  switch (definition.type) {
    case 'string':
      if (typeof value !== 'string') return { ok: false, reason: 'target_type_string' };
      if (value.trim().length === 0 || value.length > 255) {
        return { ok: false, reason: 'target_length' };
      }
      if (definition.pattern && !new RegExp(definition.pattern).test(value)) {
        return { ok: false, reason: 'target_pattern' };
      }
      return { ok: true };
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { ok: false, reason: 'target_type_integer' };
      }
      if (definition.min !== undefined && value < definition.min) {
        return { ok: false, reason: 'target_min' };
      }
      if (definition.max !== undefined && value > definition.max) {
        return { ok: false, reason: 'target_max' };
      }
      return { ok: true };
    case 'money':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return { ok: false, reason: 'target_type_money' };
      }
      return { ok: true };
    case 'boolean':
      return typeof value === 'boolean'
        ? { ok: true }
        : { ok: false, reason: 'target_type_boolean' };
    case 'enum':
      return typeof value === 'string' && definition.enumValues?.includes(value)
        ? { ok: true }
        : { ok: false, reason: 'target_enum' };
  }
}

function transformValue(
  entry: ExtractionQuotationMappingEntry,
  value: unknown,
): ValueOutcome {
  switch (entry.transformation) {
    case 'identity':
    case 'field_rename': {
      if (value === undefined) return { kind: 'unresolved', reason: 'value_absent' };
      const valid = targetValueValid(entry.targetField, value);
      return valid.ok ? direct(value) : { kind: 'unresolved', reason: valid.reason };
    }
    case 'enum_equivalence': {
      if (typeof value !== 'string') return { kind: 'unresolved', reason: 'enum_not_text' };
      const mapped = entry.valueEquivalences?.[value];
      if (mapped === undefined) return { kind: 'unresolved', reason: 'enum_value_unknown' };
      return { kind: 'mapped', value: mapped, interpretation: 'interpreted' };
    }
    case 'explicit_boolean_declaration':
      return classifyBooleanDeclaration(value, entry.declarationSubject!);
    case 'money_minor_units':
      return mapMoney(value);
  }
}

// ── Field mapping ───────────────────────────────────────────────────────────

export interface ExtractionQuotationMappingOutcome {
  mappingId: string;
  mappingVersion: number;
  mappingDigest: string;
  fields: ExtractionFieldSnapshot[];
  unmapped: Array<{ fieldName: string; reason: string }>;
  unresolved: Array<{ fieldName: string; targetField: string; reason: string }>;
}

function isUsable(field: ExtractionFieldSnapshot): boolean {
  return field.state !== 'missing' && field.state !== 'rejected';
}

/**
 * Maps persisted extraction fields onto quotation field names.
 *
 * - ambiguous/contradictory states are preserved, never resolved by mapping;
 * - `missing`/`rejected` rows produce nothing;
 * - a successful mapping can only keep or lower the field state;
 * - the source extraction result/field ids and evidence count stay attached.
 */
export function applyExtractionQuotationMapping(
  contract: ExtractionQuotationMappingContract,
  fields: readonly ExtractionFieldSnapshot[],
): ExtractionQuotationMappingOutcome {
  const entryBySource = new Map(contract.entries.map((entry) => [entry.sourceField, entry]));
  const mapped: ExtractionFieldSnapshot[] = [];
  const unmapped: Array<{ fieldName: string; reason: string }> = [];
  const unresolved: Array<{ fieldName: string; targetField: string; reason: string }> = [];

  for (const field of fields) {
    if (!isUsable(field)) continue;
    const entry = entryBySource.get(field.fieldName);
    if (!entry) {
      const declared = contract.unmappedSourceFields.find((item) => item.field === field.fieldName);
      unmapped.push({ fieldName: field.fieldName, reason: declared?.reason ?? 'no_mapping_entry' });
      continue;
    }

    const mappingProvenance = {
      mappingId: contract.mappingId,
      mappingVersion: contract.mappingVersion,
      mappingDigest: contract.digest,
      sourceField: field.fieldName,
      targetField: entry.targetField,
      transformation: entry.transformation,
      sourceState: field.state,
      sourceSchemaId: contract.sourceSchemaId,
      sourceSchemaVersion: contract.sourceSchemaVersion,
      ...(entry.reviewRequired
        ? { reviewRequired: true, reviewReason: entry.reviewReason ?? 'mapping_requires_review' }
        : {}),
    };
    const base = {
      extractionResultId: field.extractionResultId,
      fieldId: field.fieldId,
      fieldName: entry.targetField,
      decisionValue: null,
      decisionNormalizedValue: null,
      evidenceCount: field.evidenceCount,
    } as const;
    const provenance = { ...field.provenance, mapping: mappingProvenance };

    if (field.state === 'ambiguous' || field.state === 'contradictory') {
      mapped.push({
        ...base,
        state: field.state,
        value: null,
        normalizedValue: null,
        provenance: { ...provenance, reason: 'mapping_preserved_unresolved_state' },
      });
      continue;
    }

    const effective = field.normalizedValue ?? field.value;
    const outcome = transformValue(entry, effective);
    if (outcome.kind === 'contradictory') {
      mapped.push({
        ...base,
        state: 'contradictory',
        value: null,
        normalizedValue: null,
        provenance: { ...provenance, reason: outcome.reason },
      });
      continue;
    }
    if (outcome.kind === 'unresolved') {
      unresolved.push({ fieldName: field.fieldName, targetField: entry.targetField, reason: outcome.reason });
      mapped.push({
        ...base,
        state: 'ambiguous',
        value: null,
        normalizedValue: null,
        provenance: { ...provenance, reason: outcome.reason },
      });
      continue;
    }

    const state = weakerState(field.state, entry.maxState);
    const decisionValue =
      field.decisionValue === null || field.decisionValue === undefined
        ? null
        : transformValue(entry, field.decisionValue);
    const decisionNormalizedValue =
      field.decisionNormalizedValue === null || field.decisionNormalizedValue === undefined
        ? null
        : transformValue(entry, field.decisionNormalizedValue);

    mapped.push({
      ...base,
      state,
      value: outcome.value,
      normalizedValue: outcome.value,
      decisionValue:
        decisionValue && decisionValue.kind === 'mapped' ? decisionValue.value : null,
      decisionNormalizedValue:
        decisionNormalizedValue && decisionNormalizedValue.kind === 'mapped'
          ? decisionNormalizedValue.value
          : null,
      provenance: {
        ...provenance,
        interpretation: outcome.interpretation,
        ...(entry.transformation === 'money_minor_units'
          ? { moneyUnit: 'minor_units', currency: 'unspecified' }
          : {}),
      },
    });
  }

  return {
    mappingId: contract.mappingId,
    mappingVersion: contract.mappingVersion,
    mappingDigest: contract.digest,
    fields: mapped,
    unmapped,
    unresolved,
  };
}
