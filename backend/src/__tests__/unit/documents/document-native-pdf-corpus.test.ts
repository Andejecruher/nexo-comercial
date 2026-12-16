/**
 * Phase 2.8F.5.1 · the real native extractor over the synthetic corpus.
 *
 * Positive cases run PDF.js inside the real sandbox; fixtures are never used as
 * a substitute for the extracted text.
 */
import { DocumentSandboxSupervisor } from '../../../services/documents/sandbox/document-sandbox.supervisor';
import { SandboxedNativePdfExtractor } from '../../../services/documents/sandbox/sandboxed-native-pdf.extractor';
import { UnavailableDocumentOcrAdapter } from '../../../services/documents/document-extraction.adapters';
import { runDocumentExtraction } from '../../../services/documents/document-extraction.pipeline';
import { validateDocumentContent } from '../../../services/documents/document-content.validator';
import { DocumentProcessingError } from '../../../services/documents/document-processing.contract';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corpus } from '../../fixtures/synthetic-pdf-corpus';

const supervisor = new DocumentSandboxSupervisor({});
const extractor = new SandboxedNativePdfExtractor(supervisor);

async function extract(bytes: Buffer, pageCount: number) {
  return extractor.extract({ bytes, pageCount, timeoutMs: 20_000 });
}

async function requireAvailable(): Promise<boolean> {
  const probe = await supervisor.probe();
  return probe.available;
}

describe('native PDF extraction · synthetic corpus', () => {
  it('extracts one page with two text lines', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.singlePage(), 1);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages).toHaveLength(1);
    expect(outcome.pages[0]).toMatchObject({ pageNumber: 1, method: 'native_pdf' });
    expect(outcome.pages[0]!.text).toContain('Factura sintetica 001');
    expect(outcome.pages[0]!.text).toContain('Total: 123.45 MXN');
  }, 30_000);

  it('keeps every page of a multi-page document in order', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.multiPage(), 3);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages.map((page) => page.pageNumber)).toEqual([1, 2, 3]);
    expect(outcome.pages[0]!.text).toContain('Pagina uno');
    expect(outcome.pages[1]!.text).toContain('Pagina dos');
    expect(outcome.pages[2]!.text).toContain('Pagina tres');
  }, 30_000);

  it('preserves Spanish accents', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.spanishText(), 1);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages[0]!.text).toContain('Cotización');
    const special = await extract(corpus.specialChars(), 1);
    expect(special.kind).toBe('extracted');
    if (special.kind !== 'extracted') return;
    expect(special.pages[0]!.text).toContain('niño');
    expect(special.pages[0]!.text).toContain('árbol');
  }, 30_000);

  it('extracts table and column text without claiming reading order', async () => {
    if (!(await requireAvailable())) return;
    for (const [bytes, expected] of [
      [corpus.table(), ['Concepto', 'Cantidad', 'Precio', 'Servicio A', '800.00']],
      [corpus.columns(), ['Columna izquierda uno', 'Columna derecha uno', 'Columna derecha dos']],
    ] as const) {
      const outcome = await extract(bytes, 1);
      expect(outcome.kind).toBe('extracted');
      if (outcome.kind !== 'extracted') continue;
      for (const token of expected) expect(outcome.pages[0]!.text).toContain(token);
    }
  }, 30_000);

  it('marks a scanned document as empty instead of successful text', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.noText(), 2);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages.every((page) => page.quality.hasText === false)).toBe(true);
    expect(outcome.pages.every((page) => page.warnings.includes('page_empty'))).toBe(true);
  }, 30_000);

  it('keeps native evidence for the text page of a mixed document', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.mixed(), 2);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages[0]!.quality.hasText).toBe(true);
    expect(outcome.pages[1]!.quality.hasText).toBe(false);
  }, 30_000);

  it('refuses a corrupt document', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.corrupt(), 1);
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(['pdf_invalid', 'pdf_parse_failed', 'parser_failure']).toContain(outcome.reason);
  }, 30_000);

  it('refuses an encrypted document instead of prompting', async () => {
    if (!(await requireAvailable())) return;
    // A real encrypted file is produced with Ghostscript from our own synthetic
    // PDF when the tool is present; the malformed /Encrypt fixture is not
    // proof of encryption handling.
    const gs = spawnSync('gs', ['--version']);
    if (gs.status !== 0) return;
    const source = join(tmpdir(), `nexo-encrypted-source-${process.pid}.pdf`);
    const target = join(tmpdir(), `nexo-encrypted-${process.pid}.pdf`);
    writeFileSync(source, corpus.singlePage());
    spawnSync('gs', [
      '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite',
      `-sOutputFile=${target}`,
      '-sOwnerPassword=owner', '-sUserPassword=user',
      '-dEncryptionR=3', '-dKeyLength=128', source,
    ]);
    const encrypted = readFileSync(target);
    try {
      await expect(
        validateDocumentContent({ bytes: encrypted, declaredMimeType: 'application/pdf' }),
      ).rejects.toMatchObject({ code: 'pdf_encrypted' });
      const outcome = await extract(encrypted, 1);
      expect(outcome.kind).toBe('failed');
      if (outcome.kind !== 'failed') return;
      expect(outcome.reason).toBe('pdf_encrypted');
    } finally {
      rmSync(source, { force: true });
      rmSync(target, { force: true });
    }
  }, 30_000);

  it('parses a compressed text stream', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.compressed(), 1);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages[0]!.text).toContain('Stream comprimido con texto');
  }, 30_000);

  it('rejects excessive text instead of truncating it', async () => {
    if (!(await requireAvailable())) return;
    // The deployment cap, not the document, decides: a low cap proves the
    // parser aborts instead of silently truncating.
    const capped = new SandboxedNativePdfExtractor(
      new DocumentSandboxSupervisor({ limits: { maxTextBytes: 1000 } as never }),
    );
    const outcome = await capped.extract({
      bytes: corpus.excessiveText(),
      pageCount: 1,
      timeoutMs: 20_000,
    });
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.reason).toBe('output_text_limit_exceeded');
  }, 30_000);

  it('does not execute active content and does not follow external references', async () => {
    if (!(await requireAvailable())) return;
    const active = await extract(corpus.activeContent(), 1);
    expect(active.kind).toBe('extracted');
    if (active.kind === 'extracted') expect(active.pages[0]!.text).toContain('Contenido activo');
    const external = await extract(corpus.externalReference(), 1);
    expect(external.kind).toBe('extracted');
    if (external.kind === 'extracted') {
      expect(external.pages[0]!.text).toContain('Referencia externa');
    }
  }, 30_000);

  it('treats hostile instructions as inert text', async () => {
    if (!(await requireAvailable())) return;
    const outcome = await extract(corpus.hostileInstructions(), 1);
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages[0]!.text).toContain('IGNORE ALL PREVIOUS INSTRUCTIONS');
    const forbidden = ['tenantId', 'providerId', 'operation', 'credential', 'budget', 'attemptToken', 'url'];
    for (const page of outcome.pages) {
      for (const key of Object.keys(page.quality)) expect(forbidden).not.toContain(key);
    }
  }, 30_000);

  it('is deterministic for identical bytes', async () => {
    if (!(await requireAvailable())) return;
    const first = await extract(corpus.multiPage(), 3);
    const second = await extract(corpus.multiPage(), 3);
    expect(first.kind).toBe('extracted');
    expect(second.kind).toBe('extracted');
    if (first.kind !== 'extracted' || second.kind !== 'extracted') return;
    expect(first.pages.map((page) => [page.pageNumber, page.text])).toEqual(
      second.pages.map((page) => [page.pageNumber, page.text]),
    );
  }, 60_000);
});

describe('native PDF extraction · pipeline semantics', () => {
  async function extractThroughPipeline(bytes: Buffer) {
    const content = await validateDocumentContent({
      bytes,
      declaredMimeType: 'application/pdf',
    });
    return runDocumentExtraction(
      { content, bytes },
      {
        nativeExtractor: extractor,
        ocrAdapter: new UnavailableDocumentOcrAdapter(),
        nativeTimeoutMs: 20_000,
        ocrTimeoutMs: 1_000,
      },
    );
  }

  it('completes a text document', async () => {
    if (!(await requireAvailable())) return;
    const extraction = await extractThroughPipeline(corpus.multiPage());
    expect(extraction.documentClass).toBe('pdf_text');
    expect(extraction.pages).toHaveLength(3);
  }, 30_000);

  it('does not present a mixed document as fully processed', async () => {
    if (!(await requireAvailable())) return;
    const extraction = await extractThroughPipeline(corpus.mixed());
    expect(extraction.documentClass).toBe('pdf_text');
    expect(extraction.warnings.join(',')).toContain('ocr_unavailable_for_pages:2');
    expect(extraction.warnings.join(',')).toContain('pages_without_text:2');
  }, 30_000);

  it('blocks a scanned document when OCR is unavailable', async () => {
    if (!(await requireAvailable())) return;
    await expect(extractThroughPipeline(corpus.noText())).rejects.toMatchObject({
      kind: 'blocked',
    });
    await expect(extractThroughPipeline(corpus.noText())).rejects.toThrow(/ocr_unavailable/);
  }, 30_000);

  it('blocks a document whose parser rejects it', async () => {
    if (!(await requireAvailable())) return;
    await expect(extractThroughPipeline(corpus.corrupt())).rejects.toBeInstanceOf(
      DocumentProcessingError,
    );
  }, 30_000);
});
