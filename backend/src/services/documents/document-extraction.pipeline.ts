import type { ValidatedDocumentContent } from './document-content.validator';
import {
  documentBlocked,
  documentRetryable,
  MIN_NATIVE_TEXT_CHARS_PER_PAGE,
  type DocumentClass,
  type DocumentExtraction,
  type DocumentPageText,
} from './document-processing.contract';
import {
  TimeoutError,
  withDocumentTimeout,
  type DocumentOcrAdapter,
  type NativePdfTextExtractor,
} from './document-extraction.adapters';
import { normalizePageText } from './document-text.normalizer';

/**
 * Budget port for the OCR stage. It is deliberately a narrow interface: the
 * pipeline can reserve and settle OCR capacity but never sees a tenant, a
 * reservation id or the ledger.
 */
export interface OcrBudgetPort {
  reserve(pageNumbers: readonly number[]): Promise<void>;
  settleCompleted(pagesProcessed: number): Promise<void>;
  settleInterrupted(details: { engineStarted: boolean }): Promise<void>;
}

export interface DocumentExtractionPipelineDeps {
  nativeExtractor: NativePdfTextExtractor;
  ocrAdapter: DocumentOcrAdapter;
  nativeTimeoutMs?: number;
  ocrTimeoutMs?: number;
  /** Mandatory whenever the OCR adapter declares `requiresBudget`. */
  ocrBudget?: OcrBudgetPort;
}

/**
 * Deterministic page classification.
 *
 * A page is `sufficient` only when it has enough normalized characters AND
 * enough actual letters/digits: a page of punctuation, separators or repeated
 * spaces is not text. This is a heuristic: it cannot detect garbled glyph
 * mappings (mojibake with many letters) or meaningful short labels. Those
 * limitations are documented in AI_HYBRID_DOCUMENT_EXTRACTION.md.
 */
export type NativePageClass = 'sufficient' | 'empty' | 'insufficient';

const MEANINGFUL_CHARS = 8;
const MEANINGFUL = /[\p{L}\p{N}]/u;

export function classifyNativePageText(text: string): NativePageClass {
  const normalized = normalizePageText(text);
  if (normalized.length === 0) return 'empty';
  const meaningful = Array.from(normalized).filter((char) => MEANINGFUL.test(char)).length;
  if (normalized.length < MIN_NATIVE_TEXT_CHARS_PER_PAGE || meaningful < MEANINGFUL_CHARS) {
    return 'insufficient';
  }
  return 'sufficient';
}

const EMPTY = (text: string): boolean => normalizePageText(text).length === 0;

/**
 * Native first, OCR only for pages without enough text. It never invents text,
 * never mixes pages silently (each page keeps its method) and never reports a
 * document that requires OCR as successfully extracted.
 */
export async function runDocumentExtraction(
  input: { content: ValidatedDocumentContent; bytes: Buffer },
  deps: DocumentExtractionPipelineDeps,
): Promise<DocumentExtraction> {
  const warnings: string[] = [...input.content.warnings];

  if (input.content.kind === 'image') {
    const ocr = await runOcr(deps, {
      bytes: input.bytes,
      mimeType: input.content.mimeType,
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: deps.ocrTimeoutMs,
    });
    const pages = ocr.pages;
    if (pages.every((page) => EMPTY(page.text))) {
      throw documentBlocked('document_requires_ocr_no_text');
    }
    return {
      pages,
      method: 'ocr',
      documentClass: 'image',
      warnings: [...warnings, 'image_ocr_provenance_recorded_per_page'],
      quality: {
        ocrAdapterId: ocr.adapterId,
        ocrAdapterVersion: ocr.adapterVersion,
        pageCount: pages.length,
        complete: pages.every((page) => !EMPTY(page.text)),
      },
    };
  }

  const pageCount = input.content.pdf?.pageCount ?? 0;
  if (pageCount <= 0) throw documentBlocked('pdf_no_pages');

  let nativePages: DocumentPageText[] = [];
  let nativeReason: string | undefined;
  try {
    const native = await withDocumentTimeout(
      (signal) =>
        deps.nativeExtractor.extract({
          bytes: input.bytes,
          pageCount,
          timeoutMs: deps.nativeTimeoutMs ?? 30_000,
          signal,
        }),
      deps.nativeTimeoutMs ?? 30_000,
    );
    if (native.kind === 'extracted') nativePages = native.pages;
    else if (native.kind === 'unavailable') nativeReason = native.reason;
    else if (native.retryable)
      throw documentRetryable(`native_pdf_${native.reason}`, {
        parserStarted: native.started ?? true,
      });
    else nativeReason = native.reason;
  } catch (error) {
    if (error instanceof TimeoutError)
      throw documentRetryable('native_pdf_timeout', { parserStarted: true });
    throw error;
  }
  assertPagesInRange(nativePages, pageCount);

  const nativeByPage = new Map(nativePages.map((page) => [page.pageNumber, page]));
  const pageClasses = new Map<number, NativePageClass>();
  const missingPages: number[] = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = nativeByPage.get(pageNumber);
    const pageClass = page ? classifyNativePageText(page.text) : 'empty';
    pageClasses.set(pageNumber, pageClass);
    if (pageClass !== 'sufficient') missingPages.push(pageNumber);
  }

  let ocrPages: DocumentPageText[] = [];
  let ocrReason: string | undefined;
  if (missingPages.length > 0) {
    try {
      const ocr = await runOcr(deps, {
        bytes: input.bytes,
        mimeType: input.content.mimeType,
        pageCount,
        // Each page is requested exactly once per attempt: the list is built
        // from a set over the page range.
        pageNumbers: missingPages,
        timeoutMs: deps.ocrTimeoutMs,
      });
      ocrPages = ocr.pages;
      assertPagesInRange(ocrPages, pageCount);
    } catch (error) {
      if (error instanceof TimeoutError) throw documentRetryable('ocr_timeout');
      const reason = error instanceof Error ? error.message : 'ocr_failed';
      if (nativePages.some((page) => !EMPTY(page.text))) {
        // Partial native evidence is kept, but the document is not called
        // complete: the reason is recorded as a controlled warning.
        warnings.push(`ocr_unavailable_for_pages:${missingPages.join(',')}`);
        ocrReason = reason;
      } else {
        throw error;
      }
    }
  }

  const pages = mergeHybridPages(nativePages, ocrPages, pageClasses);
  if (pages.length === 0) throw documentBlocked('no_document_extractor_available');
  if (pages.every((page) => EMPTY(page.text))) {
    throw documentBlocked(
      missingPages.length > 0 && ocrReason
        ? 'document_requires_ocr_but_ocr_unavailable'
        : 'document_requires_ocr_no_text',
    );
  }
  if (nativeReason) warnings.push(`native_extractor_unavailable:${nativeReason}`);
  if (ocrReason) warnings.push(`ocr_adapter_unavailable:${ocrReason}`);

  const emptyPages = pages.filter((page) => EMPTY(page.text)).map((page) => page.pageNumber);
  if (emptyPages.length > 0) warnings.push(`pages_without_text:${emptyPages.join(',')}`);
  const insufficientPages = [...pageClasses.entries()]
    .filter(([, pageClass]) => pageClass === 'insufficient')
    .map(([pageNumber]) => pageNumber);
  if (insufficientPages.length > 0) {
    warnings.push(`pages_with_insufficient_native_text:${insufficientPages.join(',')}`);
  }

  const methods = new Set(pages.map((page) => page.method));
  const method = methods.size === 1 ? [...methods][0]! : 'hybrid';
  const documentClass: DocumentClass = methods.has('native_pdf')
    ? methods.has('ocr')
      ? 'pdf_mixed'
      : 'pdf_text'
    : 'pdf_scanned';
  const complete =
    pages.length === pageCount && pages.every((page) => !EMPTY(page.text));

  return {
    pages,
    method,
    documentClass,
    warnings: [...new Set(warnings)],
    quality: {
      pageCount,
      pagesWithText: pages.length - emptyPages.length,
      emptyPages,
      nativePages: pages.filter((page) => page.method === 'native_pdf').length,
      ocrPages: pages.filter((page) => page.method === 'ocr').length,
      ocrCandidatePages: missingPages,
      nativePageClasses: {
        sufficient: [...pageClasses.entries()]
          .filter(([, pageClass]) => pageClass === 'sufficient')
          .map(([pageNumber]) => pageNumber),
        empty: [...pageClasses.entries()]
          .filter(([, pageClass]) => pageClass === 'empty')
          .map(([pageNumber]) => pageNumber),
        insufficient: insufficientPages,
      },
      complete,
      partial: !complete,
    },
  };
}

/**
 * Combines native and OCR pages without silent mixing.
 *
 * - A page with sufficient native text is never replaced.
 * - A page with empty or insufficient native text takes the OCR text only when
 *   OCR actually produced text, and the replacement is recorded as a warning.
 * - Every page keeps exactly one method; nothing is concatenated.
 */
export function mergeHybridPages(
  nativePages: DocumentPageText[],
  ocrPages: DocumentPageText[],
  pageClasses: ReadonlyMap<number, NativePageClass>,
): DocumentPageText[] {
  const byPage = new Map<number, DocumentPageText>();
  for (const page of nativePages) byPage.set(page.pageNumber, page);
  for (const page of ocrPages) {
    const existing = byPage.get(page.pageNumber);
    if (!existing) {
      byPage.set(page.pageNumber, page);
      continue;
    }
    if (pageClasses.get(page.pageNumber) === 'sufficient') continue;
    if (EMPTY(page.text)) continue;
    byPage.set(page.pageNumber, {
      ...page,
      warnings: [...new Set([...page.warnings, `native_text_insufficient_replaced:${page.pageNumber}`])],
    });
  }
  return [...byPage.values()].sort((left, right) => left.pageNumber - right.pageNumber);
}

async function runOcr(
  deps: DocumentExtractionPipelineDeps,
  input: {
    bytes: Buffer;
    mimeType: string;
    pageCount: number;
    pageNumbers: number[];
    timeoutMs?: number;
  },
): Promise<{ pages: DocumentPageText[]; adapterId: string; adapterVersion: string }> {
  const timeoutMs = input.timeoutMs ?? 120_000;
  const requiresBudget = deps.ocrAdapter.requiresBudget === true;
  if (requiresBudget && !deps.ocrBudget) {
    // A real OCR engine may never run on the strength of the native hold.
    throw documentBlocked('ocr_budget_not_configured');
  }
  await deps.ocrBudget?.reserve(input.pageNumbers);
  let settled = false;
  const settleInterrupted = async (engineStarted: boolean): Promise<void> => {
    if (settled) return;
    settled = true;
    await deps.ocrBudget?.settleInterrupted({ engineStarted });
  };
  try {
    const outcome = await withDocumentTimeout(
      (signal) =>
        deps.ocrAdapter.extract({
          bytes: input.bytes,
          mimeType: input.mimeType,
          pageCount: input.pageCount,
          pageNumbers: input.pageNumbers,
          timeoutMs,
          signal,
        }),
      timeoutMs,
    );
    if (outcome.kind === 'unavailable') {
      await settleInterrupted(false);
      throw documentBlocked(`ocr_unavailable:${outcome.reason}`);
    }
    if (outcome.kind === 'failed') {
      await settleInterrupted(outcome.started !== false);
      if (outcome.retryable) throw documentRetryable(`ocr_failed:${outcome.reason}`);
      throw documentBlocked(`ocr_rejected:${outcome.reason}`);
    }
    settled = true;
    await deps.ocrBudget?.settleCompleted(outcome.pages.length);
    return {
      pages: outcome.pages,
      adapterId: outcome.adapterId,
      adapterVersion: outcome.adapterVersion,
    };
  } catch (error) {
    if (error instanceof TimeoutError) {
      // The adapter may still be running: hold is charged conservatively.
      await settleInterrupted(true);
      throw documentRetryable('ocr_timeout');
    }
    throw error;
  }
}

function assertPagesInRange(pages: DocumentPageText[], pageCount: number): void {
  const seen = new Set<number>();
  for (const page of pages) {
    if (
      !Number.isInteger(page.pageNumber) ||
      page.pageNumber < 1 ||
      page.pageNumber > pageCount ||
      seen.has(page.pageNumber)
    ) {
      throw documentBlocked('document_page_number_out_of_range');
    }
    seen.add(page.pageNumber);
  }
}
