import type { DocumentJobView } from './document-processing.repository';

/**
 * Safe HTTP projection. It never contains storage keys, signed URLs, attempt
 * tokens, leases, the full text or page text.
 */
export interface DocumentProcessingResultMetadataDto {
  id: string;
  extractionMethod: string;
  documentClass: string;
  pageCount: number;
  normalizedTextSha256: string;
  normalizedTextBytes: number;
  warnings: unknown;
  quality: unknown;
  resultHash: string;
  createdAt: string;
}

export interface DocumentProcessingJobDto {
  id: string;
  attachmentId: string;
  status: string;
  processingProfile: string;
  extractorVersion: string;
  attempts: number;
  maxAttempts: number;
  deadlineAt: string;
  stopReason: string | null;
  lastErrorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  result: DocumentProcessingResultMetadataDto | null;
}

export function toDocumentProcessingJobDto(job: DocumentJobView): DocumentProcessingJobDto {
  return {
    id: job.id,
    attachmentId: job.attachmentId,
    status: job.status,
    processingProfile: job.processingProfile,
    extractorVersion: job.extractorVersion,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    deadlineAt: job.deadlineAt.toISOString(),
    stopReason: job.stopReason,
    lastErrorCode: job.lastErrorCode,
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    result: job.result
      ? {
          id: job.result.id,
          extractionMethod: job.result.extractionMethod,
          documentClass: job.result.documentClass,
          pageCount: job.result.pageCount,
          normalizedTextSha256: job.result.normalizedTextSha256,
          normalizedTextBytes: job.result.normalizedTextBytes,
          warnings: job.result.warnings,
          quality: job.result.quality,
          resultHash: job.result.resultHash,
          createdAt: job.result.createdAt.toISOString(),
        }
      : null,
  };
}
