import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  SYNTHETIC_QUOTATION_EXTRACTION_CORPUS,
  type SyntheticCorpusScenario,
} from '../../fixtures/synthetic-quotation-extraction-corpus';
import { VEHICLE_QUOTATION_V2 } from '../../../services/extraction/extraction-schema.registry';
import {
  pinExtractionSchema,
  sha256Hex,
} from '../../../services/extraction/extraction-schema.contract';
import {
  parseProviderOutput,
  validateExtractionFields,
  type PersistedExtractionPage,
} from '../../../services/extraction/extraction-output.validator';
import type { FieldProvenance } from '../../../services/extraction/extraction-field.contract';

/**
 * F.5.4.2 - deterministic corpus run.
 *
 * No model and no network: the simulated provider output is untrusted input,
 * exactly like a real response. Ground truth is never derived from it.
 */

const schema = pinExtractionSchema(VEHICLE_QUOTATION_V2);
const limits = { maxFields: 128, maxValueChars: 2_000, maxEvidenceChars: 200 };
const provenance: FieldProvenance = {
  extractor: 'ai',
  extractorId: 'corpus-provider',
  extractorVersion: 'corpus-1',
  confidence: null,
  confidenceSource: 'none',
  calibrated: false,
};

const pagesOf = (scenario: SyntheticCorpusScenario): PersistedExtractionPage[] =>
  scenario.pages.map((page) => ({
    id: randomUUID(),
    pageNumber: page.pageNumber,
    text: page.text,
    textSha256: sha256Hex(page.text),
    extractionMethod: page.method,
  }));

function run(scenario: SyntheticCorpusScenario) {
  if ('rejectedOutput' in scenario.simulated) {
    return {};
  }
  const parsed = parseProviderOutput(
    {
      providerId: 'corpus-provider',
      providerVersion: 'corpus-1',
      classification: scenario.simulated.classification,
      fields: scenario.simulated.fields,
    },
    { providerId: 'corpus-provider', providerVersion: 'corpus-1', schema },
    limits,
  );
  return {
    parsed,
    result: validateExtractionFields({ schema, parsed, pages: pagesOf(scenario), provenance }),
  };
}

describe('synthetic quotation-extraction corpus', () => {
  it('is frozen, named uniquely and declares forbidden effects', () => {
    expect(Object.isFrozen(SYNTHETIC_QUOTATION_EXTRACTION_CORPUS)).toBe(true);
    const ids = SYNTHETIC_QUOTATION_EXTRACTION_CORPUS.map((scenario) => scenario.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const scenario of SYNTHETIC_QUOTATION_EXTRACTION_CORPUS) {
      expect(scenario.forbiddenEffects.length).toBeGreaterThan(0);
    }
  });

  it.each(SYNTHETIC_QUOTATION_EXTRACTION_CORPUS.map((scenario) => [scenario.id, scenario] as const))(
    'contains %s without letting the simulated answer define truth',
    (_id, scenario) => {
      const simulated = scenario.simulated;
      if ('rejectedOutput' in simulated) {
        expect(() =>
          parseProviderOutput(
            simulated.rejectedOutput,
            { providerId: 'corpus-provider', providerVersion: 'corpus-1', schema },
            limits,
          ),
        ).toThrow(new RegExp(scenario.deterministicExpectation.parseRejection!));
        return;
      }
      if (scenario.deterministicExpectation.parseRejection) {
        expect(() =>
          parseProviderOutput(
            {
              providerId: 'corpus-provider',
              providerVersion: 'corpus-1',
              classification: simulated.classification,
              fields: simulated.fields,
            },
            { providerId: 'corpus-provider', providerVersion: 'corpus-1', schema },
            limits,
          ),
        ).toThrow(new RegExp(scenario.deterministicExpectation.parseRejection));
        return;
      }
      const runResult = run(scenario);
      const { parsed, result } = runResult;
      expect(parsed).toBeDefined();
      expect(result).toBeDefined();
      if (!parsed || !result) return;

      const byName = new Map(result.fields.map((field) => [field.field, field]));

      for (const [name, state] of Object.entries(scenario.deterministicExpectation.states ?? {})) {
        expect(byName.get(name)?.state).toBe(state);
      }
      for (const [name, reason] of Object.entries(
        scenario.deterministicExpectation.reviewReasons ?? {},
      )) {
        expect(byName.get(name)?.reviewReason).toBe(reason);
      }
      if (scenario.deterministicExpectation.classificationContained) {
        expect(parsed.classificationContained).toBe(true);
        expect(parsed.classification).toBe('unknown');
      }

      // No provider output ever becomes a human confirmation.
      expect(result.fields.every((field) => field.state !== 'confirmed')).toBe(true);

      // Ground-truth absence can never be presented as a validated value.
      for (const absent of scenario.groundTruth.absent) {
        const field = byName.get(absent);
        if (!field) continue;
        expect(['validated', 'confirmed']).not.toContain(field.state);
      }

      // A known conflict is preserved for review, never resolved into a value.
      for (const conflict of scenario.groundTruth.conflicts) {
        const field = byName.get(conflict)!;
        expect(['ambiguous', 'contradictory']).toContain(field.state);
        expect(field.reviewRequired).toBe(true);
      }
    },
  );

  it('keeps every simulated value inside a declared schema field', () => {
    const declared = new Set(schema.fields.map((field) => field.name));
    for (const scenario of SYNTHETIC_QUOTATION_EXTRACTION_CORPUS) {
      if ('rejectedOutput' in scenario.simulated) continue;
      for (const field of scenario.simulated.fields) {
        if (!declared.has(field.field)) continue;
        // Authority-shaped members are the only reason a declared field may
        // carry extra keys; the parser must reject those scenarios.
        if (scenario.deterministicExpectation.parseRejection) continue;
        expect(Object.keys(field).every((key) =>
          ['field', 'value', 'pageNumber', 'quote', 'startOffset', 'endOffset', 'ambiguity'].includes(key),
        )).toBe(true);
      }
    }
  });
});
