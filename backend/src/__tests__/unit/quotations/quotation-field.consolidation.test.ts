import { describe, expect, it } from '@jest/globals';
import {
  consolidateQuotationFields,
  type ExtractionFieldSnapshot,
} from '../../../services/quotations/quotation-field.consolidation';

function snapshot(
  overrides: Partial<ExtractionFieldSnapshot> = {},
): ExtractionFieldSnapshot {
  return {
    extractionResultId: '00000000-0000-4000-8000-000000000001',
    fieldId: '00000000-0000-4000-8000-000000000002',
    fieldName: 'year',
    state: 'validated',
    value: 2018,
    normalizedValue: 2018,
    decisionValue: null,
    decisionNormalizedValue: null,
    provenance: { quoteSha256: 'b'.repeat(64) },
    evidenceCount: 1,
    ...overrides,
  };
}

describe('quotation field consolidation', () => {
  it('never picks the first of two different extraction values', () => {
    const fields = consolidateQuotationFields({
      extractionFields: [
        snapshot({ value: 2018 }),
        snapshot({
          extractionResultId: '00000000-0000-4000-8000-000000000003',
          fieldId: '00000000-0000-4000-8000-000000000004',
          value: 2019,
          normalizedValue: 2019,
        }),
      ],
      overrides: [],
    });
    const year = fields.find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('contradictory');
    expect(year.value).toBeNull();
    expect(year.reviewRequired).toBe(true);
  });

  it('deduplicates equal values from independent results', () => {
    const year = consolidateQuotationFields({
      extractionFields: [
        snapshot(),
        snapshot({
          extractionResultId: '00000000-0000-4000-8000-000000000003',
          fieldId: '00000000-0000-4000-8000-000000000004',
        }),
      ],
      overrides: [],
    }).find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('validated');
    expect(year.value).toBe(2018);
    expect(year.evidenceCount).toBe(2);
  });

  it('preserves an ambiguous extraction as ambiguous even with one value', () => {
    const year = consolidateQuotationFields({
      extractionFields: [snapshot({ state: 'ambiguous' })],
      overrides: [],
    }).find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('ambiguous');
    expect(year.value).toBeNull();
  });

  it('preserves a contradictory extraction state even with one value', () => {
    const year = consolidateQuotationFields({
      extractionFields: [snapshot({ state: 'contradictory' })],
      overrides: [],
    }).find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('contradictory');
    expect(year.value).toBeNull();
    expect(year.reviewRequired).toBe(true);
    expect(year.provenance).toMatchObject({ reason: 'extraction_contradictory' });
  });

  it('ignores rejected extraction rows', () => {
    const year = consolidateQuotationFields({
      extractionFields: [snapshot({ state: 'rejected' })],
      overrides: [],
    }).find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('missing');
  });

  it('lets an explicit human decision win while preserving extraction provenance', () => {
    const year = consolidateQuotationFields({
      extractionFields: [snapshot()],
      overrides: [
        {
          fieldName: 'year',
          state: 'confirmed',
          sourceKind: 'operator',
          value: 2020,
          normalizedValue: 2020,
          provenance: { source: 'operator', reason: 'checked against ID' },
          version: 2,
        },
      ],
    }).find((field) => field.fieldName === 'year')!;
    expect(year.state).toBe('confirmed');
    expect(year.value).toBe(2020);
    expect(year.provenance).toMatchObject({
      source: 'operator',
      version: 2,
      extraction: [expect.objectContaining({ state: 'validated' })],
    });
  });

  it('does not turn a document confirmation into commercial authority', () => {
    const year = consolidateQuotationFields({
      extractionFields: [snapshot({ state: 'confirmed', decisionValue: 2018 })],
      overrides: [],
    }).find((field) => field.fieldName === 'year')!;
    // The projection can mark it confirmed, but readiness still applies its own rules.
    expect(year.state).toBe('confirmed');
    expect(year.sourceKind).toBe('extraction');
  });
});
