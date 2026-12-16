import { describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import {
  ExtractionOutputRejected,
  evaluateEvidenceValueSupport,
  resolveFieldEvidence,
  type ParsedProviderField,
  type PersistedExtractionPage,
} from '../../../services/extraction/extraction-output.validator';
import type { ExtractionFieldDefinition } from '../../../services/extraction/extraction-schema.contract';

/**
 * Phase 2.8F.5.4.2.1 - evidence integrity boundaries.
 *
 * These tests pin what the deterministic layer really proves and what it does
 * not. A verified quote proves the text exists at those UTF-16 offsets; weak
 * value support is not entailment.
 */

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function page(pageNumber: number, text: string): PersistedExtractionPage {
  return { id: `page-${pageNumber}`, pageNumber, text, textSha256: sha256(text) };
}

function field(overrides: Partial<ParsedProviderField> = {}): ParsedProviderField {
  return { field: 'brand', value: 'Honda', quote: 'Marca: Honda', pageNumber: 1, ...overrides };
}

const stringField: ExtractionFieldDefinition = {
  name: 'brand',
  type: 'string',
  required: false,
};

describe('UTF-16 evidence offsets', () => {
  it('uses UTF-16 code units after a supplementary-plane character', () => {
    const text = '🚗 Marca: Honda';
    const quote = 'Marca: Honda';
    const start = text.indexOf(quote);
    // The emoji is one code point but two UTF-16 code units.
    expect(start).toBe(3);
    const [evidence] = resolveFieldEvidence(
      field({ startOffset: start, endOffset: start + quote.length }),
      new Map([[1, page(1, text)]]),
    );
    expect(evidence).toMatchObject({ startOffset: 3, endOffset: 15 });
  });

  it('rejects a UTF-8 byte offset even when the quote exists', () => {
    const text = '🚗 Marca: Honda';
    const quote = 'Marca: Honda';
    const byteOffset = Buffer.byteLength(text.slice(0, text.indexOf(quote)), 'utf8');
    expect(() =>
      resolveFieldEvidence(
        field({ startOffset: byteOffset, endOffset: byteOffset + quote.length }),
        new Map([[1, page(1, text)]]),
      ),
    ).toThrow(ExtractionOutputRejected);
  });

  it('keeps accented characters at their exact code-unit offsets', () => {
    const text = 'Año: 2020\nMarca: Honda';
    const quote = 'Año: 2020';
    const [evidence] = resolveFieldEvidence(
      field({ quote, startOffset: 0, endOffset: quote.length }),
      new Map([[1, page(1, text)]]),
    );
    expect(evidence).toMatchObject({ startOffset: 0, endOffset: 9 });
  });
});

describe('quote resolution', () => {
  it('rejects a fabricated quote', () => {
    expect(() =>
      resolveFieldEvidence(field({ quote: 'Marca: Toyota' }), new Map([[1, page(1, 'Marca: Honda')]])),
    ).toThrow(/extraction_evidence_fabricated/);
  });

  it('refuses to choose between two occurrences without offsets', () => {
    expect(() =>
      resolveFieldEvidence(
        field({ quote: 'Marca: Honda' }),
        new Map([[1, page(1, 'Marca: Honda\nMarca: Honda')]]),
      ),
    ).toThrow(/extraction_evidence_ambiguous/);
  });

  it('rejects an unsupported page extraction method', () => {
    expect(() =>
      resolveFieldEvidence(
        field(),
        new Map([[1, { ...page(1, 'Marca: Honda'), extractionMethod: 'unsupported' }]]),
      ),
    ).toThrow(/extraction_page_method_unsupported/);
  });

  it('rejects a page whose persisted text no longer matches its hash', () => {
    expect(() =>
      resolveFieldEvidence(
        field(),
        new Map([[1, { ...page(1, 'Marca: Honda'), textSha256: 'f'.repeat(64) }]]),
      ),
    ).toThrow(/extraction_page_integrity_failed/);
  });
});

describe('value support is weak support, not entailment', () => {
  it('accepts an exact substring', () => {
    expect(evaluateEvidenceValueSupport(stringField, 'Honda', 'Marca: Honda')).toBe('supported');
  });

  it('rejects a value that the quote does not contain', () => {
    expect(evaluateEvidenceValueSupport(stringField, 'Toyota', 'Marca: Honda')).toBe('unsupported');
  });

  it('is accent-sensitive and reports the unaccented value as unsupported', () => {
    // Documented limitation: NFKC + lowercase, no accent folding.
    expect(evaluateEvidenceValueSupport(stringField, 'fisica', 'Persona física')).toBe('unsupported');
    expect(evaluateEvidenceValueSupport(stringField, 'física', 'Persona física')).toBe('supported');
  });

  it('applies NFKC but still does not prove meaning', () => {
    expect(evaluateEvidenceValueSupport(stringField, 'ABC', 'ＡＢＣ')).toBe('supported');
  });

  it('accepts a misleading lexical match, which is why support is not entailment', () => {
    // "Honda Finance" contains "Honda" but says nothing about a vehicle make.
    expect(evaluateEvidenceValueSupport(stringField, 'Honda', 'Honda Finance')).toBe('supported');
  });

  it('never decides a boolean from prose', () => {
    expect(
      evaluateEvidenceValueSupport(
        { name: 'armored', type: 'boolean', required: false },
        true,
        'Blindaje: sí',
      ),
    ).toBe('indeterminate');
  });

  it('never guesses a locale-ambiguous date', () => {
    expect(
      evaluateEvidenceValueSupport(
        { name: 'dateOfBirth', type: 'date', required: false },
        '2020-02-01',
        'Fecha: 01/02/2020',
      ),
    ).toBe('indeterminate');
  });

  it('supports an explicit year-first date', () => {
    expect(
      evaluateEvidenceValueSupport(
        { name: 'dateOfBirth', type: 'date', required: false },
        '2020-02-01',
        'Fecha: 2020-02-01',
      ),
    ).toBe('supported');
  });
});
