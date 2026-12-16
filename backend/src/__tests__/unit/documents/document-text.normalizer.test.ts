import { describe, expect, it } from '@jest/globals';
import {
  mergePageExtractions,
  normalizeDocumentText,
  normalizePageText,
} from '../../../services/documents/document-text.normalizer';
import { DOCUMENT_LIMITS } from '../../../services/documents/document-processing.contract';

const page = (pageNumber: number, text: string, method: 'native_pdf' | 'ocr' = 'native_pdf') => ({
  pageNumber,
  text,
  method,
  warnings: [],
  quality: {},
});

describe('document text normalization and provenance', () => {
  it('normalizes line endings and control characters without changing case or accents', () => {
    expect(normalizePageText('  ÁÉ\r\nline\u0000 one  \r\n\r\n\r\n\r\nend  ')).toBe(
      'ÁÉ\nline one\n\nend',
    );
  });

  it('keeps pages separate and commits to page number, method and text', () => {
    const result = normalizeDocumentText([page(2, 'second'), page(1, 'first')]);
    expect(result.pages.map((entry) => entry.pageNumber)).toEqual([1, 2]);
    expect(result.pages[0]!.text).toBe('first');
    expect(result.textSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.quality).toMatchObject({ pageCount: 2, pagesWithText: 2 });
  });

  it('rejects duplicate page numbers instead of mixing pages', () => {
    expect(() => normalizeDocumentText([page(1, 'a'), page(1, 'b')])).toThrow(
      'document_page_duplicated',
    );
  });

  it('reports empty pages but does not invent text', () => {
    const result = normalizeDocumentText([page(1, 'text'), page(2, '  ')]);
    expect(result.pages[1]!.text).toBe('');
    expect(result.warnings).toContain('pages_without_text:2');
  });

  it('rejects text beyond the configured cap instead of truncating silently', () => {
    const huge = 'x'.repeat(DOCUMENT_LIMITS.maxNormalizedTextBytes + 1);
    expect(() => normalizeDocumentText([page(1, huge)])).toThrow('document_text_limit_exceeded');
  });

  it('counts characters as code points, matching PostgreSQL char_length', () => {
    const result = normalizeDocumentText([page(1, '😀x')]);
    expect(result.pages[0]!.charCount).toBe(2);
  });

  it('merges native first and never overwrites a native page with OCR', () => {
    const merged = mergePageExtractions(
      [page(1, 'native one'), page(2, 'native two')],
      [page(1, 'ocr one', 'ocr'), page(3, 'ocr three', 'ocr')],
    );
    expect(merged.map((entry) => [entry.pageNumber, entry.method, entry.text])).toEqual([
      [1, 'native_pdf', 'native one'],
      [2, 'native_pdf', 'native two'],
      [3, 'ocr', 'ocr three'],
    ]);
  });
});
