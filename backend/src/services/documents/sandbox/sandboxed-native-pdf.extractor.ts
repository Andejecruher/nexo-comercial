/**
 * Phase 2.8F.5.1 · native PDF extractor backed by the isolated sandbox.
 *
 * It implements the existing `NativePdfTextExtractor` port: the pipeline keeps
 * DocumentProcessingJob, page evidence, normalization, result immutability and
 * the deadline/attempt fencing it already owns. This adapter only turns bytes
 * into per-page text through the supervisor.
 */
import type {
  NativeExtractionOutcome,
  NativePdfExtractionInput,
  NativePdfTextExtractor,
} from '../document-extraction.adapters';
import { SANDBOX_EXTRACTOR_VERSION } from './document-sandbox.protocol';
import type { DocumentSandboxSupervisor } from './document-sandbox.supervisor';

export class SandboxedNativePdfExtractor implements NativePdfTextExtractor {
  readonly id = 'sandboxed-pdfjs';
  readonly version = SANDBOX_EXTRACTOR_VERSION;
  readonly requiresBudget = true;

  constructor(private readonly supervisor: DocumentSandboxSupervisor) {}

  async extract(input: NativePdfExtractionInput): Promise<NativeExtractionOutcome> {
    const outcome = await this.supervisor.extractPdf({
      bytes: input.bytes,
      pageCount: input.pageCount,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    if (outcome.kind === 'extracted') {
      return {
        kind: 'extracted',
        extractorId: this.id,
        extractorVersion: this.version,
        pages: outcome.pages.map((page) => ({
          pageNumber: page.pageNumber,
          text: page.text,
          method: 'native_pdf',
          warnings: page.warnings,
          quality: {
            ...page.quality,
            extractorId: this.id,
            extractorVersion: this.version,
            memoryLimitMode: outcome.evidence.memoryLimitMode,
            nodeVersion: outcome.evidence.nodeVersion,
          },
        })),
      };
    }
    if (outcome.kind === 'unavailable') {
      return { kind: 'unavailable', reason: outcome.reason };
    }
    return {
      kind: 'failed',
      reason: outcome.reason,
      retryable: outcome.retryable,
      started: outcome.started,
    };
  }
}
