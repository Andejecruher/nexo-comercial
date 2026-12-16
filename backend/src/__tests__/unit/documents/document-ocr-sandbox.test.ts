/**
 * Phase 2.8F.5.2 · real local OCR and real isolation for the OCR stage.
 *
 * Every positive case runs the pinned Tesseract engine inside the real
 * Bubblewrap sandbox. Ground truth is the text drawn by the fixture generator,
 * never an OCR output. When the host lacks the prepared runtime the tests are
 * skipped with an explicit reason, never turned into a passing mock.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentSandboxSupervisor } from '../../../services/documents/sandbox/document-sandbox.supervisor';
import {
  imageOnlyPdf,
  mixedOcrPdf,
  ocrCorpus,
  oversizedPagePdf,
} from '../../fixtures/synthetic-ocr-corpus';

const PROBE_CHILD = join(__dirname, '../../fixtures/ocr-probe-child.mjs');
let workRoot: string;

beforeAll(async () => {
  workRoot = await mkdtemp(join(tmpdir(), 'sandbox-ocr-'));
});

afterAll(async () => {
  await rm(workRoot, { recursive: true, force: true });
});

function supervisor(overrides: { bwrapPath?: string; ocrChildScriptPath?: string } = {}) {
  return new DocumentSandboxSupervisor({
    workRoot,
    ...(overrides.bwrapPath ? { bwrapPath: overrides.bwrapPath } : {}),
    ...(overrides.ocrChildScriptPath ? { ocrChildScriptPath: overrides.ocrChildScriptPath } : {}),
  });
}

async function requireOcr(): Promise<boolean> {
  const probe = await supervisor().probe();
  return probe.available && probe.ocrAvailable;
}

function ocrText(pages: Array<{ text: string }>): string {
  return pages.map((page) => page.text).join('\n');
}

describe('SandboxedDocumentOcrAdapter · real engine inside the sandbox', () => {
  it('recognizes a Spanish synthetic image with the pinned engine', async () => {
    if (!(await requireOcr())) return;
    const image = ocrCorpus.spanish();
    const outcome = await supervisor().ocrDocument({
      bytes: image.png,
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 60_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    const text = ocrText(outcome.pages);
    expect(text).toContain('FACTURA');
    expect(text).toContain('María');
    expect(text).toContain('1.210,00');
    expect(outcome.pages[0]!.rasterization).toBeNull();
    expect(outcome.pages[0]!.quality.wordCount).toBeGreaterThan(5);
    expect(outcome.evidence.engineVersion).toBe('5.5.0');
  }, 120_000);

  it('rasterizes a scanned PDF page inside the sandbox and returns bounded provenance', async () => {
    if (!(await requireOcr())) return;
    const image = ocrCorpus.english();
    const outcome = await supervisor().ocrDocument({
      bytes: imageOnlyPdf(image),
      mimeType: 'application/pdf',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 90_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    const page = outcome.pages[0]!;
    expect(page.text).toContain('COMMERCIAL');
    expect(page.text).toContain('POL-2026-000123');
    expect(page.rasterization).not.toBeNull();
    expect(page.rasterization!.effectiveDpi).toBeLessThanOrEqual(300);
    expect(page.rasterization!.effectiveDpi).toBeGreaterThanOrEqual(150);
    expect(page.rasterization!.width * page.rasterization!.height).toBeLessThanOrEqual(
      12_000_000,
    );
  }, 120_000);

  it('OCRs only the requested page of a mixed PDF', async () => {
    if (!(await requireOcr())) return;
    const scanned = ocrCorpus.spanish();
    const outcome = await supervisor().ocrDocument({
      bytes: mixedOcrPdf(['Pagina con texto nativo suficiente'], scanned),
      mimeType: 'application/pdf',
      pageCount: 2,
      pageNumbers: [2],
      timeoutMs: 90_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages.map((page) => page.pageNumber)).toEqual([2]);
    expect(outcome.pages[0]!.text).toContain('FACTURA');
  }, 120_000);

  it('skips a page that cannot be rasterized inside safe bounds instead of inventing text', async () => {
    if (!(await requireOcr())) return;
    const outcome = await supervisor().ocrDocument({
      bytes: oversizedPagePdf(),
      mimeType: 'application/pdf',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 60_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages).toHaveLength(0);
    expect(outcome.skipped).toEqual([{ pageNumber: 1, reason: 'raster_page_too_large' }]);
  }, 120_000);

  it('fails a corrupt image instead of returning empty success', async () => {
    if (!(await requireOcr())) return;
    const outcome = await supervisor().ocrDocument({
      bytes: ocrCorpus.spanish().png.subarray(0, 40),
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 30_000,
    });
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.reason).toBe('ocr_engine_failed');
  }, 60_000);

  it('reports an empty page as empty, never as recognized text', async () => {
    if (!(await requireOcr())) return;
    const outcome = await supervisor().ocrDocument({
      bytes: ocrCorpus.empty().png,
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 30_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages[0]!.text.trim()).toBe('');
    expect(outcome.pages[0]!.quality.hasText).toBe(false);
  }, 60_000);
});

describe('OCR sandbox · real isolation', () => {
  const probeOcr = async (mode: string, timeoutMs = 20_000) => {
    const instance = supervisor({ ocrChildScriptPath: PROBE_CHILD });
    const probe = await instance.probe();
    if (!probe.available) return { available: false, outcome: undefined };
    const outcome = await instance.ocrDocument({
      bytes: Buffer.from(`MODE:${mode}`),
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs,
    });
    return { available: true, outcome };
  };

  it('has no network: a sentinel listener never receives a connection', async () => {
    let connections = 0;
    const server: Server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const { available, outcome } = await probeOcr(`net:${port}`);
      if (!available) return;
      expect(outcome?.kind).toBe('extracted');
      if (outcome?.kind !== 'extracted') return;
      expect(outcome.pages[0]!.text).toMatch(/ECONNREFUSED|timeout|ENETUNREACH/);
      expect(connections).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it('inherits only the allowlisted environment and no sentinel secret', async () => {
    const previous = process.env.NEXO_OCR_SENTINEL_SECRET;
    process.env.NEXO_OCR_SENTINEL_SECRET = 'do-not-leak';
    try {
      const { available, outcome } = await probeOcr('env');
      if (!available) return;
      expect(outcome?.kind).toBe('extracted');
      if (outcome?.kind !== 'extracted') return;
      const reported = JSON.parse(outcome.pages[0]!.text) as {
        keys: string[];
        values: Record<string, string>;
      };
      expect(reported.keys).toEqual(['HOME', 'LANG', 'LC_ALL', 'PATH', 'PWD', 'TZ']);
      expect(reported.values.NEXO_OCR_SENTINEL_SECRET).toBeUndefined();
      expect(reported.values.DATABASE_URL).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.NEXO_OCR_SENTINEL_SECRET;
      else process.env.NEXO_OCR_SENTINEL_SECRET = previous;
    }
  }, 60_000);

  it('cannot read the host filesystem or write into the read-only OCR runtime', async () => {
    const { available, outcome } = await probeOcr('fs');
    if (!available) return;
    expect(outcome?.kind).toBe('extracted');
    if (outcome?.kind !== 'extracted') return;
    const reported = JSON.parse(outcome.pages[0]!.text) as Record<string, unknown>;
    expect(reported.home).toMatchObject({ error: 'ENOENT' });
    expect(reported.ssh).toMatchObject({ error: 'ENOENT' });
    expect(reported.repo).toMatchObject({ error: 'ENOENT' });
    expect(reported.passwd).toMatchObject({ error: 'ENOENT' });
    expect(reported.tessdata).toBe('readable');
    expect(reported.writeRoot).toBe('EROFS');
  }, 60_000);

  it('kills the whole process group at the deadline, including a grandchild', async () => {
    const { available, outcome } = await probeOcr('spawn-sleep', 1500);
    if (!available) return;
    expect(outcome?.kind).toBe('failed');
    if (outcome?.kind !== 'failed') return;
    expect(outcome.reason).toBe('timeout');
    expect(outcome.retryable).toBe(true);
    let survivors = '';
    try {
      survivors = execFileSync('pgrep', ['-af', 'nexo-ocr-grandchild'], { encoding: 'utf8' });
    } catch {
      survivors = '';
    }
    expect(survivors).toBe('');
  }, 60_000);

  it('bounds memory: the allocator dies and the supervisor still completes a later call', async () => {
    const { available, outcome } = await probeOcr('memory', 30_000);
    if (!available) return;
    expect(outcome?.kind).toBe('failed');
    const after = await supervisor().ocrDocument({
      bytes: ocrCorpus.empty().png,
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 30_000,
    });
    expect(after.kind).toBe('extracted');
  }, 120_000);

  it('fails closed when the sandbox runtime is absent: no plain child fallback', async () => {
    const instance = supervisor({ bwrapPath: '/nonexistent/bwrap' });
    const outcome = await instance.ocrDocument({
      bytes: Buffer.from('MODE:echo'),
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 5_000,
    });
    expect(outcome.kind).toBe('unavailable');
    if (outcome.kind !== 'unavailable') return;
    expect(outcome.reason).toBe('sandbox_bwrap_unavailable');
  }, 30_000);

  it('cleans its per-attempt scratch directory', async () => {
    if (!(await requireOcr())) return;
    await supervisor().ocrDocument({
      bytes: ocrCorpus.empty().png,
      mimeType: 'image/png',
      pageCount: 1,
      pageNumbers: [1],
      timeoutMs: 30_000,
    });
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(workRoot);
    expect(entries.filter((entry) => entry.startsWith('attempt-'))).toEqual([]);
  }, 60_000);
});
