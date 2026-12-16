/**
 * Phase 2.8F.5.2 · adversarial tests for the closed OCR wire protocol.
 *
 * The parent must reject every malformed, oversized, duplicated or
 * authority-bearing frame instead of accepting a partially trusted stream.
 */
import { describe, expect, it } from '@jest/globals';
import {
  OcrProtocolError,
  decodeOcrOutput,
  encodeOcrInput,
  normalizeOcrInputHeader,
  type OcrInputHeader,
  type OcrPageHeader,
} from '../../../services/documents/sandbox/document-ocr.protocol';
import {
  OCR_ENGINE_VERSION,
  TESSDATA_FAST_REVISION,
} from '../../../services/documents/sandbox/document-ocr.catalog';

const OUT_MAGIC = 'NOO1';

function frame(header: Record<string, unknown>, payload: Buffer = Buffer.alloc(0)): Buffer {
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(8);
  prefix.write(OUT_MAGIC, 0, 'latin1');
  prefix.writeUInt32BE(headerJson.length, 4);
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.length));
  return Buffer.concat([prefix, headerJson, length, payload]);
}

function pageHeader(text: string, overrides: Partial<OcrPageHeader> = {}): Record<string, unknown> {
  return {
    version: 1,
    kind: 'page',
    pageNumber: 1,
    textBytes: Buffer.byteLength(text, 'utf8'),
    engineId: 'tesseract',
    engineVersion: OCR_ENGINE_VERSION,
    languageProfile: 'spa+eng',
    traineddataRevision: TESSDATA_FAST_REVISION,
    quality: {
      charCount: text.length,
      wordCount: text.trim() ? text.trim().split(/\s+/).length : 0,
      meanConfidenceTimes100: text.trim() ? 9000 : -1,
      hasText: text.trim().length > 0,
    },
    rasterization: {
      requestedDpi: 300,
      effectiveDpi: 300,
      width: 2480,
      height: 3509,
      scalePermille: 4167,
    },
    warnings: [],
    ...overrides,
  };
}

const imageLimits = {
  pageNumbers: [1],
  maxTextBytes: 1024,
  maxFrameBytes: 1024,
  maxFrames: 2,
  expectsRasterization: false,
};

const pdfLimits = { ...imageLimits, expectsRasterization: true };

function decodePage(
  header: Record<string, unknown>,
  payload: Buffer,
  limits = pdfLimits,
): ReturnType<typeof decodeOcrOutput> {
  return decodeOcrOutput(frame(header, payload), limits);
}

const validInput: OcrInputHeader = {
  version: 1,
  mimeType: 'application/pdf',
  pageCount: 3,
  pageNumbers: [1, 3],
  languageProfile: 'spa+eng',
  dpi: 300,
  maxPixels: 12_000_000,
  maxDimension: 5000,
  maxTextBytes: 262_144,
  timeoutMs: 30_000,
  sha256: 'a'.repeat(64),
};

describe('OCR input framing', () => {
  it('encodes magic, digest and payload for a closed header', () => {
    const payload = Buffer.from('%PDF-1.7 synthetic');
    const framed = encodeOcrInput(validInput, payload);
    expect(framed.subarray(0, 4).toString('latin1')).toBe('NOX1');
    expect(framed.subarray(framed.length - payload.length).equals(payload)).toBe(true);
  });

  it('normalizes page numbers and rejects path-like or unknown languages', () => {
    expect(normalizeOcrInputHeader({ ...validInput, pageNumbers: [3, 1] }).pageNumbers).toEqual([1, 3]);
    expect(() =>
      normalizeOcrInputHeader({ ...validInput, languageProfile: '../../etc/passwd' as never }),
    ).toThrow(OcrProtocolError);
    expect(() => normalizeOcrInputHeader({ ...validInput, pageNumbers: [0] })).toThrow(
      OcrProtocolError,
    );
    expect(() => normalizeOcrInputHeader({ ...validInput, pageNumbers: [1, 1] })).toThrow(
      OcrProtocolError,
    );
    expect(() => normalizeOcrInputHeader({ ...validInput, dpi: 100 })).toThrow(OcrProtocolError);
    expect(() =>
      normalizeOcrInputHeader({ ...validInput, extra: 'authority' } as never),
    ).toThrow(OcrProtocolError);
  });
});

describe('OCR output decoding', () => {
  it('accepts a well-formed page and drops rasterization for images', () => {
    const text = 'Factura sintetica';
    const pdf = decodePage(pageHeader(text), Buffer.from(text));
    expect(pdf.pages[0]!.text).toBe(text);
    expect(pdf.pages[0]!.rasterization?.effectiveDpi).toBe(300);
    const image = decodePage(
      pageHeader(text, { rasterization: null }),
      Buffer.from(text),
      imageLimits,
    );
    expect(image.pages[0]!.rasterization).toBeNull();
  });

  it('accepts a bounded skip frame with a closed reason', () => {
    const output = decodeOcrOutput(
      frame({ version: 1, kind: 'skip', pageNumber: 1, reason: 'raster_page_too_large' }),
      pdfLimits,
    );
    expect(output.skipped).toEqual([{ pageNumber: 1, reason: 'raster_page_too_large' }]);
    expect(() =>
      decodeOcrOutput(
        frame({ version: 1, kind: 'skip', pageNumber: 1, reason: '/etc/passwd' }),
        pdfLimits,
      ),
    ).toThrow(OcrProtocolError);
  });

  const adversarial: Array<[string, () => unknown]> = [
    ['wrong magic', () => Buffer.concat([Buffer.from('XXXX'), frame(pageHeader('x'), Buffer.from('x'))])],
    ['truncated', () => frame(pageHeader('abc'), Buffer.from('abc')).subarray(0, 10)],
    ['version', () => frame({ ...pageHeader('x'), version: 2 }, Buffer.from('x'))],
    ['engine version', () => frame({ ...pageHeader('x'), engineVersion: '4.0.0' }, Buffer.from('x'))],
    ['language', () => frame({ ...pageHeader('x'), languageProfile: '../spa' }, Buffer.from('x'))],
    ['traineddata', () => frame({ ...pageHeader('x'), traineddataRevision: 'b'.repeat(40) }, Buffer.from('x'))],
    ['text length', () => frame(pageHeader('x'), Buffer.from('different'))],
    ['non utf8', () => frame(pageHeader('x'), Buffer.from([0xff, 0xfe]))],
    ['nul', () => frame(pageHeader('a\u0000b'), Buffer.from('a\u0000b'))],
    ['duplicate page', () => Buffer.concat([frame(pageHeader('a'), Buffer.from('a')), frame(pageHeader('b'), Buffer.from('b'))])],
    ['unrequested page', () => frame({ ...pageHeader('a'), pageNumber: 2 }, Buffer.from('a'))],
    ['quality charCount', () => frame({ ...pageHeader('abc'), quality: { charCount: 2, wordCount: 1, meanConfidenceTimes100: 9000, hasText: true } }, Buffer.from('abc'))],
    ['quality hasText', () => frame({ ...pageHeader(' '), quality: { charCount: 1, wordCount: 0, meanConfidenceTimes100: -1, hasText: true } }, Buffer.from(' '))],
    ['quality confidence', () => frame({ ...pageHeader('a'), quality: { charCount: 1, wordCount: 1, meanConfidenceTimes100: 20_000, hasText: true } }, Buffer.from('a'))],
    ['rasterization missing for PDF', () => frame({ ...pageHeader('a'), rasterization: null }, Buffer.from('a'))],
    ['rasterization pixels', () => frame({ ...pageHeader('a'), rasterization: { requestedDpi: 300, effectiveDpi: 300, width: 5000, height: 5000, scalePermille: 4167 } }, Buffer.from('a'))],
    ['rasterization dpi', () => frame({ ...pageHeader('a'), rasterization: { requestedDpi: 300, effectiveDpi: 900, width: 100, height: 100, scalePermille: 4167 } }, Buffer.from('a'))],
    ['warnings', () => frame({ ...pageHeader('a'), warnings: ['../etc'] }, Buffer.from('a'))],
    ['authority key', () => frame({ ...pageHeader('a'), tenantId: 't' }, Buffer.from('a'))],
    ['error payload', () => frame({ version: 1, kind: 'error', code: 'ocr_engine_failed' }, Buffer.from('x'))],
    ['page after error', () => Buffer.concat([frame({ version: 1, kind: 'error', code: 'ocr_engine_failed' }), frame(pageHeader('a'), Buffer.from('a'))])],
    ['two errors', () => Buffer.concat([frame({ version: 1, kind: 'error', code: 'ocr_engine_failed' }), frame({ version: 1, kind: 'error', code: 'ocr_engine_failed' })])],
  ];

  it.each(adversarial)('rejects %s', (_label, build) => {
    expect(() => decodeOcrOutput(build() as Buffer, pdfLimits)).toThrow(OcrProtocolError);
  });

  it('rejects rasterization evidence for an image input', () => {
    expect(() => decodeOcrOutput(frame(pageHeader('a'), Buffer.from('a')), imageLimits)).toThrow(
      OcrProtocolError,
    );
  });

  it('rejects text over the per-frame and total caps', () => {
    const text = 'x'.repeat(1100);
    expect(() =>
      decodeOcrOutput(frame(pageHeader(text), Buffer.from(text)), { ...pdfLimits, maxFrameBytes: 1024 }),
    ).toThrow(OcrProtocolError);
    const first = 'y'.repeat(600);
    const second = 'z'.repeat(600);
    const twoPages = Buffer.concat([
      frame({ ...pageHeader(first), pageNumber: 1 }, Buffer.from(first)),
      frame({ ...pageHeader(second), pageNumber: 2 }, Buffer.from(second)),
    ]);
    expect(() =>
      decodeOcrOutput(twoPages, {
        ...pdfLimits,
        pageNumbers: [1, 2],
        maxTextBytes: 1024,
        maxFrameBytes: 1024,
        maxFrames: 3,
      }),
    ).toThrow(OcrProtocolError);
  });
});
