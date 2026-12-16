/**
 * Phase 2.8F.5.2 · native-first hybrid extraction and OCR budget semantics.
 *
 * Adapters here are in-memory fakes: they prove pipeline decisions, not OCR
 * quality. Real OCR evidence lives in document-ocr-sandbox.test.ts and the
 * PostgreSQL suite.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { inspectPdf } from '../../../services/documents/pdf-structure.inspector';
import {
  FakeDocumentOcrAdapter,
  UnavailableDocumentOcrAdapter,
  UnavailableNativePdfExtractor,
  type DocumentOcrAdapter,
  type NativeExtractionOutcome,
  type NativePdfTextExtractor,
  type OcrExtractionInput,
  type OcrExtractionOutcome,
} from '../../../services/documents/document-extraction.adapters';
import {
  classifyNativePageText,
  runDocumentExtraction,
  type OcrBudgetPort,
} from '../../../services/documents/document-extraction.pipeline';
import type { ValidatedDocumentContent } from '../../../services/documents/document-content.validator';
import { syntheticPdf, syntheticPdfWithPages, syntheticScannedPdf } from '../../fixtures/synthetic-documents';

const content = (bytes: Buffer): ValidatedDocumentContent => ({
  mimeType: 'application/pdf',
  sizeBytes: bytes.length,
  sha256: 'a'.repeat(64),
  kind: 'pdf',
  pdf: inspectPdf(bytes),
  warnings: [],
});

const imageContent = (bytes: Buffer): ValidatedDocumentContent => ({
  mimeType: 'image/png',
  sizeBytes: bytes.length,
  sha256: 'a'.repeat(64),
  kind: 'image',
  image: { width: 10, height: 10, pixels: 100 },
  warnings: [],
});

class FixedNativeExtractor implements NativePdfTextExtractor {
  readonly id = 'fixture-native';
  readonly version = 'fixture-1';
  constructor(private readonly outcome: NativeExtractionOutcome) {}
  async extract(): Promise<NativeExtractionOutcome> {
    return this.outcome;
  }
}

const nativePages = (pages: Array<[number, string]>): NativeExtractionOutcome => ({
  kind: 'extracted',
  extractorId: 'fixture-native',
  extractorVersion: 'fixture-1',
  pages: pages.map(([pageNumber, text]) => ({
    pageNumber,
    text,
    method: 'native_pdf' as const,
    warnings: [],
    quality: {},
  })),
});

class RecordingBudget implements OcrBudgetPort {
  reserveCalls: number[][] = [];
  completed: number[] = [];
  interrupted: Array<{ engineStarted: boolean }> = [];
  constructor(private readonly failReserve = false) {}
  async reserve(pageNumbers: readonly number[]): Promise<void> {
    this.reserveCalls.push([...pageNumbers]);
    if (this.failReserve) throw new Error('insufficient_budget');
  }
  async settleCompleted(pagesProcessed: number): Promise<void> {
    this.completed.push(pagesProcessed);
  }
  async settleInterrupted(details: { engineStarted: boolean }): Promise<void> {
    this.interrupted.push(details);
  }
}

class BudgetedOcrAdapter implements DocumentOcrAdapter {
  readonly id = 'budgeted-ocr';
  readonly version = '1';
  readonly requiresBudget = true;
  calls: number[][] = [];
  constructor(
    private readonly behavior: 'ok' | 'failed' | 'empty' | 'hang' = 'ok',
    private readonly textForPage: (page: number) => string = (page) => `OCR text for page ${page}`,
  ) {}
  extract(input: OcrExtractionInput): Promise<OcrExtractionOutcome> {
    this.calls.push([...(input.pageNumbers ?? [])]);
    if (this.behavior === 'hang') return new Promise(() => undefined);
    if (this.behavior === 'failed') {
      return Promise.resolve({
        kind: 'failed',
        reason: 'ocr_engine_failed',
        retryable: false,
        started: true,
      });
    }
    return Promise.resolve({
      kind: 'extracted',
      adapterId: this.id,
      adapterVersion: this.version,
      pages: (input.pageNumbers ?? [1]).map((pageNumber) => ({
        pageNumber,
        text: this.behavior === 'empty' ? '   ' : this.textForPage(pageNumber),
        method: 'ocr' as const,
        warnings: [],
        quality: {},
      })),
    });
  }
}

describe('native-first page classification', () => {
  it('distinguishes empty, insufficient and sufficient text without relying on length alone', () => {
    expect(classifyNativePageText('')).toBe('empty');
    expect(classifyNativePageText('   \n\t ')).toBe('empty');
    expect(classifyNativePageText('......................')).toBe('insufficient');
    expect(classifyNativePageText('Factura 12')).toBe('insufficient');
    expect(classifyNativePageText('Factura comercial numero 12')).toBe('sufficient');
  });
});

describe('hybrid merge', () => {
  it('never replaces a page with sufficient native text', async () => {
    const bytes = syntheticPdf({ pageTexts: ['only page'] });
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(nativePages([[1, 'Native page one with enough text']])),
        ocrAdapter: new FakeDocumentOcrAdapter(() => 'OCR DIFFERENT TEXT'),
      },
    );
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]!.method).toBe('native_pdf');
    expect(result.pages[0]!.text).toContain('Native page one');
    expect(result.quality.complete).toBe(true);
  });

  it('replaces an insufficient native page with OCR and records the replacement', async () => {
    const bytes = syntheticPdf();
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(nativePages([[1, '12']])),
        ocrAdapter: new FakeDocumentOcrAdapter(() => 'Recognized invoice total 12.00'),
      },
    );
    expect(result.pages[0]!.method).toBe('ocr');
    expect(result.pages[0]!.text).toBe('Recognized invoice total 12.00');
    expect(result.pages[0]!.warnings).toContain('native_text_insufficient_replaced:1');
    expect(result.quality.nativePageClasses).toMatchObject({ insufficient: [1] });
  });

  it('requests OCR once per missing page and keeps each page method', async () => {
    const bytes = syntheticPdfWithPages(3);
    const adapter = new FakeDocumentOcrAdapter((page) => `OCR page ${page}`);
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(
          nativePages([
            [1, 'Sufficient native text on page one'],
            [2, ''],
            [3, '7'],
          ]),
        ),
        ocrAdapter: adapter,
      },
    );
    expect(result.pages.map((page) => [page.pageNumber, page.method])).toEqual([
      [1, 'native_pdf'],
      [2, 'ocr'],
      [3, 'ocr'],
    ]);
    expect(result.quality.ocrCandidatePages).toEqual([2, 3]);
    expect(result.quality.complete).toBe(true);
  });
});

describe('OCR budget enforcement', () => {
  it('refuses a real OCR adapter without an OCR budget hold', async () => {
    const bytes = syntheticScannedPdf(1);
    const adapter = new BudgetedOcrAdapter();
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        { nativeExtractor: new UnavailableNativePdfExtractor(), ocrAdapter: adapter },
      ),
    ).rejects.toMatchObject({ code: 'ocr_budget_not_configured' });
    expect(adapter.calls).toEqual([]);
  });

  it('reserves before OCR and settles the recognized pages', async () => {
    const bytes = syntheticScannedPdf(2);
    const budget = new RecordingBudget();
    const adapter = new BudgetedOcrAdapter();
    await runDocumentExtraction(
      { content: content(bytes), bytes },
      { nativeExtractor: new UnavailableNativePdfExtractor(), ocrAdapter: adapter, ocrBudget: budget },
    );
    expect(budget.reserveCalls).toEqual([[1, 2]]);
    expect(budget.completed).toEqual([2]);
    expect(budget.interrupted).toEqual([]);
    expect(adapter.calls).toEqual([[1, 2]]);
  });

  it('settles conservatively when the OCR engine fails after starting', async () => {
    const bytes = syntheticScannedPdf(1);
    const budget = new RecordingBudget();
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: new BudgetedOcrAdapter('failed'),
          ocrBudget: budget,
        },
      ),
    ).rejects.toMatchObject({ code: 'ocr_rejected:ocr_engine_failed' });
    expect(budget.reserveCalls).toEqual([[1]]);
    expect(budget.completed).toEqual([]);
    expect(budget.interrupted).toEqual([{ engineStarted: true }]);
  });

  it('never runs OCR when the reservation is denied', async () => {
    const bytes = syntheticScannedPdf(1);
    const adapter = new BudgetedOcrAdapter();
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: adapter,
          ocrBudget: new RecordingBudget(true),
        },
      ),
    ).rejects.toThrow('insufficient_budget');
    expect(adapter.calls).toEqual([]);
  });

  it('charges a timed-out OCR exactly once, never releasing it', async () => {
    const bytes = syntheticScannedPdf(1);
    const budget = new RecordingBudget();
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: new BudgetedOcrAdapter('hang'),
          ocrBudget: budget,
          ocrTimeoutMs: 20,
        },
      ),
    ).rejects.toMatchObject({ code: 'ocr_timeout' });
    expect(budget.interrupted).toEqual([{ engineStarted: true }]);
    expect(budget.completed).toEqual([]);
  });

  it('reserves the image OCR under its own hold', async () => {
    const budget = new RecordingBudget();
    const result = await runDocumentExtraction(
      { content: imageContent(Buffer.from('png')), bytes: Buffer.from('png') },
      {
        nativeExtractor: new UnavailableNativePdfExtractor(),
        ocrAdapter: new BudgetedOcrAdapter(),
        ocrBudget: budget,
      },
    );
    expect(budget.reserveCalls).toEqual([[1]]);
    expect(budget.completed).toEqual([1]);
    expect(result.documentClass).toBe('image');
  });
});

describe('partial results', () => {
  it('marks a mixed document as partial when OCR is unavailable, keeping native evidence', async () => {
    const bytes = syntheticPdf();
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(
          nativePages([
            [1, 'Native page one with sufficient text'],
            [2, ''],
          ]),
        ),
        ocrAdapter: new UnavailableDocumentOcrAdapter(),
      },
    );
    expect(result.quality.complete).toBe(false);
    expect(result.quality.partial).toBe(true);
    expect(result.warnings).toEqual(
      expect.arrayContaining(['ocr_unavailable_for_pages:2', 'pages_without_text:2']),
    );
    expect(result.pages.find((page) => page.pageNumber === 1)!.method).toBe('native_pdf');
  });

  it('blocks an all-empty result instead of presenting an empty success', async () => {
    const bytes = syntheticScannedPdf(1);
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: new BudgetedOcrAdapter('empty'),
          ocrBudget: new RecordingBudget(),
        },
      ),
    ).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('rejects a duplicated OCR page number', async () => {
    const bytes = syntheticScannedPdf(1);
    const duplicate: DocumentOcrAdapter = {
      id: 'duplicate',
      version: '1',
      extract: () =>
        Promise.resolve({
          kind: 'extracted',
          adapterId: 'duplicate',
          adapterVersion: '1',
          pages: [
            { pageNumber: 1, text: 'first', method: 'ocr', warnings: [], quality: {} },
            { pageNumber: 1, text: 'second', method: 'ocr', warnings: [], quality: {} },
          ],
        }),
    };
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        { nativeExtractor: new UnavailableNativePdfExtractor(), ocrAdapter: duplicate },
      ),
    ).rejects.toMatchObject({ code: 'document_page_number_out_of_range' });
  });
});
