/**
 * Phase 2.8E.4 - untrusted provider output parser, evidence verifier and
 * deterministic field validator.
 *
 * Everything a provider returns is `unknown`. It is parsed with strict,
 * closed shapes first (extra keys are rejected, never ignored), then evidence
 * is located in the persisted page text, then declarative schema rules run.
 * No expression from data is evaluated and no value is auto-corrected.
 */

import { createHash } from 'node:crypto';
import {
  canonicalJson,
  type ExtractionDependentRule,
  type ExtractionFieldDefinition,
  type PinnedExtractionSchema,
} from './extraction-schema.contract';
import { EXTRACTION_CATALOGS, UNKNOWN_DOCUMENT_CLASSIFICATION } from './extraction-schema.registry';
import {
  isJsonScalar,
  type FieldProvenance,
  type JsonScalar,
  type StructuredFieldState,
  type ValidatedExtractionField,
  type VerifiedFieldEvidence,
} from './extraction-field.contract';

export const FIELD_EVIDENCE_NORMALIZATION_VERSION = 'field-evidence-1';

export class ExtractionOutputRejected extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message === code ? code : `${code}: ${message}`);
    this.name = 'ExtractionOutputRejected';
  }
}

export interface PersistedExtractionPage {
  id: string;
  pageNumber: number;
  text: string;
  textSha256: string;
  /** Source extraction method when the caller knows it; never model-supplied. */
  extractionMethod?: 'native_pdf' | 'ocr' | 'hybrid' | 'unsupported';
}

const USABLE_PAGE_METHODS = new Set(['native_pdf', 'ocr', 'hybrid']);

/**
 * Provider-declared interpretation marker. It is candidate data, never an
 * authority: the server decides the field state from it.
 */
export type ProviderAmbiguity = 'ambiguous' | 'contradictory';

export const PROVIDER_AMBIGUITY_VALUES: readonly ProviderAmbiguity[] = [
  'ambiguous',
  'contradictory',
];

export interface ParsedProviderField {
  field: string;
  value: JsonScalar;
  pageNumber?: number;
  quote?: string;
  startOffset?: number;
  endOffset?: number;
  providerConfidence?: number;
  ambiguity?: ProviderAmbiguity;
}

export interface ParsedProviderOutput {
  providerId: string;
  providerVersion: string;
  classification: string;
  classificationContained: boolean;
  fields: ParsedProviderField[];
  warnings: string[];
}

export interface OutputParseLimits {
  maxFields: number;
  maxValueChars: number;
  maxEvidenceChars: number;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const PROVIDER_OUTPUT_KEYS = new Set([
  'providerId',
  'providerVersion',
  'classification',
  'fields',
  'warnings',
]);
const PROVIDER_FIELD_KEYS = new Set([
  'field',
  'value',
  'pageNumber',
  'quote',
  'startOffset',
  'endOffset',
  'providerConfidence',
  'ambiguity',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  code: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new ExtractionOutputRejected(code, `${code}:${key}`);
  }
}

/** Persisted pages are the evidence authority; a tampered text never passes. */
export function verifyPersistedPages(pages: readonly PersistedExtractionPage[]): void {
  if (pages.length === 0) throw new ExtractionOutputRejected('extraction_source_has_no_pages');
  const seen = new Set<number>();
  for (const page of pages) {
    if (!Number.isInteger(page.pageNumber) || page.pageNumber < 1) {
      throw new ExtractionOutputRejected('extraction_page_number_invalid');
    }
    if (seen.has(page.pageNumber)) {
      throw new ExtractionOutputRejected('extraction_page_duplicated');
    }
    seen.add(page.pageNumber);
    if (page.extractionMethod !== undefined && !USABLE_PAGE_METHODS.has(page.extractionMethod)) {
      throw new ExtractionOutputRejected('extraction_page_method_unsupported');
    }
    if (sha256(page.text) !== page.textSha256) {
      throw new ExtractionOutputRejected('extraction_page_integrity_failed');
    }
  }
}

/**
 * Strict parse. A provider object with `tenantId`, `state`, `tool`, a nested
 * value or any other undeclared member is rejected as a whole.
 */
export function parseProviderOutput(
  raw: unknown,
  expected: { providerId: string; providerVersion: string; schema: PinnedExtractionSchema },
  limits: OutputParseLimits,
): ParsedProviderOutput {
  if (!isPlainObject(raw)) throw new ExtractionOutputRejected('extraction_output_not_object');
  assertOnlyKeys(raw, PROVIDER_OUTPUT_KEYS, 'extraction_output_property_forbidden');

  const { providerId, providerVersion, classification, fields, warnings } = raw;
  if (providerId !== expected.providerId || providerVersion !== expected.providerVersion) {
    throw new ExtractionOutputRejected('extraction_provider_identity_mismatch');
  }
  if (typeof classification !== 'string' || classification.length > 64) {
    throw new ExtractionOutputRejected('extraction_classification_invalid');
  }
  if (!Array.isArray(fields)) throw new ExtractionOutputRejected('extraction_fields_not_array');
  if (fields.length > limits.maxFields) {
    throw new ExtractionOutputRejected('extraction_output_too_many_fields');
  }

  const classificationCatalog = EXTRACTION_CATALOGS.get('document_classifications');
  const knownClassification =
    classificationCatalog?.entries.some((entry) => entry.value === classification) ?? false;
  const classificationContained = !knownClassification;

  const parsedWarnings: string[] = [];
  if (warnings !== undefined) {
    if (!Array.isArray(warnings) || warnings.length > 20) {
      throw new ExtractionOutputRejected('extraction_warnings_invalid');
    }
    for (const warning of warnings) {
      if (typeof warning !== 'string' || warning.length > 200) {
        throw new ExtractionOutputRejected('extraction_warnings_invalid');
      }
      parsedWarnings.push(warning);
    }
  }

  const declared = new Set(expected.schema.fields.map((field) => field.name));
  const parsedFields: ParsedProviderField[] = [];
  for (const entry of fields) {
    if (!isPlainObject(entry)) throw new ExtractionOutputRejected('extraction_field_not_object');
    assertOnlyKeys(entry, PROVIDER_FIELD_KEYS, 'extraction_field_property_forbidden');

    const name = entry.field;
    if (typeof name !== 'string' || !declared.has(name)) {
      throw new ExtractionOutputRejected('extraction_field_not_in_schema', String(name));
    }
    if (!isJsonScalar(entry.value)) {
      throw new ExtractionOutputRejected('extraction_value_not_scalar', name);
    }
    if (typeof entry.value === 'string') {
      if (entry.value.length > limits.maxValueChars) {
        throw new ExtractionOutputRejected('extraction_value_too_long', name);
      }
      if (entry.value.includes('\u0000')) {
        throw new ExtractionOutputRejected('extraction_value_control_character', name);
      }
    }
    if (entry.pageNumber !== undefined && (!Number.isInteger(entry.pageNumber) || (entry.pageNumber as number) < 1)) {
      throw new ExtractionOutputRejected('extraction_evidence_page_invalid', name);
    }
    if (entry.quote !== undefined) {
      if (
        typeof entry.quote !== 'string' ||
        entry.quote.length === 0 ||
        entry.quote.length > limits.maxEvidenceChars ||
        entry.quote.includes('\u0000')
      ) {
        throw new ExtractionOutputRejected('extraction_evidence_quote_invalid', name);
      }
    }
    const hasStart = entry.startOffset !== undefined;
    const hasEnd = entry.endOffset !== undefined;
    if (hasStart !== hasEnd) {
      throw new ExtractionOutputRejected('extraction_evidence_offsets_incomplete', name);
    }
    if (hasStart) {
      if (
        !Number.isInteger(entry.startOffset) ||
        !Number.isInteger(entry.endOffset) ||
        (entry.startOffset as number) < 0 ||
        (entry.endOffset as number) <= (entry.startOffset as number)
      ) {
        throw new ExtractionOutputRejected('extraction_evidence_offsets_invalid', name);
      }
    }
    if (entry.providerConfidence !== undefined) {
      if (
        typeof entry.providerConfidence !== 'number' ||
        !Number.isFinite(entry.providerConfidence) ||
        entry.providerConfidence < 0 ||
        entry.providerConfidence > 1
      ) {
        throw new ExtractionOutputRejected('extraction_confidence_invalid', name);
      }
    }
    if (
      entry.ambiguity !== undefined &&
      !(PROVIDER_AMBIGUITY_VALUES as readonly unknown[]).includes(entry.ambiguity)
    ) {
      throw new ExtractionOutputRejected('extraction_ambiguity_invalid', name);
    }

    parsedFields.push({
      field: name,
      value: entry.value,
      pageNumber: entry.pageNumber as number | undefined,
      quote: entry.quote as string | undefined,
      startOffset: entry.startOffset as number | undefined,
      endOffset: entry.endOffset as number | undefined,
      providerConfidence: entry.providerConfidence as number | undefined,
      ambiguity: entry.ambiguity as ProviderAmbiguity | undefined,
    });
  }

  return {
    providerId: expected.providerId,
    providerVersion: expected.providerVersion,
    classification: classificationContained ? UNKNOWN_DOCUMENT_CLASSIFICATION : classification,
    classificationContained,
    fields: parsedFields,
    warnings: parsedWarnings,
  };
}

/**
 * Locates the quote in the persisted page text. A model-supplied offset is
 * checked, never trusted; a quote that does not exist is rejected.
 */
export function resolveFieldEvidence(
  field: ParsedProviderField,
  pages: ReadonlyMap<number, PersistedExtractionPage>,
): VerifiedFieldEvidence[] {
  if (field.quote === undefined) return [];
  if (field.pageNumber === undefined) {
    throw new ExtractionOutputRejected('extraction_evidence_page_missing', field.field);
  }
  const page = pages.get(field.pageNumber);
  if (!page) throw new ExtractionOutputRejected('extraction_evidence_page_not_found', field.field);
  if (page.extractionMethod !== undefined && !USABLE_PAGE_METHODS.has(page.extractionMethod)) {
    throw new ExtractionOutputRejected('extraction_page_method_unsupported', field.field);
  }
  if (sha256(page.text) !== page.textSha256) {
    throw new ExtractionOutputRejected('extraction_page_integrity_failed', field.field);
  }

  let start: number;
  let end: number;
  if (field.startOffset !== undefined && field.endOffset !== undefined) {
    start = field.startOffset;
    end = field.endOffset;
    if (start < 0 || end > page.text.length || page.text.slice(start, end) !== field.quote) {
      throw new ExtractionOutputRejected('extraction_evidence_offset_mismatch', field.field);
    }
  } else {
    const first = page.text.indexOf(field.quote);
    if (first < 0) {
      throw new ExtractionOutputRejected('extraction_evidence_fabricated', field.field);
    }
    if (page.text.indexOf(field.quote, first + 1) >= 0) {
      // Two possible locations: no safe choice is made.
      throw new ExtractionOutputRejected('extraction_evidence_ambiguous', field.field);
    }
    start = first;
    end = first + field.quote.length;
  }

  return [
    {
      pageId: page.id,
      pageNumber: page.pageNumber,
      startOffset: start,
      endOffset: end,
      quoteSha256: sha256(field.quote),
      normalizedTextSha256: page.textSha256,
      normalizationVersion: FIELD_EVIDENCE_NORMALIZATION_VERSION,
    },
  ];
}

/**
 * Weak, deterministic support of a value by its verified quote.
 *
 * It is NOT entailment: a matching substring or number never proves that the
 * model read the document correctly. `indeterminate` means the comparison
 * itself cannot be decided deterministically (booleans, locale-ambiguous
 * dates), and the caller must not promote it to `validated`.
 */
export type EvidenceValueSupport = 'supported' | 'unsupported' | 'indeterminate';

const comparisonText = (value: string): string =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

interface DecimalInterpretation {
  digits: bigint;
  scale: number;
}

function numberTokenInterpretations(token: string): DecimalInterpretation[] {
  const interpretations: DecimalInterpretation[] = [];
  const digitsOnly = token.replace(/[^\d]/g, '');
  if (digitsOnly.length > 0) {
    interpretations.push({ digits: BigInt(digitsOnly), scale: 0 });
  }
  const lastSeparator = Math.max(token.lastIndexOf('.'), token.lastIndexOf(','));
  if (lastSeparator >= 0) {
    const fraction = token.slice(lastSeparator + 1);
    const whole = token.slice(0, lastSeparator).replace(/[^\d]/g, '');
    if (/^\d{1,6}$/.test(fraction) && `${whole}${fraction}`.length > 0) {
      interpretations.push({
        digits: BigInt(`${whole}${fraction}`),
        scale: fraction.length,
      });
    }
  }
  return interpretations;
}

const NUMBER_TOKEN = /\d+(?:[.,]\d+)*/g;

function integerSupport(value: number, quote: string, majorUnitsScale?: number): EvidenceValueSupport {
  if (!Number.isSafeInteger(value)) return 'indeterminate';
  const tokens = quote.match(NUMBER_TOKEN) ?? [];
  if (tokens.length === 0) return 'unsupported';
  const candidates = new Set<bigint>([BigInt(value)]);
  if (
    majorUnitsScale !== undefined &&
    value % 10 ** majorUnitsScale === 0
  ) {
    candidates.add(BigInt(value / 10 ** majorUnitsScale));
  }
  for (const token of tokens) {
    for (const interpretation of numberTokenInterpretations(token)) {
      const factor = 10n ** BigInt(interpretation.scale);
      for (const candidate of candidates) {
        if (interpretation.digits === candidate * factor) return 'supported';
      }
    }
  }
  return 'unsupported';
}

function numberSupport(value: number, quote: string): EvidenceValueSupport {
  if (!Number.isFinite(value)) return 'indeterminate';
  if (Number.isSafeInteger(value)) return integerSupport(value, quote);
  const tokens = quote.match(NUMBER_TOKEN) ?? [];
  if (tokens.length === 0) return 'unsupported';
  for (const token of tokens) {
    for (const interpretation of numberTokenInterpretations(token)) {
      if (Number(interpretation.digits) / 10 ** interpretation.scale === value) {
        return 'supported';
      }
    }
  }
  return 'unsupported';
}

function dateSupport(value: string, quote: string): EvidenceValueSupport {
  const normalizedQuote = comparisonText(quote);
  if (normalizedQuote.includes(value)) return 'supported';
  const [year, month, day] = value.split('-');
  if (
    new RegExp(`\\b${year}[/.]${month}[/.]${day}\\b`).test(normalizedQuote)
  ) {
    return 'supported';
  }
  // A day/month/year style date is locale-ambiguous: never guessed.
  if (/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(normalizedQuote)) {
    return 'indeterminate';
  }
  return 'unsupported';
}

export function evaluateEvidenceValueSupport(
  definition: ExtractionFieldDefinition,
  value: JsonScalar,
  quote: string,
): EvidenceValueSupport {
  switch (definition.type) {
    case 'string':
    case 'enum': {
      if (typeof value !== 'string') return 'indeterminate';
      const normalized = comparisonText(value);
      if (normalized.length === 0) return 'indeterminate';
      return comparisonText(quote).includes(normalized) ? 'supported' : 'unsupported';
    }
    case 'integer':
      return typeof value === 'number' ? integerSupport(value, quote) : 'indeterminate';
    case 'money':
      // The reference money contract is an integer in minor units (MXN cents).
      return typeof value === 'number'
        ? integerSupport(value, quote, 2)
        : 'indeterminate';
    case 'number':
      return typeof value === 'number' ? numberSupport(value, quote) : 'indeterminate';
    case 'date':
      return typeof value === 'string' ? dateSupport(value, quote) : 'indeterminate';
    case 'boolean':
      // Deciding true/false from prose is interpretation, not a deterministic
      // check. It always requires human review.
      return 'indeterminate';
    default:
      return 'indeterminate';
  }
}

const isRealDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const FORMAT_CHECKS: Record<string, (value: string) => boolean> = {
  postal_code_mx: (value) => /^\d{5}$/.test(value),
  vin: (value) => /^[A-HJ-NPR-Z0-9]{17}$/.test(value),
  email: (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  currency_code: (value) => /^[A-Z]{3}$/.test(value),
};

interface TypeOutcome {
  normalized: JsonScalar;
  code?: string;
}

/** Type/shape normalization only. Catalogue and dependency checks come later. */
export function normalizeTypedValue(
  definition: ExtractionFieldDefinition,
  value: JsonScalar,
): TypeOutcome {
  switch (definition.type) {
    case 'string':
    case 'enum': {
      if (typeof value !== 'string') return { normalized: value, code: 'extraction_field_type_mismatch' };
      const normalized = value.trim();
      if (normalized.length === 0) return { normalized, code: 'extraction_field_empty' };
      if (definition.maxLength !== undefined && [...normalized].length > definition.maxLength) {
        return { normalized, code: 'extraction_field_too_long' };
      }
      if (definition.format !== undefined) {
        const check = FORMAT_CHECKS[definition.format];
        if (!check || !check(definition.format === 'vin' ? normalized.toUpperCase() : normalized)) {
          return { normalized, code: 'extraction_field_format_invalid' };
        }
      }
      if (definition.type === 'enum') {
        if (!definition.enumValues?.includes(normalized)) {
          return { normalized, code: 'extraction_field_enum_invalid' };
        }
      }
      return { normalized: definition.format === 'vin' ? normalized.toUpperCase() : normalized };
    }
    case 'integer':
    case 'money': {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { normalized: value, code: 'extraction_field_type_mismatch' };
      }
      return { normalized: value };
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { normalized: value, code: 'extraction_field_type_mismatch' };
      }
      return { normalized: value };
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        return { normalized: value, code: 'extraction_field_type_mismatch' };
      }
      return { normalized: value };
    }
    case 'date': {
      if (typeof value !== 'string' || !isRealDate(value)) {
        return { normalized: value, code: 'extraction_field_date_invalid' };
      }
      return { normalized: value };
    }
    default:
      return { normalized: value, code: 'extraction_field_type_unknown' };
  }
}

export function validateScalarAgainstDefinition(
  definition: ExtractionFieldDefinition,
  value: JsonScalar,
): { ok: true; normalized: JsonScalar } | { ok: false; code: string } {
  const typed = normalizeTypedValue(definition, value);
  if (typed.code) return { ok: false, code: typed.code };
  if (
    definition.minimum !== undefined &&
    typeof typed.normalized === 'number' &&
    typed.normalized < definition.minimum
  ) {
    return { ok: false, code: 'extraction_field_below_minimum' };
  }
  if (
    definition.maximum !== undefined &&
    typeof typed.normalized === 'number' &&
    typed.normalized > definition.maximum
  ) {
    return { ok: false, code: 'extraction_field_above_maximum' };
  }
  if (
    definition.catalog !== undefined &&
    typeof typed.normalized === 'string' &&
    !catalogHas(definition.catalog, typed.normalized)
  ) {
    return { ok: false, code: 'extraction_field_catalog_mismatch' };
  }
  return { ok: true, normalized: typed.normalized };
}

function catalogHas(catalogId: string, value: string, parent?: string): boolean {
  const catalog = EXTRACTION_CATALOGS.get(catalogId);
  if (!catalog) return false;
  return catalog.entries.some(
    (entry) => entry.value === value && (parent === undefined || entry.parent === parent),
  );
}

function present(field: ValidatedExtractionField): boolean {
  return field.state === 'validated' || field.state === 'confirmed' || field.state === 'candidate';
}

function applyDependencies(
  fields: Map<string, ValidatedExtractionField>,
  rules: readonly ExtractionDependentRule[],
): void {
  for (const rule of rules) {
    const field = fields.get(rule.field);
    if (!field) continue;
    const other = rule.otherField ? fields.get(rule.otherField) : undefined;

    switch (rule.kind) {
      case 'requires': {
        if (present(field) && (!other || !present(other))) {
          field.state = 'contradictory';
          field.reviewRequired = true;
          field.reviewReason = rule.message;
          field.warnings.push(`dependency_missing:${rule.otherField}`);
        }
        break;
      }
      case 'requires_when': {
        if (other && other.normalizedValue === rule.equals && field.state === 'missing') {
          field.reviewRequired = true;
          field.reviewReason = rule.message;
          field.warnings.push(`conditionally_required:${rule.otherField}`);
        }
        break;
      }
      case 'catalog_membership': {
        if (
          present(field) &&
          other &&
          typeof field.normalizedValue === 'string' &&
          typeof other.normalizedValue === 'string' &&
          rule.catalog &&
          !catalogHas(rule.catalog, field.normalizedValue, other.normalizedValue)
        ) {
          field.state = 'contradictory';
          field.reviewRequired = true;
          field.reviewReason = rule.message;
          field.warnings.push(`catalog_membership_failed:${rule.catalog}`);
        }
        break;
      }
      case 'range_when': {
        if (
          other &&
          other.normalizedValue === rule.equals &&
          typeof field.normalizedValue === 'number' &&
          ((rule.minimum !== undefined && field.normalizedValue < rule.minimum) ||
            (rule.maximum !== undefined && field.normalizedValue > rule.maximum))
        ) {
          field.state = 'rejected';
          field.reviewRequired = true;
          field.reviewReason = rule.message;
          field.warnings.push('conditional_range_failed');
        }
        break;
      }
      case 'mutually_exclusive': {
        if (present(field) && other && present(other)) {
          field.state = 'contradictory';
          other.state = 'contradictory';
          field.reviewRequired = true;
          other.reviewRequired = true;
          field.reviewReason = rule.message;
          other.reviewReason = rule.message;
          field.warnings.push(`mutually_exclusive:${rule.otherField}`);
          other.warnings.push(`mutually_exclusive:${rule.field}`);
        }
        break;
      }
    }
  }
}

export interface FieldValidationInput {
  schema: PinnedExtractionSchema;
  parsed: ParsedProviderOutput;
  pages: readonly PersistedExtractionPage[];
  provenance: FieldProvenance;
}

export interface FieldValidationOutcome {
  fields: ValidatedExtractionField[];
  warnings: string[];
}

/**
 * Deterministic validation. It proves syntax, type, bounds, catalogue
 * membership and declared dependencies. It does NOT prove that the vehicle
 * exists, the invoice is authentic or the customer owns it.
 */
export function validateExtractionFields(input: FieldValidationInput): FieldValidationOutcome {
  const pageMap = new Map(input.pages.map((page) => [page.pageNumber, page]));
  const grouped = new Map<string, ParsedProviderField[]>();
  for (const field of input.parsed.fields) {
    const list = grouped.get(field.field) ?? [];
    list.push(field);
    grouped.set(field.field, list);
  }

  const fields = new Map<string, ValidatedExtractionField>();
  for (const definition of input.schema.fields) {
    const entries = grouped.get(definition.name) ?? [];
    const base: ValidatedExtractionField = {
      field: definition.name,
      type: definition.type,
      state: 'missing',
      value: null,
      normalizedValue: null,
      evidence: [],
      reviewRequired: false,
      reviewReason: null,
      warnings: [],
      provenance: input.provenance,
      sensitive: definition.sensitive === true,
    };

    if (entries.length === 0) {
      base.reviewRequired = definition.required;
      base.reviewReason = definition.required ? 'required_field_absent' : null;
      fields.set(definition.name, base);
      continue;
    }

    const distinct = new Set(entries.map((entry) => canonicalJson(entry.value)));
    if (distinct.size > 1) {
      base.state = 'contradictory';
      base.reviewRequired = true;
      base.reviewReason = 'conflicting_values';
      base.warnings.push(`candidate_values:${distinct.size}`);
      fields.set(definition.name, base);
      continue;
    }

    const entry = entries[0];
    base.value = entry.value;
    try {
      base.evidence = resolveFieldEvidence(entry, pageMap);
    } catch (error) {
      if (!(error instanceof ExtractionOutputRejected)) throw error;
      base.state = 'rejected';
      base.reviewRequired = true;
      base.reviewReason = error.code;
      base.warnings.push(error.code);
      fields.set(definition.name, base);
      continue;
    }

    const typed = normalizeTypedValue(definition, entry.value);
    base.normalizedValue = typed.normalized;
    if (typed.code) {
      base.state = 'rejected';
      base.reviewRequired = true;
      base.reviewReason = typed.code;
      base.warnings.push(typed.code);
      fields.set(definition.name, base);
      continue;
    }
    if (
      definition.minimum !== undefined &&
      typeof typed.normalized === 'number' &&
      typed.normalized < definition.minimum
    ) {
      base.state = 'rejected';
      base.reviewRequired = true;
      base.reviewReason = 'extraction_field_below_minimum';
      fields.set(definition.name, base);
      continue;
    }
    if (
      definition.maximum !== undefined &&
      typeof typed.normalized === 'number' &&
      typed.normalized > definition.maximum
    ) {
      base.state = 'rejected';
      base.reviewRequired = true;
      base.reviewReason = 'extraction_field_above_maximum';
      fields.set(definition.name, base);
      continue;
    }
    if (
      definition.catalog !== undefined &&
      typeof typed.normalized === 'string' &&
      !catalogHas(definition.catalog, typed.normalized)
    ) {
      base.state = 'rejected';
      base.reviewRequired = true;
      base.reviewReason = 'extraction_field_catalog_mismatch';
      fields.set(definition.name, base);
      continue;
    }
    if (entry.ambiguity !== undefined) {
      // The provider declared its own interpretation as unresolved. The marker
      // is preserved as a review state; it never selects a winner and never
      // grants authority.
      base.state = entry.ambiguity === 'ambiguous' ? 'ambiguous' : 'contradictory';
      base.reviewRequired = true;
      base.reviewReason =
        entry.ambiguity === 'ambiguous' ? 'provider_declared_ambiguous' : 'provider_declared_contradictory';
      base.warnings.push(base.reviewReason);
      fields.set(definition.name, base);
      continue;
    }
    if (base.evidence.length === 0) {
      // Provider data is a reading of the document: without a verified quote it
      // is a candidate at best, never validated.
      base.state = 'candidate';
      base.reviewRequired = true;
      base.reviewReason = 'evidence_required';
      fields.set(definition.name, base);
      continue;
    }

    const support = evaluateEvidenceValueSupport(definition, base.normalizedValue, entry.quote!);
    if (support !== 'supported') {
      // Plausible but unproven: the quote is real, yet it does not demonstrably
      // support this value (or support cannot be decided deterministically).
      // The value is preserved for human review, never promoted to validated.
      base.state = 'candidate';
      base.reviewRequired = true;
      base.reviewReason =
        support === 'unsupported' ? 'evidence_value_mismatch' : 'evidence_value_unverified';
      base.warnings.push(base.reviewReason);
      fields.set(definition.name, base);
      continue;
    }

    base.state = 'validated';
    if (definition.sensitive) {
      base.reviewRequired = true;
      base.reviewReason ??= 'sensitive_field_review';
      base.warnings.push('sensitive_field_review');
    }
    if (definition.requiresCustomerConfirmation) {
      base.reviewRequired = true;
      base.reviewReason ??= 'customer_confirmation_required';
      base.warnings.push('customer_confirmation_required');
    }
    fields.set(definition.name, base);
  }

  applyDependencies(fields, input.schema.dependentRules);

  return {
    fields: [...fields.values()],
    warnings: input.parsed.classificationContained
      ? ['classification_contained_as_unknown']
      : [],
  };
}

export interface ResultSummary {
  fieldCount: number;
  candidateCount: number;
  validatedCount: number;
  confirmedCount: number;
  missingCount: number;
  ambiguousCount: number;
  contradictoryCount: number;
  rejectedCount: number;
  reviewRequiredCount: number;
}

export function summarizeFields(fields: readonly ValidatedExtractionField[]): ResultSummary {
  const count = (state: StructuredFieldState): number =>
    fields.filter((field) => field.state === state).length;
  return {
    fieldCount: fields.length,
    candidateCount: count('candidate'),
    validatedCount: count('validated'),
    confirmedCount: count('confirmed'),
    missingCount: count('missing'),
    ambiguousCount: count('ambiguous'),
    contradictoryCount: count('contradictory'),
    rejectedCount: count('rejected'),
    reviewRequiredCount: fields.filter((field) => field.reviewRequired).length,
  };
}

export function computeExtractionResultHash(input: {
  sourceResultId: string;
  sourceContentSha256: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  extractorId: string;
  extractorVersion: string;
  classification: string;
  fields: readonly ValidatedExtractionField[];
}): string {
  return sha256(
    canonicalJson({
      sourceResultId: input.sourceResultId,
      sourceContentSha256: input.sourceContentSha256,
      schemaId: input.schemaId,
      schemaVersion: input.schemaVersion,
      schemaDigest: input.schemaDigest,
      extractorId: input.extractorId,
      extractorVersion: input.extractorVersion,
      classification: input.classification,
      fields: input.fields
        .map((field) => ({
          field: field.field,
          state: field.state,
          value: field.value,
          normalizedValue: field.normalizedValue,
          evidence: field.evidence
            .map((evidence) => [
              evidence.pageNumber,
              evidence.startOffset,
              evidence.endOffset,
              evidence.quoteSha256,
            ])
            .sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right))),
        }))
        .sort((left, right) => left.field.localeCompare(right.field)),
    }),
  );
}
