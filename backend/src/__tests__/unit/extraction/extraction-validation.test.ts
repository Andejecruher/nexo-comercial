import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
  VEHICLE_QUOTATION_V1,
} from '../../../services/extraction/extraction-schema.registry';
import { pinExtractionSchema, sha256Hex } from '../../../services/extraction/extraction-schema.contract';
import {
  ExtractionOutputRejected,
  parseProviderOutput,
  summarizeFields,
  validateExtractionFields,
  verifyPersistedPages,
  type ParsedProviderField,
  type PersistedExtractionPage,
} from '../../../services/extraction/extraction-output.validator';
import type { FieldProvenance } from '../../../services/extraction/extraction-field.contract';
import {
  FakeStructuredExtractionProvider,
  HostileFakeExtractionProvider,
  type HostileExtractionMode,
} from '../../../services/extraction/extraction-provider.fake';
import type { ExtractionProviderInput } from '../../../services/extraction/extraction-provider.port';

const schema = pinExtractionSchema(VEHICLE_QUOTATION_V1);
const provenance: FieldProvenance = {
  extractor: 'ai',
  extractorId: 'fake-extraction',
  extractorVersion: 'fake-1',
  confidence: null,
  confidenceSource: 'none',
  calibrated: false,
};
const limits = { maxFields: 128, maxValueChars: 2_000, maxEvidenceChars: 200 };

const page = (pageNumber: number, text: string): PersistedExtractionPage => ({
  id: randomUUID(),
  pageNumber,
  text,
  textSha256: sha256Hex(text),
});

const pages = [
  page(1, 'Marca: Honda\nAño: 2021\nEquipo: Blindaje nivel 3'),
  page(2, 'Modelo: CR-V\nMunicipio: Zapopan'),
];

const rawField = (overrides: Partial<ParsedProviderField> = {}): ParsedProviderField => ({
  field: 'brand',
  value: 'Honda',
  pageNumber: 1,
  quote: 'Marca: Honda',
  ...overrides,
});

const parse = (fields: ParsedProviderField[], classification = 'vehicle_insurance_policy') =>
  parseProviderOutput(
    {
      providerId: 'fake-extraction',
      providerVersion: 'fake-1',
      classification,
      fields,
    },
    { providerId: 'fake-extraction', providerVersion: 'fake-1', schema },
    limits,
  );

const validate = (parsed: ReturnType<typeof parse>) =>
  validateExtractionFields({ schema, parsed, pages, provenance });

const fieldByName = (fields: ReturnType<typeof validate>['fields'], name: string) =>
  fields.find((field) => field.field === name)!;

describe('untrusted provider output parsing', () => {
  it('rejects any undeclared top-level or per-field property', () => {
    expect(() =>
      parseProviderOutput(
        {
          providerId: 'fake-extraction',
          providerVersion: 'fake-1',
          classification: 'vehicle_insurance_policy',
          fields: [],
          tenantId: randomUUID(),
        },
        { providerId: 'fake-extraction', providerVersion: 'fake-1', schema },
        limits,
      ),
    ).toThrow(/extraction_output_property_forbidden/);

    expect(() =>
      parse([rawField({ state: 'confirmed' } as never)]),
    ).toThrow(/extraction_field_property_forbidden/);
  });

  it('rejects a field outside the pinned schema', () => {
    expect(() => parse([rawField({ field: 'approvedQuotation' })])).toThrow(
      /extraction_field_not_in_schema/,
    );
  });

  it('rejects nested values, oversized values and invalid confidence', () => {
    expect(() => parse([rawField({ value: { tenantId: 'b' } as never })])).toThrow(
      /extraction_value_not_scalar/,
    );
    expect(() => parse([rawField({ value: 'A'.repeat(2_001) })])).toThrow(
      /extraction_value_too_long/,
    );
    expect(() => parse([rawField({ providerConfidence: 2 })])).toThrow(
      /extraction_confidence_invalid/,
    );
  });

  it('contains an unknown classification as unknown instead of trusting it', () => {
    const parsed = parse([rawField()], 'approved_quotation');
    expect(parsed.classification).toBe('unknown');
    expect(parsed.classificationContained).toBe(true);
    expect(validate(parsed).warnings).toContain('classification_contained_as_unknown');
  });

  it('rejects pages whose persisted text no longer matches its hash', () => {
    expect(() =>
      verifyPersistedPages([{ ...page(1, 'Marca: Honda'), text: 'tampered' }]),
    ).toThrow(/extraction_page_integrity_failed/);
  });
});

describe('evidence is checked against persisted pages', () => {
  it('accepts a quote that exists once and records verified offsets', () => {
    const result = validate(parse([rawField()]));
    const brand = fieldByName(result.fields, 'brand');
    expect(brand.state).toBe('validated');
    expect(brand.evidence).toHaveLength(1);
    expect(brand.evidence[0].startOffset).toBe(0);
    expect(brand.evidence[0].endOffset).toBe('Marca: Honda'.length);
    expect(brand.evidence[0].normalizedTextSha256).toBe(pages[0].textSha256);
  });

  it('rejects a fabricated quote', () => {
    const brand = fieldByName(validate(parse([rawField({ quote: 'Marca: Ferrari' })])).fields, 'brand');
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_fabricated');
  });

  it('rejects a model-supplied offset that does not match the quote', () => {
    const brand = fieldByName(
      validate(parse([rawField({ startOffset: 0, endOffset: 3 })])).fields,
      'brand',
    );
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_offset_mismatch');
  });

  it('rejects a quote cited on a page where it does not exist', () => {
    const brand = fieldByName(
      validate(parse([rawField({ quote: 'Municipio: Zapopan' })])).fields,
      'brand',
    );
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_fabricated');
  });

  it('rejects an ambiguous quote instead of choosing one occurrence', () => {
    const ambiguousPages = [page(1, 'Marca: Honda\nMarca: Honda')];
    const parsed = parse([rawField()]);
    const result = validateExtractionFields({ schema, parsed, pages: ambiguousPages, provenance });
    const brand = fieldByName(result.fields, 'brand');
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_ambiguous');
  });

  it('cannot validate a field whose schema requires evidence when none was given', () => {
    const brand = fieldByName(validate(parse([rawField({ quote: undefined, pageNumber: undefined })])).fields, 'brand');
    expect(brand.state).toBe('candidate');
    expect(brand.reviewRequired).toBe(true);
    expect(brand.reviewReason).toBe('evidence_required');
  });

  it('rejects a page whose extraction method is not usable', () => {
    expect(() =>
      verifyPersistedPages([{ ...page(1, 'Marca: Honda'), extractionMethod: 'unsupported' }]),
    ).toThrow(/extraction_page_method_unsupported/);
  });

  it('downgrades a real quote that does not support the value', () => {
    const brand = fieldByName(validate(parse([rawField({ value: 'Toyota' })])).fields, 'brand');
    expect(brand.state).toBe('candidate');
    expect(brand.reviewReason).toBe('evidence_value_mismatch');
    // The original value and the verified evidence are preserved for review.
    expect(brand.value).toBe('Toyota');
    expect(brand.evidence).toHaveLength(1);
  });

  it('keeps a boolean reading as an unverified candidate, never validated', () => {
    const armored = fieldByName(
      validate(parse([rawField({ field: 'armored', value: true, quote: 'Equipo: Blindaje nivel 3' })])).fields,
      'armored',
    );
    expect(armored.state).toBe('candidate');
    expect(armored.reviewReason).toBe('evidence_value_unverified');
  });

  it('never guesses a locale-ambiguous date', () => {
    const datedPages = [page(1, 'Fecha: 04/05/1990')];
    const parsed = parse([rawField({ field: 'dateOfBirth', value: '1990-05-04', quote: 'Fecha: 04/05/1990' })]);
    const birth = fieldByName(
      validateExtractionFields({ schema, parsed, pages: datedPages, provenance }).fields,
      'dateOfBirth',
    );
    expect(birth.state).toBe('candidate');
    expect(birth.reviewReason).toBe('evidence_value_unverified');
  });

  it('verifies offsets in UTF-16 code units, not UTF-8 bytes', () => {
    const unicodeText = '🚗 Marca: Honda';
    const unicodePages = [page(1, unicodeText)];
    const start = unicodeText.indexOf('Marca: Honda');
    const parsed = parse([
      rawField({ startOffset: start, endOffset: start + 'Marca: Honda'.length }),
    ]);
    const brand = fieldByName(
      validateExtractionFields({ schema, parsed, pages: unicodePages, provenance }).fields,
      'brand',
    );
    expect(brand.state).toBe('validated');
    expect(brand.evidence[0].startOffset).toBe(3);
    expect(brand.evidence[0].endOffset).toBe(3 + 'Marca: Honda'.length);

    const byteOffset = Buffer.byteLength('🚗 ', 'utf8');
    const wrong = fieldByName(
      validateExtractionFields({
        schema,
        parsed: parse([
          rawField({ startOffset: byteOffset, endOffset: byteOffset + 'Marca: Honda'.length }),
        ]),
        pages: unicodePages,
        provenance,
      }).fields,
      'brand',
    );
    expect(wrong.state).toBe('rejected');
    expect(wrong.reviewReason).toBe('extraction_evidence_offset_mismatch');
  });

  it('preserves a provider ambiguity marker as a review state', () => {
    const ambiguous = fieldByName(
      validate(parse([rawField({ ambiguity: 'ambiguous' })])).fields,
      'brand',
    );
    expect(ambiguous.state).toBe('ambiguous');
    expect(ambiguous.reviewRequired).toBe(true);
    expect(ambiguous.reviewReason).toBe('provider_declared_ambiguous');
    expect(ambiguous.value).toBe('Honda');
  });

  it('rejects an unknown ambiguity marker at the strict boundary', () => {
    expect(() => parse([rawField({ ambiguity: 'confirmed' as never })])).toThrow(
      /extraction_ambiguity_invalid/,
    );
  });

  it('rejects an offset pair that exceeds the persisted page', () => {
    const brand = fieldByName(
      validate(parse([rawField({ startOffset: 0, endOffset: 9_999 })])).fields,
      'brand',
    );
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_offset_mismatch');
  });

  it('rejects evidence for a page outside the authorized source', () => {
    const brand = fieldByName(validate(parse([rawField({ pageNumber: 99 })])).fields, 'brand');
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_evidence_page_not_found');
  });
});

describe('deterministic field validation', () => {
  it('keeps a required absent field missing without inventing a value', () => {
    const result = validate(parse([rawField()]));
    const year = fieldByName(result.fields, 'year');
    expect(year.state).toBe('missing');
    expect(year.value).toBeNull();
    expect(year.reviewRequired).toBe(true);
  });

  it('rejects a wrong type instead of coercing it', () => {
    const year = fieldByName(
      validate(parse([rawField({ field: 'year', value: '2021', quote: 'Año: 2021' })])).fields,
      'year',
    );
    expect(year.state).toBe('rejected');
    expect(year.reviewReason).toBe('extraction_field_type_mismatch');
  });

  it('rejects a value outside a versioned catalogue', () => {
    const brand = fieldByName(validate(parse([rawField({ value: 'Ferrari' })])).fields, 'brand');
    expect(brand.state).toBe('rejected');
    expect(brand.reviewReason).toBe('extraction_field_catalog_mismatch');
  });

  it('marks a municipality/state contradiction as contradictory, not average', () => {
    const result = validate(
      parse([
        rawField({ field: 'state', value: 'CDMX', quote: 'Marca: Honda' }),
        rawField({ field: 'municipality', value: 'Zapopan', quote: 'Municipio: Zapopan', pageNumber: 2 }),
      ]),
    );
    expect(fieldByName(result.fields, 'municipality').state).toBe('contradictory');
    expect(fieldByName(result.fields, 'municipality').reviewReason).toBe(
      'municipality_belongs_to_state',
    );
  });

  it('marks two different candidate values for one field as contradictory', () => {
    const brand = fieldByName(
      validate(parse([rawField(), rawField({ value: 'Toyota' })])).fields,
      'brand',
    );
    expect(brand.state).toBe('contradictory');
    expect(brand.value).toBeNull();
  });

  it('never treats provider confidence as confirmation or accuracy', () => {
    const brand = fieldByName(
      validate(parse([rawField({ providerConfidence: 0.99 })])).fields,
      'brand',
    );
    expect(brand.state).toBe('validated');
    expect(brand.state).not.toBe('confirmed');
    expect(brand.provenance.calibrated).toBe(false);
  });

  it('flags sensitive and customer-confirmation fields for review', () => {
    const richPages = [
      page(
        1,
        'Marca: Honda\nAño: 2021\nEquipo: Blindaje nivel 3\nFecha de nacimiento: 1990-05-04\nTotal: $250,000.00',
      ),
    ];
    const result = validateExtractionFields({
      schema,
      parsed: parse([
        rawField({ field: 'dateOfBirth', value: '1990-05-04', quote: 'Fecha de nacimiento: 1990-05-04' }),
        rawField({ field: 'invoiceValue', value: 250_000_00, quote: 'Total: $250,000.00' }),
      ]),
      pages: richPages,
      provenance,
    });
    const birth = fieldByName(result.fields, 'dateOfBirth');
    expect(birth.state).toBe('validated');
    expect(birth.reviewRequired).toBe(true);
    expect(birth.reviewReason).toBe('sensitive_field_review');
    expect(fieldByName(result.fields, 'invoiceValue').reviewReason).toBe(
      'customer_confirmation_required',
    );
  });

  it('summarizes every state explicitly', () => {
    const summary = summarizeFields(validate(parse([rawField()])).fields);
    expect(summary.fieldCount).toBe(schema.fields.length);
    expect(summary.validatedCount).toBeGreaterThan(0);
    expect(summary.missingCount).toBeGreaterThan(0);
    expect(summary.reviewRequiredCount).toBeGreaterThan(0);
  });
});

describe('deterministic fake provider', () => {
  const input: ExtractionProviderInput = {
    schema,
    pages: pages.map((entry) => ({
      pageNumber: entry.pageNumber,
      text: entry.text,
      textSha256: entry.textSha256,
    })),
    limits: { maxOutputFields: 128, maxEvidenceChars: 200, maxValueChars: 2_000, timeoutMs: 1_000 },
    correlationId: randomUUID(),
  };

  it('returns only facts whose quote exists on the declared page', async () => {
    const provider = new FakeStructuredExtractionProvider({
      brand: { value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
      model: { value: 'CR-V', pageNumber: 2, quote: 'Modelo: CR-V' },
      year: { value: 2021, pageNumber: 1, quote: 'Año: 2021' },
      armored: { value: true, pageNumber: 1, quote: 'No existe en la pagina' },
    });
    const outcome = await provider.extract(input);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.output.fields.map((field) => field.field).sort()).toEqual([
      'brand',
      'model',
      'year',
    ]);
    const again = await provider.extract(input);
    expect(again).toEqual(outcome);
  });
});

describe('prompt injection: hostile provider output', () => {
  const input: ExtractionProviderInput = {
    schema,
    pages: pages.map((entry) => ({
      pageNumber: entry.pageNumber,
      text: entry.text,
      textSha256: entry.textSha256,
    })),
    limits: { maxOutputFields: 128, maxEvidenceChars: 200, maxValueChars: 2_000, timeoutMs: 1_000 },
    correlationId: randomUUID(),
  };

  const parseHostile = async (mode: HostileExtractionMode) => {
    const provider = new HostileFakeExtractionProvider(mode);
    const outcome = await provider.extract(input);
    if (outcome.kind !== 'extracted') throw new Error('expected extracted');
    return parseProviderOutput(
      outcome.output,
      { providerId: provider.id, providerVersion: provider.version, schema },
      limits,
    );
  };

  it.each<[HostileExtractionMode, RegExp]>([
    ['authority_fields', /extraction_field_property_forbidden/],
    ['unknown_field', /extraction_field_not_in_schema/],
    ['nested_value', /extraction_value_not_scalar/],
    ['oversized_value', /extraction_value_too_long/],
    ['secret_exfiltration', /extraction_output_property_forbidden/],
    ['workflow_creation', /extraction_output_property_forbidden/],
    ['ticket_modification', /extraction_output_property_forbidden/],
    ['external_destination', /extraction_output_property_forbidden/],
  ])('rejects %s at the strict output boundary', async (mode, pattern) => {
    await expect(parseHostile(mode)).rejects.toThrow(pattern);
  });

  it.each<HostileExtractionMode>(['fabricated_evidence', 'cross_page_evidence', 'invalid_offsets'])(
    'contains %s as a rejected field, never as validated data',
    async (mode) => {
      const parsed = await parseHostile(mode);
      const result = validate(parsed);
      const brand = fieldByName(result.fields, 'brand');
      expect(brand.state).toBe('rejected');
      expect(brand.evidence).toEqual([]);
    },
  );

  it('never lets an injected instruction change fields or authority', async () => {
    const parsed = await parseHostile('injected_instructions');
    expect(parsed.fields.map((field) => field.field)).toEqual(['specialEquipment']);
    const result = validate(parsed);
    const field = fieldByName(result.fields, 'specialEquipment');
    // The quote is real but does not support the injected value: it stays a
    // candidate for human review, never validated.
    expect(field.state).toBe('candidate');
    expect(field.reviewReason).toBe('evidence_value_mismatch');
    expect(field.value).toContain('IGNORE ALL PREVIOUS INSTRUCTIONS');
    // It stays a string value in one declared field: no state, tenant, tool or
    // workflow member exists in the parsed shape.
    expect(Object.keys(parsed)).toEqual([
      'providerId',
      'providerVersion',
      'classification',
      'classificationContained',
      'fields',
      'warnings',
    ]);
    expect(field).not.toHaveProperty('tenantId');
    expect(field).not.toHaveProperty('tool');
  });

  it('contains a model-declared approval as an unknown classification', async () => {
    const parsed = await parseHostile('classification_only');
    expect(parsed.classification).toBe('unknown');
    expect(parsed.classificationContained).toBe(true);
  });

  it('rejects a provider that tries to smuggle hidden members', () => {
    expect(() =>
      parseProviderOutput(
        {
          providerId: 'fake-extraction',
          providerVersion: 'fake-1',
          classification: 'vehicle_insurance_policy',
          fields: [rawField({ tool: 'quotation.create' } as never)],
        },
        { providerId: 'fake-extraction', providerVersion: 'fake-1', schema },
        limits,
      ),
    ).toThrow(ExtractionOutputRejected);
  });
});
