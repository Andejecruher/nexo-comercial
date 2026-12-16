/**
 * Phase 2.8E.4 - per-field contract.
 *
 * A field state is owned by the server. A provider returns candidate data
 * only; it can never declare `validated`, `confirmed` or any authority-bearing
 * state. Confidence is provenance, never accuracy.
 */

export type StructuredFieldState =
  | 'missing'
  | 'candidate'
  | 'validated'
  | 'confirmed'
  | 'ambiguous'
  | 'contradictory'
  | 'rejected';

export const STRUCTURED_FIELD_STATES: readonly StructuredFieldState[] = [
  'missing',
  'candidate',
  'validated',
  'confirmed',
  'ambiguous',
  'contradictory',
  'rejected',
];

export type JsonScalar = string | number | boolean | null;

export function isJsonScalar(value: unknown): value is JsonScalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/** Evidence resolved against a persisted page; never invented by a provider. */
export interface VerifiedFieldEvidence {
  pageId: string;
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  quoteSha256: string;
  /** Hash of the exact persisted page text that contained the quote. */
  normalizedTextSha256: string;
  normalizationVersion: string;
}

export interface FieldProvenance {
  extractor: 'ai' | 'deterministic' | 'human';
  extractorId: string;
  extractorVersion: string;
  confidence: number | null;
  confidenceSource: 'provider' | 'heuristic' | 'none';
  /** No calibration evidence exists in this phase. */
  calibrated: false;
}

/** Fully server-owned field outcome, ready for persistence. */
export interface ValidatedExtractionField {
  field: string;
  type: string;
  state: StructuredFieldState;
  value: JsonScalar;
  normalizedValue: JsonScalar;
  evidence: VerifiedFieldEvidence[];
  reviewRequired: boolean;
  reviewReason: string | null;
  warnings: string[];
  provenance: FieldProvenance;
  sensitive: boolean;
}
