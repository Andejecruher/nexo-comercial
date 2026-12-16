/**
 * Phase 2.8E.4 - closed, versioned extraction schemas.
 *
 * A schema is declarative data. It is never code: no expression is evaluated,
 * no filesystem/network/environment access exists, and every rule kind is a
 * closed union interpreted by an explicit switch in the validator. Field
 * names, types, bounds, catalog references and dependencies are validated
 * before a schema can be used.
 */

import { createHash } from 'node:crypto';

export const EXTRACTION_SCHEMA_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;
export const EXTRACTION_FIELD_NAME_PATTERN = /^[a-z][a-zA-Z0-9]{0,63}$/;
export const EXTRACTION_MAX_FIELDS = 64;
export const EXTRACTION_MAX_RULES = 32;

/** Field kinds are closed. A new kind is a code change, never document data. */
export type ExtractionFieldType =
  | 'string'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'date'
  | 'money'
  | 'enum';

export const EXTRACTION_FIELD_TYPES: readonly ExtractionFieldType[] = [
  'string',
  'integer',
  'number',
  'boolean',
  'date',
  'money',
  'enum',
];

/** Dependent rules are data, interpreted by a closed switch. */
export type ExtractionRuleKind =
  | 'requires'
  | 'requires_when'
  | 'catalog_membership'
  | 'range_when'
  | 'mutually_exclusive';

export interface ExtractionDependentRule {
  id: string;
  kind: ExtractionRuleKind;
  field: string;
  otherField?: string;
  /** Compared value for `requires_when` / `range_when`. */
  equals?: string | number | boolean;
  /** Catalog id for `catalog_membership`. */
  catalog?: string;
  minimum?: number;
  maximum?: number;
  message: string;
}

/** Closed value formats. Each is a deterministic predicate, never a regexp from data. */
export type ExtractionValueFormat = 'postal_code_mx' | 'vin' | 'email' | 'currency_code';

export const EXTRACTION_VALUE_FORMATS: readonly ExtractionValueFormat[] = [
  'postal_code_mx',
  'vin',
  'email',
  'currency_code',
];

export interface ExtractionFieldDefinition {
  name: string;
  type: ExtractionFieldType;
  required: boolean;
  /** Max code points for string-ish values. */
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  /** Closed allowed values for `enum`. */
  enumValues?: readonly string[];
  /** Versioned catalog id; membership is checked against it. */
  catalog?: string;
  /** Deterministic syntactic format for string values. */
  format?: ExtractionValueFormat;
  /** Personal data: never logged, always review-flagged. */
  sensitive?: boolean;
  /** A validated state requires verified document evidence. */
  evidenceRequired?: boolean;
  /**
   * Even a validated value is not usable commercially until the customer
   * confirms it. This flag never grants authority; it only forces review.
   */
  requiresCustomerConfirmation?: boolean;
}

export interface ExtractionCatalogReference {
  id: string;
  version: number;
  digest: string;
}

export interface ExtractionSchemaDefinition {
  schemaId: string;
  version: number;
  documentType: string;
  status: 'draft' | 'published' | 'retired';
  fields: readonly ExtractionFieldDefinition[];
  required: readonly string[];
  dependentRules: readonly ExtractionDependentRule[];
  catalogs: readonly ExtractionCatalogReference[];
  digest: string;
}

/** The schema as pinned by one job: immutable and self-describing. */
export interface PinnedExtractionSchema {
  schemaId: string;
  version: number;
  documentType: string;
  digest: string;
  fields: readonly ExtractionFieldDefinition[];
  required: readonly string[];
  dependentRules: readonly ExtractionDependentRule[];
  catalogs: readonly ExtractionCatalogReference[];
}

export interface ExtractionCatalogEntry {
  value: string;
  /** Parent value for hierarchical catalogues (municipality -> state). */
  parent?: string;
}

export interface ExtractionCatalog {
  id: string;
  version: number;
  entries: readonly ExtractionCatalogEntry[];
  digest: string;
}

export class ExtractionSchemaError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message === code ? code : `${code}: ${message}`);
    this.name = 'ExtractionSchemaError';
  }
}

/**
 * Deterministic JSON: object keys sorted by code unit, no undefined members.
 * The same definition always produces the same digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertSafeFieldName(name: string): void {
  if (!EXTRACTION_FIELD_NAME_PATTERN.test(name)) {
    throw new ExtractionSchemaError('extraction_field_name_invalid', name);
  }
  if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
    throw new ExtractionSchemaError('extraction_field_name_reserved', name);
  }
}

function assertCatalogReference(
  catalog: string | undefined,
  catalogs: ReadonlyMap<string, ExtractionCatalog>,
): void {
  if (catalog === undefined) return;
  if (!catalogs.has(catalog)) {
    throw new ExtractionSchemaError('extraction_catalog_unknown', catalog);
  }
}

function assertFieldBounds(field: ExtractionFieldDefinition): void {
  if (field.maxLength !== undefined && (!Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 10_000)) {
    throw new ExtractionSchemaError('extraction_field_max_length_invalid', field.name);
  }
  for (const bound of [field.minimum, field.maximum]) {
    if (bound !== undefined && !Number.isFinite(bound)) {
      throw new ExtractionSchemaError('extraction_field_bound_invalid', field.name);
    }
  }
  if (field.minimum !== undefined && field.maximum !== undefined && field.minimum > field.maximum) {
    throw new ExtractionSchemaError('extraction_field_bounds_inverted', field.name);
  }
  if (field.format !== undefined) {
    if (field.type !== 'string' || !EXTRACTION_VALUE_FORMATS.includes(field.format)) {
      throw new ExtractionSchemaError('extraction_field_format_invalid', field.name);
    }
  }
  if (field.type === 'enum') {
    if (!field.enumValues || field.enumValues.length === 0) {
      throw new ExtractionSchemaError('extraction_field_enum_empty', field.name);
    }
    if (new Set(field.enumValues).size !== field.enumValues.length) {
      throw new ExtractionSchemaError('extraction_field_enum_duplicated', field.name);
    }
    if (field.enumValues.some((value) => typeof value !== 'string' || value.length === 0)) {
      throw new ExtractionSchemaError('extraction_field_enum_value_invalid', field.name);
    }
  } else if (field.enumValues !== undefined) {
    throw new ExtractionSchemaError('extraction_field_enum_on_non_enum', field.name);
  }
}

/**
 * Validates a declarative schema. It never evaluates a value: rule fields are
 * only checked for referential integrity and closed kinds.
 */
export function validateExtractionSchema(
  definition: Omit<ExtractionSchemaDefinition, 'digest'>,
  catalogs: ReadonlyMap<string, ExtractionCatalog>,
): ExtractionSchemaDefinition {
  if (!EXTRACTION_SCHEMA_ID_PATTERN.test(definition.schemaId)) {
    throw new ExtractionSchemaError('extraction_schema_id_invalid', definition.schemaId);
  }
  if (!Number.isInteger(definition.version) || definition.version < 1) {
    throw new ExtractionSchemaError('extraction_schema_version_invalid', definition.schemaId);
  }
  if (definition.fields.length === 0 || definition.fields.length > EXTRACTION_MAX_FIELDS) {
    throw new ExtractionSchemaError('extraction_schema_field_count_invalid', definition.schemaId);
  }
  if (definition.dependentRules.length > EXTRACTION_MAX_RULES) {
    throw new ExtractionSchemaError('extraction_schema_rule_count_invalid', definition.schemaId);
  }

  const names = new Set<string>();
  for (const field of definition.fields) {
    assertSafeFieldName(field.name);
    if (names.has(field.name)) {
      throw new ExtractionSchemaError('extraction_field_duplicated', field.name);
    }
    names.add(field.name);
    assertFieldBounds(field);
    assertCatalogReference(field.catalog, catalogs);
  }

  const required = new Set(definition.required);
  if (required.size !== definition.required.length) {
    throw new ExtractionSchemaError('extraction_schema_required_duplicated', definition.schemaId);
  }
  for (const name of required) {
    if (!names.has(name)) {
      throw new ExtractionSchemaError('extraction_schema_required_unknown', name);
    }
  }

  const ruleIds = new Set<string>();
  for (const rule of definition.dependentRules) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(rule.id) || ruleIds.has(rule.id)) {
      throw new ExtractionSchemaError('extraction_rule_id_invalid', rule.id);
    }
    ruleIds.add(rule.id);
    if (!names.has(rule.field)) {
      throw new ExtractionSchemaError('extraction_rule_field_unknown', rule.field);
    }
    if (rule.otherField !== undefined && !names.has(rule.otherField)) {
      throw new ExtractionSchemaError('extraction_rule_other_field_unknown', rule.otherField);
    }
    if (
      rule.kind !== 'requires' &&
      rule.kind !== 'requires_when' &&
      rule.kind !== 'catalog_membership' &&
      rule.kind !== 'range_when' &&
      rule.kind !== 'mutually_exclusive'
    ) {
      throw new ExtractionSchemaError('extraction_rule_kind_unknown', String(rule.kind));
    }
    if ((rule.kind === 'requires' || rule.kind === 'requires_when' || rule.kind === 'mutually_exclusive') && !rule.otherField) {
      throw new ExtractionSchemaError('extraction_rule_other_field_missing', rule.id);
    }
    if (rule.kind === 'catalog_membership') assertCatalogReference(rule.catalog, catalogs);
    if (rule.kind === 'range_when' && (rule.minimum === undefined || rule.maximum === undefined)) {
      throw new ExtractionSchemaError('extraction_rule_range_missing', rule.id);
    }
  }

  const catalogRefs = [...definition.catalogs];
  const catalogIds = new Set<string>();
  for (const catalog of catalogRefs) {
    if (catalogIds.has(catalog.id)) {
      throw new ExtractionSchemaError('extraction_schema_catalog_duplicated', catalog.id);
    }
    catalogIds.add(catalog.id);
    const known = catalogs.get(catalog.id);
    if (!known || known.version !== catalog.version || known.digest !== catalog.digest) {
      throw new ExtractionSchemaError('extraction_schema_catalog_mismatch', catalog.id);
    }
  }

  const digest = sha256Hex(canonicalJson({ ...definition, digest: undefined }));
  return Object.freeze({ ...definition, digest });
}

export function pinExtractionSchema(schema: ExtractionSchemaDefinition): PinnedExtractionSchema {
  return Object.freeze({
    schemaId: schema.schemaId,
    version: schema.version,
    documentType: schema.documentType,
    digest: schema.digest,
    fields: schema.fields,
    required: schema.required,
    dependentRules: schema.dependentRules,
    catalogs: schema.catalogs,
  });
}

export function fieldDefinition(
  schema: PinnedExtractionSchema,
  name: string,
): ExtractionFieldDefinition | undefined {
  return schema.fields.find((field) => field.name === name);
}
