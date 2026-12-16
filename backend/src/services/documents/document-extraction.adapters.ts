import {
  DOCUMENT_LIMITS,
  documentBlocked,
  type DocumentPageText,
} from './document-processing.contract';

export interface NativePdfExtractionInput {
  bytes: Buffer;
  pageCount: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type NativeExtractionOutcome =
  | { kind: 'extracted'; extractorId: string; extractorVersion: string; pages: DocumentPageText[] }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string; retryable: boolean; started?: boolean };

/**
 * Port for real native PDF text. It is deliberately empty of a production
 * implementation: no PDF parser is authorized in this repository yet.
 */
export interface NativePdfTextExtractor {
  readonly id: string;
  readonly version: string;
  /**
   * A real parser that consumes durable capacity must declare it. The worker
   * refuses to run it without a budget hold, so a wiring mistake fails closed.
   */
  readonly requiresBudget?: boolean;
  extract(input: NativePdfExtractionInput): Promise<NativeExtractionOutcome>;
}

/**
 * Honest production default. It is not a fake extractor that pretends to read
 * a PDF: it reports that the adapter is not authorized.
 */
export class UnavailableNativePdfExtractor implements NativePdfTextExtractor {
  readonly id = 'unavailable';
  readonly version = 'none';

  extract(): Promise<NativeExtractionOutcome> {
    return Promise.resolve({ kind: 'unavailable', reason: 'native_pdf_parser_not_authorized' });
  }
}

export interface OcrExtractionInput {
  bytes: Buffer;
  mimeType: string;
  /** Document page count for PDFs, when the caller knows it. */
  pageCount?: number;
  /** Pages to OCR; omitted means every page of the document. */
  pageNumbers?: number[];
  timeoutMs: number;
  signal?: AbortSignal;
}

export type OcrExtractionOutcome =
  | { kind: 'extracted'; adapterId: string; adapterVersion: string; pages: DocumentPageText[] }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string; retryable: boolean; started?: boolean };

/**
 * Decoupled OCR contract. A future adapter may reuse the existing internal
 * `OcrProvider` port only after its privacy/ownership review; it must never be
 * wired to a remote provider implicitly.
 */
export interface DocumentOcrAdapter {
  readonly id: string;
  readonly version: string;
  /**
   * A real OCR engine that consumes durable capacity must declare it. The
   * pipeline refuses to run it without an OCR budget hold, so the native
   * reservation is never reused as an unlimited OCR authorization.
   */
  readonly requiresBudget?: boolean;
  extract(input: OcrExtractionInput): Promise<OcrExtractionOutcome>;
}

export class UnavailableDocumentOcrAdapter implements DocumentOcrAdapter {
  readonly id = 'unavailable';
  readonly version = 'none';

  extract(): Promise<OcrExtractionOutcome> {
    return Promise.resolve({ kind: 'unavailable', reason: 'ocr_adapter_not_authorized' });
  }
}

/**
 * Deterministic test adapter. It is a fixture: it invents no confidence, makes
 * no network call and is never the evidence that OCR is production-ready.
 */
export class FakeDocumentOcrAdapter implements DocumentOcrAdapter {
  readonly id = 'fake-ocr';
  readonly version = 'fake-1';

  constructor(
    private readonly textForPage: (pageNumber: number, input: OcrExtractionInput) => string = (
      pageNumber,
    ) => `Synthetic OCR page ${pageNumber}`,
  ) {}

  extract(input: OcrExtractionInput): Promise<OcrExtractionOutcome> {
    if (input.signal?.aborted) {
      return Promise.resolve({ kind: 'failed', reason: 'ocr_aborted', retryable: true });
    }
    const pageNumbers = input.pageNumbers ?? [1];
    return Promise.resolve({
      kind: 'extracted',
      adapterId: this.id,
      adapterVersion: this.version,
      pages: pageNumbers.map((pageNumber) => ({
        pageNumber,
        text: this.textForPage(pageNumber, input),
        method: 'ocr',
        warnings: [],
        quality: { provider: 'fake' },
      })),
    });
  }
}

export class TimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`operation_timeout_${timeoutMs}`);
    this.name = 'TimeoutError';
  }
}

/**
 * Bounds how long the pipeline waits for an adapter.
 *
 * It aborts the signal, but an adapter that ignores it may keep running in the
 * background. That is why a real parser also needs process/container
 * isolation; this helper alone is not claimed as a sandbox.
 */
export async function withDocumentTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(timeoutMs));
    }, timeoutMs);
    timer.unref?.();
  });
  const running = operation(controller.signal);
  // A late adapter rejection must never become an unhandled rejection.
  running.catch(() => undefined);
  try {
    return await Promise.race([running, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const DEFAULT_NATIVE_TIMEOUT_MS = DOCUMENT_LIMITS.nativeTimeoutMs;
export const DEFAULT_OCR_TIMEOUT_MS = DOCUMENT_LIMITS.ocrTimeoutMs;

/** Used by the pipeline when an adapter returned nothing usable. */
export function requireExtractor(): never {
  throw documentBlocked('no_document_extractor_available');
}
