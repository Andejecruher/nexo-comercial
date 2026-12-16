/**
 * Phase 2.8F.5.2 · OCR quality on the synthetic corpus.
 *
 * Metrics are computed against the independent ground truth drawn by the
 * fixture generator. Thresholds were predeclared in AI_OCR_SYNTHETIC_CORPUS_REPORT.md
 * before the final measurement:
 *  - clean 300-DPI Spanish/English pages: CER <= 0.10 and WER <= 0.20;
 *  - degraded pages (noise, rotation, low contrast, tiny text, low resolution,
 *    complex layout): containment only, never an accuracy claim.
 *
 * Synthetic quality is not evidence of accuracy on real insurance documents.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentSandboxSupervisor } from '../../../services/documents/sandbox/document-sandbox.supervisor';
import {
  imageOnlyPdf,
  lowResolutionPdf,
  ocrCorpus,
  type TextImage,
} from '../../fixtures/synthetic-ocr-corpus';

let workRoot: string;
let available = false;

beforeAll(async () => {
  workRoot = await mkdtemp(join(tmpdir(), 'ocr-corpus-'));
  const probe = await new DocumentSandboxSupervisor({ workRoot }).probe();
  available = probe.available && probe.ocrAvailable;
});

afterAll(async () => {
  await rm(workRoot, { recursive: true, force: true });
});

function supervisor(): DocumentSandboxSupervisor {
  return new DocumentSandboxSupervisor({ workRoot });
}

/** Comparison normalization: NFC, lowercase, collapsed whitespace. Accents,
 * digits and punctuation are preserved on purpose. */
function compareNormalize(value: string): string {
  return value.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function levenshtein(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[right.length]!;
}

function characterErrorRate(truth: string, hypothesis: string): number {
  const expected = compareNormalize(truth);
  const actual = compareNormalize(hypothesis);
  if (expected.length === 0) return actual.length === 0 ? 0 : 1;
  return levenshtein(expected, actual) / Array.from(expected).length;
}

function wordErrorRate(truth: string, hypothesis: string): number {
  const expected = compareNormalize(truth).split(' ').filter(Boolean);
  const actual = compareNormalize(hypothesis).split(' ').filter(Boolean);
  if (expected.length === 0) return actual.length === 0 ? 0 : 1;
  let previous = Array.from({ length: actual.length + 1 }, (_, index) => index);
  for (let i = 1; i <= expected.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= actual.length; j += 1) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (expected[i - 1] === actual[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[actual.length]! / expected.length;
}

async function ocrImage(image: TextImage): Promise<{ text: string; warnings: string[] } | undefined> {
  const outcome = await supervisor().ocrDocument({
    bytes: image.png,
    mimeType: 'image/png',
    pageCount: 1,
    pageNumbers: [1],
    timeoutMs: 90_000,
  });
  if (outcome.kind !== 'extracted') return undefined;
  const page = outcome.pages[0]!;
  return { text: page.text, warnings: page.warnings };
}

describe('OCR quality on clean synthetic pages (predeclared thresholds)', () => {
  it('Spanish page: CER <= 0.10, WER <= 0.20, amount and date recognized', async () => {
    if (!available) return;
    const image = ocrCorpus.spanish();
    const result = await ocrImage(image);
    expect(result).toBeDefined();
    if (!result) return;
    const cer = characterErrorRate(image.truth, result.text);
    const wer = wordErrorRate(image.truth, result.text);
    console.log(`clean-es CER=${cer.toFixed(4)} WER=${wer.toFixed(4)}`);
    expect(cer).toBeLessThanOrEqual(0.1);
    expect(wer).toBeLessThanOrEqual(0.2);
    expect(result.text).toContain('1.210,00');
    expect(result.text).toContain('15/12/2026');
  }, 120_000);

  it('English page: CER <= 0.10, WER <= 0.20, policy id and premium recognized', async () => {
    if (!available) return;
    const image = ocrCorpus.english();
    const result = await ocrImage(image);
    expect(result).toBeDefined();
    if (!result) return;
    const cer = characterErrorRate(image.truth, result.text);
    const wer = wordErrorRate(image.truth, result.text);
    console.log(`clean-en CER=${cer.toFixed(4)} WER=${wer.toFixed(4)}`);
    expect(cer).toBeLessThanOrEqual(0.1);
    expect(wer).toBeLessThanOrEqual(0.2);
    expect(result.text).toContain('POL-2026-000123');
    expect(result.text).toContain('1,250.00');
  }, 120_000);
});

describe('OCR containment on degraded synthetic pages (no accuracy claim)', () => {
  const degraded: Array<[string, () => TextImage | Buffer, 'image' | 'pdf']> = [
    ['table', () => ocrCorpus.table(), 'image'],
    ['columns', () => ocrCorpus.columns(), 'image'],
    ['noise', () => ocrCorpus.noisy(), 'image'],
    ['low contrast', () => ocrCorpus.lowContrast(), 'image'],
    ['rotation', () => ocrCorpus.rotated(), 'image'],
    ['small text', () => ocrCorpus.smallText(), 'image'],
    ['hostile instructions', () => ocrCorpus.hostile(), 'image'],
    ['low resolution pdf', () => lowResolutionPdf(), 'pdf'],
  ];

  it.each(degraded)('%s: bounded, honest and never a fabricated success', async (label, build, kind) => {
    if (!available) return;
    const input = build();
    const outcome =
      kind === 'image'
        ? await supervisor().ocrDocument({
            bytes: (input as TextImage).png,
            mimeType: 'image/png',
            pageCount: 1,
            pageNumbers: [1],
            timeoutMs: 90_000,
          })
        : await supervisor().ocrDocument({
            bytes: input as Buffer,
            mimeType: 'application/pdf',
            pageCount: 1,
            pageNumbers: [1],
            timeoutMs: 90_000,
          });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    const page = outcome.pages[0]!;
    expect(page.text.length).toBeLessThanOrEqual(256 * 1024);
    expect(page.quality.hasText).toBe(page.text.trim().length > 0);
    if (!page.quality.hasText) {
      expect(page.warnings).toContain('ocr_no_text');
    }
    const truth = kind === 'image' ? (input as TextImage).truth : 'Texto de baja resolucion Segunda linea borrosa';
    console.log(
      `${label} CER=${characterErrorRate(truth, page.text).toFixed(4)} chars=${page.text.length} conf=${page.quality.meanConfidenceTimes100}`,
    );
  }, 120_000);
});
