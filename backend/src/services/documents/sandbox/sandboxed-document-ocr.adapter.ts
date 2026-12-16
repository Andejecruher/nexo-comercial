/**
 * Phase 2.8F.5.2 · local OCR adapter backed by the isolated sandbox.
 *
 * It implements the pre-existing `DocumentOcrAdapter` port. The pipeline keeps
 * DocumentProcessingJob, page evidence, normalization, result immutability and
 * the deadline/attempt fencing it already owns; this adapter only turns bytes
 * into per-page OCR text through the supervisor. Rasterized images never leave
 * the sandbox: the supervisor returns bounded text and provenance only.
 */
import type {
  DocumentOcrAdapter,
  OcrExtractionInput,
  OcrExtractionOutcome,
} from '../document-extraction.adapters';
import type { DocumentPageText } from '../document-processing.contract';
import { OCR_ENGINE_VERSION, DEFAULT_OCR_LANGUAGE_PROFILE } from './document-ocr.catalog';
import type { DocumentSandboxSupervisor } from './document-sandbox.supervisor';

export class SandboxedDocumentOcrAdapter implements DocumentOcrAdapter {
  readonly id = 'sandboxed-tesseract';
  readonly version = OCR_ENGINE_VERSION;
  /**
   * OCR consumes durable capacity: the pipeline refuses to run this adapter
   * without an OCR budget hold, so a wiring mistake fails closed instead of
   * riding on the native reservation.
   */
  readonly requiresBudget = true;

  constructor(
    private readonly supervisor: DocumentSandboxSupervisor,
    private readonly languageProfile = DEFAULT_OCR_LANGUAGE_PROFILE,
  ) {}

  async extract(input: OcrExtractionInput): Promise<OcrExtractionOutcome> {
    const isPdf = input.mimeType === 'application/pdf';
    const pageNumbers = input.pageNumbers ?? [1];
    const pageCount = isPdf ? (input.pageCount ?? Math.max(...pageNumbers, 1)) : 1;
    const outcome = await this.supervisor.ocrDocument({
      bytes: input.bytes,
      mimeType: input.mimeType,
      pageCount,
      pageNumbers,
      languageProfile: this.languageProfile,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    if (outcome.kind === 'unavailable') {
      return { kind: 'unavailable', reason: outcome.reason };
    }
    if (outcome.kind === 'failed') {
      return {
        kind: 'failed',
        reason: outcome.reason,
        retryable: outcome.retryable,
        ...(outcome.started === undefined ? {} : { started: outcome.started }),
      };
    }
    const skipped = new Map(outcome.skipped.map((entry) => [entry.pageNumber, entry.reason]));
    const pages: DocumentPageText[] = outcome.pages.map((page) => ({
      pageNumber: page.pageNumber,
      text: page.text,
      method: 'ocr' as const,
      warnings: page.warnings,
      quality: {
        engineId: this.id,
        engineVersion: this.version,
        languageProfile: outcome.evidence.languageProfile,
        traineddataRevision: outcome.evidence.traineddataRevision,
        ...(page.rasterization
          ? {
              rasterization: {
                requestedDpi: page.rasterization.requestedDpi,
                effectiveDpi: page.rasterization.effectiveDpi,
                width: page.rasterization.width,
                height: page.rasterization.height,
                scalePermille: page.rasterization.scalePermille,
              },
            }
          : {}),
        ...page.quality,
        memoryLimitMode: outcome.evidence.memoryLimitMode,
        nodeVersion: outcome.evidence.nodeVersion,
      },
    }));
    // A page that could not be rasterized inside the safe bounds is reported as
    // an empty OCR page with an explicit warning, never as successful text and
    // never by inventing content. The pipeline treats it as a page without text.
    for (const [pageNumber, reason] of skipped) {
      pages.push({
        pageNumber,
        text: '',
        method: 'ocr',
        warnings: [`ocr_page_skipped:${reason}`],
        quality: { engineId: this.id, engineVersion: this.version, skipped: true, reason },
      });
    }
    pages.sort((left, right) => left.pageNumber - right.pageNumber);
    return {
      kind: 'extracted',
      adapterId: this.id,
      adapterVersion: this.version,
      pages,
    };
  }
}
