import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  canonicalJson,
  pinExtractionSchema,
  sha256Hex,
  validateExtractionSchema,
  type ExtractionSchemaDefinition,
} from '../../../services/extraction/extraction-schema.contract';
import {
  DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
  EXTRACTION_CATALOGS,
  VEHICLE_QUOTATION_V1,
  VEHICLE_QUOTATION_V2,
} from '../../../services/extraction/extraction-schema.registry';

const baseDefinition = (overrides: Partial<Omit<ExtractionSchemaDefinition, 'digest'>> = {}) => ({
  schemaId: 'synthetic-schema',
  version: 1,
  documentType: 'synthetic',
  status: 'published' as const,
  fields: [{ name: 'brand', type: 'string' as const, required: true, maxLength: 64 }],
  required: ['brand'],
  dependentRules: [],
  catalogs: [],
  ...overrides,
});

describe('versioned extraction schemas', () => {
  it('registers immutable published versions and pins one version per job', () => {
    expect(VEHICLE_QUOTATION_V1.version).toBe(1);
    expect(VEHICLE_QUOTATION_V2.version).toBe(2);
    expect(VEHICLE_QUOTATION_V1.digest).not.toBe(VEHICLE_QUOTATION_V2.digest);
    const pinned = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.pin('vehicle-quotation', 1);
    expect(pinned?.version).toBe(1);
    expect(pinned?.digest).toBe(VEHICLE_QUOTATION_V1.digest);
    expect(pinned?.fields.map((field) => field.name)).not.toContain('vin');
    expect(DEFAULT_EXTRACTION_SCHEMA_REGISTRY.pin('vehicle-quotation', 2)?.fields.map((field) => field.name)).toContain('vin');
  });

  it('never resolves a schema version that was not published', () => {
    expect(DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('vehicle-quotation', 999)).toBeNull();
    expect(DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('unknown-schema', 1)).toBeNull();
  });

  it('is deterministic: key order does not change the digest', () => {
    const left = canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] });
    const right = canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 });
    expect(left).toBe(right);
    expect(sha256Hex(left)).toBe(sha256Hex(right));
  });

  it('rejects a catalog reference that does not exist', () => {
    expect(() =>
      validateExtractionSchema(
        baseDefinition({
          fields: [
            { name: 'brand', type: 'string', required: true, catalog: 'not-a-catalog' },
          ],
        }),
        EXTRACTION_CATALOGS,
      ),
    ).toThrow(/extraction_catalog_unknown/);
  });

  it('rejects duplicated fields, unknown required names and rules on unknown fields', () => {
    expect(() =>
      validateExtractionSchema(
        baseDefinition({
          fields: [
            { name: 'brand', type: 'string', required: true },
            { name: 'brand', type: 'string', required: false },
          ],
        }),
        EXTRACTION_CATALOGS,
      ),
    ).toThrow(/extraction_field_duplicated/);
    expect(() =>
      validateExtractionSchema(baseDefinition({ required: ['other'] }), EXTRACTION_CATALOGS),
    ).toThrow(/extraction_schema_required_unknown/);
    expect(() =>
      validateExtractionSchema(
        baseDefinition({
          dependentRules: [
            { id: 'r1', kind: 'requires', field: 'brand', otherField: 'other', message: 'x' },
          ],
        }),
        EXTRACTION_CATALOGS,
      ),
    ).toThrow(/extraction_rule_other_field_unknown/);
  });

  it('rejects reserved or unsafe field names', () => {
    expect(() =>
      validateExtractionSchema(
        baseDefinition({ fields: [{ name: '__proto__', type: 'string', required: true }] }),
        EXTRACTION_CATALOGS,
      ),
    ).toThrow(/extraction_field_name_invalid/);
  });

  it('changes the digest when a definition changes', () => {
    const one = validateExtractionSchema(baseDefinition(), EXTRACTION_CATALOGS);
    const two = validateExtractionSchema(
      baseDefinition({ fields: [{ name: 'brand', type: 'string', required: true, maxLength: 32 }] }),
      EXTRACTION_CATALOGS,
    );
    expect(one.digest).not.toBe(two.digest);
  });

  it('exposes a pinned schema with no registry or authority members', () => {
    const pinned = pinExtractionSchema(VEHICLE_QUOTATION_V1);
    expect(Object.keys(pinned).sort()).toEqual([
      'catalogs',
      'dependentRules',
      'digest',
      'documentType',
      'fields',
      'required',
      'schemaId',
      'version',
    ]);
    expect(pinned).not.toHaveProperty('tenantId');
    expect(pinned).not.toHaveProperty('permissions');
  });
});

describe('synthetic reference catalogue', () => {
  it('is versioned and hierarchical for municipality membership', () => {
    const municipalities = EXTRACTION_CATALOGS.get('vehicle_municipalities')!;
    expect(municipalities.version).toBe(1);
    expect(municipalities.entries.find((entry) => entry.value === 'Zapopan')?.parent).toBe('Jalisco');
    expect(EXTRACTION_CATALOGS.get('document_classifications')?.entries.map((entry) => entry.value)).toContain('unknown');
  });

  it('does not treat a document class as authorization', () => {
    const classifications = EXTRACTION_CATALOGS.get('document_classifications')!;
    expect(classifications.entries.map((entry) => entry.value)).not.toContain('quotation_authorized');
  });
});

describe('page identity used by evidence', () => {
  it('produces a stable hash per exact page text', () => {
    const a = sha256Hex('Marca: Honda');
    const b = sha256Hex('Marca: Honda');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(randomUUID()).not.toBe(randomUUID());
  });
});
