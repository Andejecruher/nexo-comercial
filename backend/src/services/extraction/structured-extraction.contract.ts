/**
 * Phase 2.8E.4 - structured extraction runtime contract.
 *
 * Server-owned limits and versions. Nothing here is read from a request body,
 * a document or a provider output.
 */

/** Logical profile of the semantic extraction boundary. */
export const STRUCTURED_EXTRACTION_PROFILE = 'structured_schema_v1';

/** Version of the extraction runtime contract (parsing, evidence, validation). */
export const STRUCTURED_EXTRACTION_PIPELINE_VERSION = 'structured-extraction-1';

export const STRUCTURED_EXTRACTION_LIMITS = {
  maxSourcePages: 30,
  maxSourceTextBytes: 256 * 1024,
  /** Hard cap for raw provider fields (declared fields can repeat to conflict). */
  maxOutputFields: 128,
  maxEvidenceChars: 200,
  maxValueChars: 2_000,
  providerTimeoutMs: 30_000,
  /** Concurrent running extraction jobs per tenant. */
  tenantConcurrency: 1,
  /** Admitted pending+running extraction jobs per tenant (backpressure). */
  maxActivePerTenant: 10,
  maxAttempts: 3,
  leaseSeconds: 60,
  /** Absolute lifetime of one admitted extraction. */
  deadlineSeconds: 10 * 60,
} as const;

export class StructuredExtractionError extends Error {
  constructor(
    readonly code: string,
    readonly kind: 'blocked' | 'retryable' | 'revoked',
    message = code,
  ) {
    super(message);
    this.name = 'StructuredExtractionError';
  }
}

export const extractionBlocked = (code: string): StructuredExtractionError =>
  new StructuredExtractionError(code, 'blocked');
export const extractionRetryable = (code: string): StructuredExtractionError =>
  new StructuredExtractionError(code, 'retryable');
export const extractionRevoked = (code: string): StructuredExtractionError =>
  new StructuredExtractionError(code, 'revoked');
