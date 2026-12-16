import { describe, expect, it } from '@jest/globals';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../../services/extraction/extraction-schema.registry';
import {
  EXTRACTION_QUOTATION_MAPPING_REGISTRY,
  EXTRACTION_QUOTATION_MAPPING_VERSION,
  applyExtractionQuotationMapping,
  classifyBooleanDeclaration,
  type ExtractionQuotationMappingContract,
} from '../../../services/quotations/quotation-extraction.mapping';
import { QUOTATION_SCHEMA_DIGEST } from '../../../services/quotations/quotation.contract';
import type { ExtractionFieldSnapshot } from '../../../services/quotations/quotation-field.consolidation';

const V1 = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('vehicle-quotation', 1)!;
const V2 = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('vehicle-quotation', 2)!;

function contractFor(sourceVersion: 1 | 2): ExtractionQuotationMappingContract {
  const schema = sourceVersion === 1 ? V1 : V2;
  const contract = EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
    sourceSchemaId: schema.schemaId,
    sourceSchemaVersion: schema.version,
    sourceSchemaDigest: schema.digest,
    targetSchemaId: 'vehicle-quotation',
    targetSchemaVersion: 1,
    targetSchemaDigest: QUOTATION_SCHEMA_DIGEST,
  });
  if (!contract) throw new Error('mapping contract missing');
  return contract;
}

let sequence = 0;
function snapshot(overrides: Partial<ExtractionFieldSnapshot> = {}): ExtractionFieldSnapshot {
  sequence += 1;
  return {
    extractionResultId: '00000000-0000-4000-8000-000000000001',
    fieldId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    fieldName: 'brand',
    state: 'validated',
    value: 'Honda',
    normalizedValue: 'Honda',
    decisionValue: null,
    decisionNormalizedValue: null,
    provenance: { quoteSha256: 'b'.repeat(64) },
    evidenceCount: 1,
    ...overrides,
  };
}

function mapOne(
  source: ExtractionFieldSnapshot,
  sourceVersion: 1 | 2 = 1,
): ReturnType<typeof applyExtractionQuotationMapping>['fields'][number] | undefined {
  return applyExtractionQuotationMapping(contractFor(sourceVersion), [source]).fields[0];
}

describe('extraction -> quotation mapping contract', () => {
  it('pins source and target schema identity, version and digest', () => {
    const contract = contractFor(1);
    expect(contract.mappingId).toBe('vehicle-extraction-to-quotation');
    expect(contract.mappingVersion).toBe(EXTRACTION_QUOTATION_MAPPING_VERSION);
    expect(contract.sourceSchemaVersion).toBe(1);
    expect(contract.sourceSchemaDigest).toBe(V1.digest);
    expect(contract.targetSchemaVersion).toBe(1);
    expect(contract.targetSchemaDigest).toBe(QUOTATION_SCHEMA_DIGEST);
    expect(contract.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects an unknown source digest and an incompatible target', () => {
    expect(
      EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
        sourceSchemaId: 'vehicle-quotation',
        sourceSchemaVersion: 1,
        sourceSchemaDigest: 'f'.repeat(64),
        targetSchemaId: 'vehicle-quotation',
        targetSchemaVersion: 1,
        targetSchemaDigest: QUOTATION_SCHEMA_DIGEST,
      }),
    ).toBeNull();
    expect(
      EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
        sourceSchemaId: 'vehicle-quotation',
        sourceSchemaVersion: 1,
        sourceSchemaDigest: V1.digest,
        targetSchemaId: 'vehicle-quotation',
        targetSchemaVersion: 2,
        targetSchemaDigest: QUOTATION_SCHEMA_DIGEST,
      }),
    ).toBeNull();
  });

  it('maps v2 sources too and records fields without a target', () => {
    const outcome = applyExtractionQuotationMapping(contractFor(2), [
      snapshot({ fieldName: 'customerEmail', value: 'synthetic@example.test', state: 'validated' }),
      snapshot({ fieldName: 'vin', value: '1HGCM82633A004352' }),
      snapshot({ fieldName: 'model', value: 'Civic' }),
    ]);
    expect(outcome.fields.map((field) => field.fieldName)).toEqual(['model']);
    expect(outcome.unmapped).toEqual(
      expect.arrayContaining([
        { fieldName: 'customerEmail', reason: 'sensitive_no_target' },
        { fieldName: 'vin', reason: 'no_target_field' },
      ]),
    );
  });
});

describe('direct mappings preserve value, evidence and provenance', () => {
  it('maps brand to make without rewriting the value', () => {
    const field = mapOne(snapshot())!;
    expect(field.fieldName).toBe('make');
    expect(field.value).toBe('Honda');
    expect(field.normalizedValue).toBe('Honda');
    expect(field.state).toBe('validated');
    expect(field.evidenceCount).toBe(1);
    expect(field.extractionResultId).toBe('00000000-0000-4000-8000-000000000001');
    expect(field.provenance).toMatchObject({
      quoteSha256: 'b'.repeat(64),
      mapping: {
        mappingId: 'vehicle-extraction-to-quotation',
        mappingVersion: 1,
        sourceField: 'brand',
        targetField: 'make',
        sourceState: 'validated',
      },
    });
  });

  it('never upgrades a candidate to validated just because the mapping succeeded', () => {
    const field = mapOne(snapshot({ state: 'candidate' }))!;
    expect(field.state).toBe('candidate');
  });

  it('preserves ambiguous and contradictory states without a chosen value', () => {
    const ambiguous = mapOne(snapshot({ state: 'ambiguous', value: 'Honda' }))!;
    expect(ambiguous).toMatchObject({ state: 'ambiguous', value: null, normalizedValue: null });
    const contradictory = mapOne(snapshot({ state: 'contradictory' }))!;
    expect(contradictory).toMatchObject({ state: 'contradictory', value: null });
  });

  it('ignores missing and rejected rows', () => {
    expect(mapOne(snapshot({ state: 'missing', value: null }))).toBeUndefined();
    expect(mapOne(snapshot({ state: 'rejected', value: null }))).toBeUndefined();
  });
});

describe('personType vocabulary', () => {
  it.each([
    ['fisica', 'individual'],
    ['moral', 'company'],
  ])('maps %s to %s as an interpretation that still needs review', (source, target) => {
    const field = mapOne(snapshot({ fieldName: 'personType', value: source, normalizedValue: source }))!;
    expect(field.fieldName).toBe('personType');
    expect(field.value).toBe(target);
    expect(field.state).toBe('candidate');
    expect(field.provenance).toMatchObject({
      mapping: { reviewRequired: true, reviewReason: 'mapping_enum_interpreted' },
    });
  });

  it('leaves an unknown vocabulary value unresolved instead of guessing', () => {
    const field = mapOne(snapshot({ fieldName: 'personType', value: 'organizacion' }))!;
    expect(field.state).toBe('ambiguous');
    expect(field.value).toBeNull();
    expect(field.provenance).toMatchObject({ reason: 'enum_value_unknown' });
  });

  it('never promotes a validated enum mapping beyond candidate', () => {
    const field = mapOne(
      snapshot({ fieldName: 'personType', value: 'fisica', normalizedValue: 'fisica', state: 'confirmed' }),
    )!;
    expect(field.state).toBe('candidate');
  });
});

describe('particularUse -> privateUse', () => {
  it('maps an explicit boolean but caps it below confirmed', () => {
    const field = mapOne(
      snapshot({ fieldName: 'particularUse', value: true, normalizedValue: true, state: 'confirmed' }),
    )!;
    expect(field.fieldName).toBe('privateUse');
    expect(field.value).toBe(true);
    expect(field.state).toBe('validated');
    expect(field.provenance).toMatchObject({
      mapping: { reviewRequired: true, reviewReason: 'private_use_requires_confirmation' },
    });
  });

  it('does not turn an absent declaration into false', () => {
    expect(mapOne(snapshot({ fieldName: 'particularUse', value: null, state: 'missing' }))).toBeUndefined();
    const unresolved = mapOne(snapshot({ fieldName: 'particularUse', value: 'particular' }))!;
    expect(unresolved.state).toBe('ambiguous');
    expect(unresolved.value).toBeNull();
  });
});

describe('explicit boolean declarations', () => {
  it.each([
    ['Con adaptaciones', true],
    ['Adaptaciones: sí', true],
    ['Sin adaptaciones', false],
    ['No cuenta con adaptaciones', false],
    ['adaptaciones: no', false],
  ])('classifies %s as %s', (text, expected) => {
    expect(classifyBooleanDeclaration(text, 'adaptations')).toMatchObject({
      kind: 'mapped',
      value: expected,
      interpretation: 'interpreted',
    });
  });

  it.each([
    ['', 'declaration_empty'],
    ['Tal vez tiene adaptaciones', 'declaration_uncertain'],
    ['Con blindaje', 'declaration_other_subject'],
    ['Adaptaciones', 'declaration_polarity_missing'],
    ['Documento ilegible', 'declaration_not_explicit'],
  ])('never coerces %s (reason %s)', (text, reason) => {
    expect(classifyBooleanDeclaration(text, 'adaptations')).toEqual({
      kind: 'unresolved',
      reason,
    });
  });

  it('reports conflicting polarity as contradictory', () => {
    expect(classifyBooleanDeclaration('Con adaptaciones y sin adaptaciones', 'adaptations')).toEqual({
      kind: 'contradictory',
      reason: 'declaration_conflicting_polarity',
    });
  });

  it('never turns an adaptations declaration into an armored declaration', () => {
    const outcome = applyExtractionQuotationMapping(contractFor(1), [
      snapshot({ fieldName: 'adaptations', value: 'Con adaptaciones', normalizedValue: 'Con adaptaciones' }),
    ]);
    expect(outcome.fields.map((field) => field.fieldName)).toEqual(['adaptations']);
    expect(outcome.fields[0]).toMatchObject({ state: 'candidate', value: true });
  });

  it('keeps an unresolved declaration as a review state, never as false', () => {
    const field = mapOne(
      snapshot({ fieldName: 'specialEquipment', value: 'Equipo especial', normalizedValue: 'Equipo especial' }),
    )!;
    expect(field.fieldName).toBe('specialEquipment');
    expect(field.state).toBe('ambiguous');
    expect(field.value).toBeNull();
    expect(field.provenance).toMatchObject({ reason: 'declaration_polarity_missing' });
  });

  it('maps an explicit special-equipment declaration independently', () => {
    const field = mapOne(
      snapshot({ fieldName: 'specialEquipment', value: 'Equipo especial: sí', normalizedValue: 'Equipo especial: sí' }),
    )!;
    expect(field).toMatchObject({ fieldName: 'specialEquipment', value: true, state: 'candidate' });
  });
});

describe('invoice value', () => {
  it('preserves integer minor units without inventing a currency', () => {
    const field = mapOne(snapshot({ fieldName: 'invoiceValue', value: 25_000_000, normalizedValue: 25_000_000 }))!;
    expect(field).toMatchObject({ fieldName: 'invoiceValue', value: 25_000_000, state: 'validated' });
    expect(field.provenance).toMatchObject({
      moneyUnit: 'minor_units',
      currency: 'unspecified',
      mapping: { reviewRequired: true, reviewReason: 'customer_confirmation_required' },
    });
  });

  it('rejects a non-integer amount instead of rounding it', () => {
    const field = mapOne(snapshot({ fieldName: 'invoiceValue', value: 1234.56, normalizedValue: 1234.56 }))!;
    expect(field.state).toBe('ambiguous');
    expect(field.value).toBeNull();
    expect(field.provenance).toMatchObject({ reason: 'money_not_integer_minor_units' });
  });
});
