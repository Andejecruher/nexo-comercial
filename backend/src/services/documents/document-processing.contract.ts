/**
 * Phase 2.8E.3 - private document processing contract.
 *
 * Everything here is server-owned. No limit, profile or extractor version is
 * read from a request body, a document or a model output.
 */

/** Stable logical profile: native PDF text first, OCR only for pages without it. */
export const DOCUMENT_PROCESSING_PROFILE = 'native_then_ocr_v1';

/**
 * Version of the pipeline *contract* (normalization, page evidence shape).
 * An adapter also reports its own id/version; a result is never reused across
 * incompatible versions.
 */
export const DOCUMENT_PIPELINE_VERSION = 'document-pipeline-1';

export const DOCUMENT_LIMITS = {
  /** Effective PDF cap; stricter than the 25 MiB message-media policy. */
  maxPdfBytes: 10 * 1024 * 1024,
  /** Effective image cap; stricter than the 25 MiB message-media policy. */
  maxImageBytes: 20 * 1024 * 1024,
  maxPages: 30,
  maxImagePixels: 20_000_000,
  /** UTF-8 bytes of normalized text across all pages. */
  maxNormalizedTextBytes: 256 * 1024,
  nativeTimeoutMs: 30_000,
  ocrTimeoutMs: 120_000,
  /** Concurrent running jobs per tenant. */
  tenantConcurrency: 2,
  /** Admitted pending+running jobs per tenant (backpressure). */
  maxActivePerTenant: 25,
  maxAttempts: 3,
  leaseSeconds: 60,
  /** Absolute lifetime of one admitted processing. */
  deadlineSeconds: 15 * 60,
} as const;

/** A page with less text than this is a candidate for OCR, never a success. */
export const MIN_NATIVE_TEXT_CHARS_PER_PAGE = 16;

export const DOCUMENT_SUPPORTED_MIME = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

export type DocumentClass =
  | 'pdf_text'
  | 'pdf_scanned'
  | 'pdf_mixed'
  | 'image'
  | 'unsupported';

/** Why a job stopped. Technical errors and security containment stay distinct. */
export type DocumentStopReason =
  | 'completed'
  | 'deadline_exceeded'
  | 'cancelled_by_actor'
  | 'authority_revoked'
  | 'attempts_exhausted'
  | 'lease_expired';

/**
 * A classified processing error.
 *
 * - `blocked`: the document or its security properties cannot be processed;
 *   terminal, never retried.
 * - `retryable`: a technical failure that may succeed on another bounded
 *   attempt.
 * - `revoked`: the authority that admitted the work no longer holds.
 */
export interface DocumentProcessingErrorDetails {
  /** Whether the native parser process was actually started. */
  parserStarted?: boolean;
  /** Pages with validated evidence, when the adapter could determine it. */
  pagesProcessed?: number;
}

export class DocumentProcessingError extends Error {
  constructor(
    public readonly code: string,
    public readonly kind: 'blocked' | 'retryable' | 'revoked',
    message = code,
    public readonly details: DocumentProcessingErrorDetails = {},
  ) {
    super(message);
    this.name = 'DocumentProcessingError';
  }
}

export const documentBlocked = (
  code: string,
  details: DocumentProcessingErrorDetails = {},
): DocumentProcessingError => new DocumentProcessingError(code, 'blocked', code, details);
export const documentRetryable = (
  code: string,
  details: DocumentProcessingErrorDetails = {},
): DocumentProcessingError => new DocumentProcessingError(code, 'retryable', code, details);
export const documentRevoked = (code: string): DocumentProcessingError =>
  new DocumentProcessingError(code, 'revoked');

export interface DocumentPageText {
  pageNumber: number;
  text: string;
  method: 'native_pdf' | 'ocr';
  warnings: string[];
  quality: Record<string, unknown>;
}

export interface DocumentExtraction {
  pages: DocumentPageText[];
  method: 'native_pdf' | 'ocr' | 'hybrid';
  documentClass: DocumentClass;
  warnings: string[];
  quality: Record<string, unknown>;
}

export interface NormalizedDocument {
  pages: Array<DocumentPageText & { textSha256: string; charCount: number }>;
  textSha256: string;
  textBytes: number;
  warnings: string[];
  quality: Record<string, unknown>;
}
