import { describe, expect, it } from '@jest/globals';
import { inspectPdf } from '../../../services/documents/pdf-structure.inspector';
import {
  FakeDocumentOcrAdapter,
  UnavailableDocumentOcrAdapter,
  UnavailableNativePdfExtractor,
  type NativeExtractionOutcome,
  type NativePdfTextExtractor,
} from '../../../services/documents/document-extraction.adapters';
import { runDocumentExtraction } from '../../../services/documents/document-extraction.pipeline';
import type { ValidatedDocumentContent } from '../../../services/documents/document-content.validator';
import {
  syntheticPdf,
  syntheticScannedPdf,
} from '../../fixtures/synthetic-documents';

const content = (bytes: Buffer): ValidatedDocumentContent => ({
  mimeType: 'application/pdf',
  sizeBytes: bytes.length,
  sha256: 'a'.repeat(64),
  kind: 'pdf',
  pdf: inspectPdf(bytes),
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

const nativePages = (pages: Array<[number, string]>) => ({
  kind: 'extracted' as const,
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

describe('native-first extraction and decoupled OCR', () => {
  it('is honest when no native parser or OCR adapter is authorized', async () => {
    const bytes = syntheticPdf();
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: new UnavailableDocumentOcrAdapter(),
        },
      ),
    ).rejects.toThrow(/ocr_unavailable/);
  });

  it('uses the OCR adapter for a scanned PDF without pretending native extraction happened', async () => {
    const bytes = syntheticScannedPdf(2);
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new UnavailableNativePdfExtractor(),
        ocrAdapter: new FakeDocumentOcrAdapter((page) => `OCR text for page ${page}`),
      },
    );
    expect(result.method).toBe('ocr');
    expect(result.documentClass).toBe('pdf_scanned');
    expect(result.pages.map((page) => page.method)).toEqual(['ocr', 'ocr']);
  });

  it('keeps a text PDF native when the extractor returns sufficient text', async () => {
    const bytes = syntheticPdf();
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(
          nativePages([
            [1, 'Native text page one'],
            [2, 'Native text page two'],
          ]),
        ),
        ocrAdapter: new FakeDocumentOcrAdapter(),
      },
    );
    expect(result.method).toBe('native_pdf');
    expect(result.documentClass).toBe('pdf_text');
    expect(result.pages.every((page) => page.method === 'native_pdf')).toBe(true);
  });

  it('fills only empty pages with OCR and marks the document mixed', async () => {
    const bytes = syntheticPdf();
    const result = await runDocumentExtraction(
      { content: content(bytes), bytes },
      {
        nativeExtractor: new FixedNativeExtractor(nativePages([[1, 'Native page one with enough text']])),
        ocrAdapter: new FakeDocumentOcrAdapter((page) => `OCR page ${page}`),
      },
    );
    expect(result.method).toBe('hybrid');
    expect(result.documentClass).toBe('pdf_mixed');
    expect(result.pages.map((page) => [page.pageNumber, page.method])).toEqual([
      [1, 'native_pdf'],
      [2, 'ocr'],
    ]);
  });

  it('never reports an empty scanned document as succeeded', async () => {
    const bytes = syntheticScannedPdf(1);
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: new FakeDocumentOcrAdapter(() => '   '),
        },
      ),
    ).rejects.toThrow('document_requires_ocr_no_text');
  });

  it('bounds a blocked adapter with a timeout instead of waiting forever', async () => {
    const bytes = syntheticScannedPdf(1);
    const hanging = {
      id: 'hang',
      version: '1',
      extract: () => new Promise<never>(() => undefined),
    };
    await expect(
      runDocumentExtraction(
        { content: content(bytes), bytes },
        {
          nativeExtractor: new UnavailableNativePdfExtractor(),
          ocrAdapter: hanging,
          ocrTimeoutMs: 20,
        },
      ),
    ).rejects.toThrow('ocr_timeout');
  });
});
