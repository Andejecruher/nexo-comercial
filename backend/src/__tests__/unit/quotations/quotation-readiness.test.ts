import { describe, expect, it } from '@jest/globals';
import {
  QUOTATION_SCHEMA_DIGEST,
  QUOTATION_SCHEMA_ID,
  QUOTATION_SCHEMA_VERSION,
  findQuotationField,
} from '../../../services/quotations/quotation.contract';
import {
  evaluateQuotationReadiness,
  type ReadinessInput,
} from '../../../services/quotations/quotation-readiness';
import type { ConsolidatedField } from '../../../services/quotations/quotation-field.consolidation';

const EVALUATION_DATE = new Date('2026-06-15T00:00:00.000Z');

function field(
  name: string,
  value: unknown,
  overrides: Partial<ConsolidatedField> = {},
): ConsolidatedField {
  return {
    fieldName: name,
    fieldType: findQuotationField(name)?.type ?? 'string',
    state: 'confirmed',
    sourceKind: 'operator',
    value,
    normalizedValue: value,
    provenance: { source: 'test' },
    reviewRequired: false,
    evidenceCount: 1,
    ...overrides,
  };
}

function readyFields(): ConsolidatedField[] {
  return [
    field('make', 'Nexo'),
    field('model', 'Sedan'),
    field('version', 'Plus'),
    field('year', 2018),
    field('invoiceValue', 250_000),
    field('postalCode', '01000'),
    field('state', 'CDMX'),
    field('municipality', 'Benito Juarez'),
    field('personType', 'individual'),
    field('driverName', 'Synthetic Driver'),
    field('driverLicense', 'SYN-123456'),
    field('privateUse', true),
    field('adaptations', false),
    field('specialEquipment', false),
    field('armored', false),
  ];
}

function evaluate(overrides: Partial<ReadinessInput> = {}) {
  return evaluateQuotationReadiness({
    status: 'collecting_information',
    schemaId: QUOTATION_SCHEMA_ID,
    schemaVersion: QUOTATION_SCHEMA_VERSION,
    schemaDigest: QUOTATION_SCHEMA_DIGEST,
    fields: readyFields(),
    evaluationDate: EVALUATION_DATE,
    canQuote: true,
    ...overrides,
  });
}

describe('quotation readiness', () => {
  it('is ready only when every required fact, confirmation and rule is satisfied', () => {
    const decision = evaluate();
    expect(decision.ready).toBe(true);
    expect(decision.reasons).toEqual([]);
    expect(decision.decisionHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not count a textual citation as semantic proof of confirmation', () => {
    const fields = readyFields().map((entry) =>
      entry.fieldName === 'year'
        ? { ...entry, state: 'validated' as const, evidenceCount: 3 }
        : entry,
    );
    const decision = evaluate({ fields });
    expect(decision.ready).toBe(false);
    expect(decision.reasons).toContainEqual({ code: 'FIELD_NOT_CONFIRMED', field: 'year', detail: 'validated' });
  });

  it('treats a missing boolean as missing, never as false', () => {
    const fields = readyFields().filter((entry) => entry.fieldName !== 'privateUse');
    const decision = evaluate({ fields });
    expect(decision.ready).toBe(false);
    expect(decision.reasons.map((reason) => reason.code)).toContain('PRIVATE_USE_NOT_CONFIRMED');
  });

  it('requires an explicit declaration for adaptations, special equipment and armor', () => {
    const fields = readyFields().filter((entry) => entry.fieldName !== 'armored');
    const decision = evaluate({ fields });
    expect(decision.reasons).toContainEqual({ code: 'CONFIGURATION_NOT_DECLARED', field: 'armored' });
  });

  it('requires invoice value for old vehicles using the explicit evaluation date', () => {
    const fields = readyFields()
      .map((entry) => (entry.fieldName === 'year' ? { ...entry, value: 2010 } : entry))
      .filter((entry) => entry.fieldName !== 'invoiceValue');
    const decision = evaluate({ fields });
    expect(decision.reasons).toContainEqual({ code: 'INVOICE_VALUE_REQUIRED', field: 'invoiceValue' });
  });

  it('requires an explicit confirmation for the invoice value', () => {
    const fields = readyFields().map((entry) =>
      entry.fieldName === 'invoiceValue'
        ? { ...entry, state: 'validated' as const, sourceKind: 'extraction' as const }
        : entry,
    );
    const decision = evaluate({ fields });
    expect(decision.ready).toBe(false);
    expect(decision.reasons).toContainEqual({
      code: 'FIELD_NOT_CONFIRMED',
      field: 'invoiceValue',
      detail: 'validated',
    });
  });

  it('does not hardcode 2026/2027: the same case flips with the evaluation date', () => {
    const fields = readyFields()
      .map((entry) => (entry.fieldName === 'year' ? { ...entry, value: 2015 } : entry))
      .filter((entry) => entry.fieldName !== 'invoiceValue');
    expect(evaluate({ fields }).reasons.map((reason) => reason.code)).toContain(
      'INVOICE_VALUE_REQUIRED',
    );
    expect(
      evaluate({ fields, evaluationDate: new Date('2018-01-01T00:00:00.000Z') }).reasons.map(
        (reason) => reason.code,
      ),
    ).not.toContain('INVOICE_VALUE_REQUIRED');
  });

  it('requires invoice value when a special configuration is declared', () => {
    const fields = readyFields()
      .map((entry) => (entry.fieldName === 'armored' ? { ...entry, value: true } : entry))
      .filter((entry) => entry.fieldName !== 'invoiceValue');
    expect(evaluate({ fields }).reasons.map((reason) => reason.code)).toContain(
      'INVOICE_VALUE_REQUIRED',
    );
  });

  it('never chooses one of several catalogue matches', () => {
    const fields = readyFields().map((entry) =>
      entry.fieldName === 'model'
        ? { ...entry, value: 'Compacto' }
        : entry.fieldName === 'version'
          ? { ...entry, value: 'Base' }
          : entry,
    );
    const decision = evaluate({ fields });
    expect(decision.ready).toBe(false);
    expect(decision.reasons).toContainEqual({ code: 'CATALOG_AMBIGUOUS', field: 'version', detail: '2' });
  });

  it('rejects ambiguous and contradictory fields', () => {
    const fields = readyFields().map((entry) =>
      entry.fieldName === 'postalCode'
        ? { ...entry, state: 'ambiguous' as const }
        : entry.fieldName === 'municipality'
          ? { ...entry, state: 'contradictory' as const, value: null }
          : entry,
    );
    const codes = evaluate({ fields }).reasons.map((reason) => reason.code);
    expect(codes).toContain('FIELD_AMBIGUOUS');
    expect(codes).toContain('FIELD_CONTRADICTORY');
  });

  it('rejects an incompatible pinned schema', () => {
    const decision = evaluate({ schemaVersion: 99, schemaDigest: 'a'.repeat(64) });
    expect(decision.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['SCHEMA_VERSION_UNSUPPORTED', 'SCHEMA_DIGEST_MISMATCH']),
    );
  });

  it('requires server-derived commercial authority', () => {
    const decision = evaluate({ canQuote: false });
    expect(decision.reasons).toContainEqual({ code: 'COMMERCIAL_AUTHORITY_REQUIRED' });
  });

  it('does not evaluate a terminal or already-quoting case as ready', () => {
    expect(evaluate({ status: 'cancelled' }).reasons).toContainEqual({ code: 'CASE_TERMINAL' });
    expect(evaluate({ status: 'quoting' }).reasons).toContainEqual({
      code: 'CASE_STATUS_NOT_EVALUABLE',
    });
  });

  it('produces bounded missing-information entries instead of free text', () => {
    const decision = evaluate({ fields: readyFields().filter((entry) => entry.fieldName !== 'make') });
    const missing = decision.missingInformation.find((item) => item.field === 'make');
    expect(missing).toEqual({
      field: 'make',
      reason: 'FIELD_MISSING',
      expectedType: 'string',
      constraints: { required: true },
      requiresConfirmation: false,
      existingEvidence: 0,
    });
  });

  it('does not block on an optional field that was never mentioned', () => {
    const decision = evaluate({ fields: readyFields().filter((entry) => entry.fieldName !== 'version') });
    expect(decision.reasons).not.toContainEqual({ code: 'FIELD_MISSING', field: 'version' });
    expect(decision.missingInformation.find((item) => item.field === 'version')).toBeUndefined();
  });

  it('still blocks when a commercial rule needs an absent optional field', () => {
    const withoutPrivateUse = readyFields().filter((entry) => entry.fieldName !== 'privateUse');
    expect(evaluate({ fields: withoutPrivateUse }).reasons).toContainEqual({
      code: 'PRIVATE_USE_NOT_CONFIRMED',
      field: 'privateUse',
    });
    const withoutConfiguration = readyFields().filter(
      (entry) => entry.fieldName !== 'adaptations',
    );
    expect(evaluate({ fields: withoutConfiguration }).reasons).toContainEqual({
      code: 'CONFIGURATION_NOT_DECLARED',
      field: 'adaptations',
    });
  });
});
