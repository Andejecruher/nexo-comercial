import { describe, expect, it } from '@jest/globals';
import { inspectPdf } from '../../../services/documents/pdf-structure.inspector';
import {
  syntheticActiveContentPdf,
  syntheticCorruptPdf,
  syntheticEncryptedPdf,
  syntheticExternalReferencePdf,
  syntheticObjectStreamPdf,
  syntheticPdf,
  syntheticPdfWithPages,
  syntheticScannedPdf,
} from '../../fixtures/synthetic-documents';

describe('bounded PDF structure inspection', () => {
  it('counts pages and keeps a text PDF inspectable', () => {
    const result = inspectPdf(syntheticPdf({ pageTexts: ['one', 'two', 'three'] }));
    expect(result.status).toBe('inspected');
    expect(result.pageCount).toBe(3);
    expect(result.encrypted).toBe(false);
    expect(result.activeContent).toEqual([]);
  });

  it('is not a text extractor: a scanned fixture is inspectable but carries no text', () => {
    const bytes = syntheticScannedPdf(2);
    const result = inspectPdf(bytes);
    expect(result.status).toBe('inspected');
    expect(result.pageCount).toBe(2);
    expect(bytes.includes(Buffer.from('Tj'))).toBe(false);
  });

  it('rejects a truncated PDF', () => {
    expect(inspectPdf(syntheticCorruptPdf()).blockReason).toBe('pdf_truncated');
  });

  it('rejects an encrypted PDF', () => {
    const result = inspectPdf(syntheticEncryptedPdf());
    expect(result.status).toBe('blocked');
    expect(result.encrypted).toBe(true);
    expect(result.blockReason).toBe('pdf_encrypted');
  });

  it('rejects active content instead of executing it', () => {
    const result = inspectPdf(syntheticActiveContentPdf());
    expect(result.status).toBe('blocked');
    expect(result.blockReason).toBe('pdf_active_content');
    expect(result.activeContent).toEqual(expect.arrayContaining(['open_action', 'javascript']));
  });

  it('records external references as a warning and never follows them', () => {
    const result = inspectPdf(syntheticExternalReferencePdf());
    expect(result.status).toBe('inspected');
    expect(result.externalReferences).toContain('uri_action');
    expect(result.warnings).toContain('pdf_external_references_not_followed');
  });

  it('contains compressed object streams that a bounded scan cannot verify', () => {
    const result = inspectPdf(syntheticObjectStreamPdf());
    expect(result.status).toBe('blocked');
    expect(result.blockReason).toBe('pdf_object_stream_unverifiable');
  });

  it('enforces the page cap before a parser is involved', () => {
    const result = inspectPdf(syntheticPdfWithPages(31), { maxPages: 30 });
    expect(result.status).toBe('blocked');
    expect(result.blockReason).toBe('pdf_page_limit_exceeded');
    expect(result.pageCount).toBe(31);
  });

  it('rejects a document with no page objects', () => {
    const bytes = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1');
    expect(inspectPdf(bytes).blockReason).toBe('pdf_no_pages');
  });
});
