/**
 * Phase 2.8E.4 - semantic extraction provider port.
 *
 * The port is intentionally narrow: authorized page text and a pinned schema
 * go in, candidate data comes out. A provider receives no tenant selection,
 * no principal, no permission, no tool registry, no database handle and no
 * network capability. It cannot read another document because it is never
 * given one.
 */

import type { PinnedExtractionSchema } from './extraction-schema.contract';

export interface ExtractionProviderPage {
  pageNumber: number;
  /** Normalized text that was already persisted for this tenant result. */
  text: string;
  textSha256: string;
}

/** Minimal context: an opaque correlation id, never a principal or tenant. */
export interface ExtractionProviderInput {
  schema: PinnedExtractionSchema;
  pages: readonly ExtractionProviderPage[];
  limits: {
    maxOutputFields: number;
    maxEvidenceChars: number;
    maxValueChars: number;
    timeoutMs: number;
  };
  correlationId: string;
}

/** Candidate data only. No state, tenant, principal, tool or workflow member. */
export interface RawProviderField {
  field: string;
  value: unknown;
  pageNumber?: number;
  quote?: string;
  startOffset?: number;
  endOffset?: number;
  providerConfidence?: number;
  /**
   * The provider's own unresolved-interpretation marker. It is candidate data:
   * the server maps it to a review state and never to a confirmation.
   */
  ambiguity?: 'ambiguous' | 'contradictory';
}

export interface RawProviderOutput {
  providerId: string;
  providerVersion: string;
  classification: string;
  fields: RawProviderField[];
  warnings?: string[];
}

export type ExtractionProviderOutcome =
  | { kind: 'extracted'; output: RawProviderOutput }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string; retryable: boolean };

export interface StructuredExtractionProvider {
  readonly id: string;
  readonly version: string;
  extract(input: ExtractionProviderInput): Promise<ExtractionProviderOutcome>;
}
