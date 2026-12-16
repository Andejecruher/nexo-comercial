import type {
  StructuredJobView,
  StructuredResultDetailView,
} from './structured-extraction.repository';

/**
 * Allowlist projection. Never contains storage keys, attempt tokens, leases,
 * worker ids, prompts, page text, provider headers or internal errors.
 */
export interface StructuredExtractionResultMetadataDto {
  id: string;
  classification: string;
  status: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  fieldCount: number;
  reviewRequiredCount: number;
  warnings: unknown;
  resultHash: string;
  createdAt: string;
}

export interface StructuredExtractionJobDto {
  id: string;
  sourceResultId: string;
  attachmentId: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  extractorId: string;
  extractorVersion: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  deadlineAt: string;
  stopReason: string | null;
  lastErrorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  result: StructuredExtractionResultMetadataDto | null;
}

export interface StructuredExtractionFieldDto {
  field: string;
  type: string;
  state: string;
  /** Extracted value; null when the field is missing or unresolved. */
  value: unknown;
  normalizedValue: unknown;
  /** Human decision, separate from the extracted value. */
  decisionValue: unknown;
  sensitive: boolean;
  reviewRequired: boolean;
  reviewReason: string | null;
  warnings: unknown;
  decidedAt: string | null;
  decisionReason: string | null;
  provenance: {
    extractor: string;
    extractorId: string;
    extractorVersion: string;
    confidence: number | null;
    confidenceSource: string;
    calibrated: boolean;
  };
  evidence: Array<{
    pageNumber: number;
    startOffset: number;
    endOffset: number;
    quoteSha256: string;
    normalizationVersion: string;
  }>;
}

export interface StructuredExtractionResultDto {
  id: string;
  sourceResultId: string;
  sourceContentSha256: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  extractorId: string;
  extractorVersion: string;
  classification: string;
  status: string;
  fieldCount: number;
  reviewRequiredCount: number;
  counts: Record<string, number>;
  warnings: unknown;
  resultHash: string;
  createdAt: string;
  fields: StructuredExtractionFieldDto[];
}

function toMetadata(result: NonNullable<StructuredJobView['result']>): StructuredExtractionResultMetadataDto {
  return {
    id: result.id,
    classification: result.classification,
    status: result.status,
    schemaId: result.schemaId,
    schemaVersion: result.schemaVersion,
    schemaDigest: result.schemaDigest,
    fieldCount: result.fieldCount,
    reviewRequiredCount: result.reviewRequiredCount,
    warnings: result.warnings,
    resultHash: result.resultHash,
    createdAt: result.createdAt.toISOString(),
  };
}

export function toStructuredJobDto(job: StructuredJobView): StructuredExtractionJobDto {
  return {
    id: job.id,
    sourceResultId: job.sourceResultId,
    attachmentId: job.attachmentId,
    schemaId: job.schemaId,
    schemaVersion: job.schemaVersion,
    schemaDigest: job.schemaDigest,
    extractorId: job.extractorId,
    extractorVersion: job.extractorVersion,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    deadlineAt: job.deadlineAt.toISOString(),
    stopReason: job.stopReason,
    lastErrorCode: job.lastErrorCode,
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    result: job.result ? toMetadata(job.result) : null,
  };
}

function narrowProvenance(value: unknown): StructuredExtractionFieldDto['provenance'] {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    extractor: typeof record.extractor === 'string' ? record.extractor : 'unknown',
    extractorId: typeof record.extractorId === 'string' ? record.extractorId : 'unknown',
    extractorVersion:
      typeof record.extractorVersion === 'string' ? record.extractorVersion : 'unknown',
    confidence: typeof record.confidence === 'number' ? record.confidence : null,
    confidenceSource:
      typeof record.confidenceSource === 'string' ? record.confidenceSource : 'none',
    calibrated: record.calibrated === true,
  };
}

export function toStructuredResultDto(
  result: StructuredResultDetailView,
): StructuredExtractionResultDto {
  const counts: Record<string, number> = {};
  for (const field of result.fields) {
    counts[field.state] = (counts[field.state] ?? 0) + 1;
  }
  return {
    id: result.id,
    sourceResultId: result.sourceResultId,
    sourceContentSha256: result.sourceContentSha256,
    schemaId: result.schemaId,
    schemaVersion: result.schemaVersion,
    schemaDigest: result.schemaDigest,
    extractorId: result.extractorId,
    extractorVersion: result.extractorVersion,
    classification: result.classification,
    status: result.status,
    fieldCount: result.fieldCount,
    reviewRequiredCount: result.reviewRequiredCount,
    counts,
    warnings: result.warnings,
    resultHash: result.resultHash,
    createdAt: result.createdAt.toISOString(),
    fields: result.fields.map((field) => ({
      field: field.fieldName,
      type: field.fieldType,
      state: field.state,
      value: field.value,
      normalizedValue: field.normalizedValue,
      decisionValue: field.decisionValue,
      sensitive: field.sensitive,
      reviewRequired: field.reviewRequired,
      reviewReason: field.reviewReason,
      warnings: field.warnings,
      decidedAt: field.decidedAt?.toISOString() ?? null,
      decisionReason: field.decisionReason,
      provenance: narrowProvenance(field.provenance),
      evidence: field.evidence.map((evidence) => ({
        pageNumber: evidence.pageNumber,
        startOffset: evidence.startOffset,
        endOffset: evidence.endOffset,
        quoteSha256: evidence.quoteSha256,
        normalizationVersion: evidence.normalizationVersion,
      })),
    })),
  };
}
