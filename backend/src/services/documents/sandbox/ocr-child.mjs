/**
 * Phase 2.8F.5.2 · isolated local OCR child.
 *
 * Runs only inside the Bubblewrap sandbox created by the supervisor. It reads a
 * bounded framed input, rasterizes requested PDF pages with the pinned PDF.js
 * and the authorized canvas, runs the pinned local Tesseract engine, and writes
 * one bounded text frame per page. Intermediate images never leave the sandbox.
 *
 * It never sees a tenant, credential, URL, storage key or database, and it never
 * fetches a resource, executes document script, follows a link or downloads a
 * model. Language profiles, engine path and arguments are server-owned
 * constants, not document input.
 *
 * Plain ESM on purpose: it is a separate process, never imported by the backend.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const PROTOCOL_VERSION = 1;
const INPUT_MAGIC = 'NOX1';
const OUTPUT_MAGIC = 'NOO1';
const ENGINE_ID = 'tesseract';
const ENGINE_VERSION = '5.5.0';
const TESSDATA_REVISION = '87416418657359cb625c412a48b6e1d6d41c29bd';
const PSM = 3;
const MAX_HEADER_BYTES = 8192;
const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_PDF_INPUT_BYTES = 10 * 1024 * 1024;
const MAX_TSV_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const MIN_DPI = 150;
const MAX_DPI = 300;

const LANGUAGE_PROFILES = Object.freeze({ spa: 'spa', eng: 'eng', 'spa+eng': 'spa+eng' });

const TESSERACT = '/runtime/ocr/bin/tesseract';
const TESSERACT_ENV = Object.freeze({
  LANG: 'C',
  LC_ALL: 'C',
  PATH: '/usr/bin:/bin',
  HOME: '/tmp',
  LD_LIBRARY_PATH: '/runtime/ocr/lib',
  TESSDATA_PREFIX: '/runtime/ocr/share/tessdata',
});

class ChildError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function writeFrame(header, payload) {
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(8);
  prefix.write(OUTPUT_MAGIC, 0, 'latin1');
  prefix.writeUInt32BE(headerJson.length, 4);
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.length));
  process.stdout.write(Buffer.concat([prefix, headerJson, length, payload]));
}

function writeError(code) {
  writeFrame({ version: PROTOCOL_VERSION, kind: 'error', code }, Buffer.alloc(0));
}

async function readStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > MAX_INPUT_BYTES + MAX_HEADER_BYTES + 64) throw new ChildError('input_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseInput(buffer) {
  if (buffer.length < 4 || buffer.subarray(0, 4).toString('latin1') !== INPUT_MAGIC) {
    throw new ChildError('input_magic_invalid');
  }
  if (buffer.length < 4 + 4 + 8) throw new ChildError('input_truncated');
  const headerLength = buffer.readUInt32BE(4);
  if (headerLength === 0 || headerLength > MAX_HEADER_BYTES) throw new ChildError('input_header_invalid');
  if (buffer.length < 4 + 4 + headerLength + 8) throw new ChildError('input_truncated');
  let header;
  try {
    header = JSON.parse(buffer.subarray(8, 8 + headerLength).toString('utf8'));
  } catch {
    throw new ChildError('input_header_not_json');
  }
  const payloadLength = Number(buffer.readBigUInt64BE(8 + headerLength));
  const payloadStart = 8 + headerLength + 8;
  if (
    !Number.isSafeInteger(payloadLength) ||
    payloadLength <= 0 ||
    buffer.length !== payloadStart + payloadLength
  ) {
    throw new ChildError('input_payload_length_invalid');
  }
  if (header?.version !== PROTOCOL_VERSION) throw new ChildError('input_version_unsupported');
  const mime = header?.mimeType;
  if (!['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
    throw new ChildError('input_mime_invalid');
  }
  if (!Number.isInteger(header?.pageCount) || header.pageCount < 1) {
    throw new ChildError('input_page_count_invalid');
  }
  if (
    !Array.isArray(header?.pageNumbers) ||
    header.pageNumbers.length < 1 ||
    header.pageNumbers.some(
      (page) => !Number.isInteger(page) || page < 1 || page > header.pageCount,
    )
  ) {
    throw new ChildError('input_page_numbers_invalid');
  }
  if (!Object.prototype.hasOwnProperty.call(LANGUAGE_PROFILES, header?.languageProfile)) {
    throw new ChildError('input_language_invalid');
  }
  if (!Number.isInteger(header?.dpi) || header.dpi < MIN_DPI || header.dpi > MAX_DPI) {
    throw new ChildError('input_dpi_invalid');
  }
  if (!Number.isInteger(header?.maxPixels) || header.maxPixels < 1) {
    throw new ChildError('input_pixel_limit_invalid');
  }
  if (!Number.isInteger(header?.maxDimension) || header.maxDimension < 1) {
    throw new ChildError('input_dimension_limit_invalid');
  }
  if (!Number.isInteger(header?.maxTextBytes) || header.maxTextBytes < 1) {
    throw new ChildError('input_text_limit_invalid');
  }
  if (typeof header?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(header.sha256)) {
    throw new ChildError('input_digest_invalid');
  }
  const payload = buffer.subarray(payloadStart);
  const maxBytes = mime === 'application/pdf' ? MAX_PDF_INPUT_BYTES : MAX_INPUT_BYTES;
  if (payload.length > maxBytes) throw new ChildError('input_too_large');
  const digest = createHash('sha256').update(payload).digest('hex');
  if (digest !== header.sha256) throw new ChildError('input_digest_mismatch');
  return { header, payload };
}

function imageMagicMatches(bytes, mime) {
  if (mime === 'image/png') {
    return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/webp') {
    return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  return false;
}

function runTesseract(image, header, dpi) {
  return new Promise((resolve, reject) => {
    const args = ['stdin', 'stdout', '-l', LANGUAGE_PROFILES[header.languageProfile], '--psm', String(PSM)];
    if (dpi) args.push('--dpi', String(dpi));
    args.push('tsv');
    const child = spawn(TESSERACT, args, {
      env: TESSERACT_ENV,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const stdout = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow = false;
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_TSV_BYTES) {
        overflow = true;
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      stderrBytes += Math.min(chunk.length, MAX_STDERR_BYTES - stderrBytes);
    });
    child.on('error', () => reject(new ChildError('ocr_engine_unavailable')));
    child.stdin.on('error', () => undefined);
    child.stdin.end(image);
    child.on('close', (code) => {
      if (overflow) return reject(new ChildError('ocr_engine_output_limit'));
      if (code !== 0) return reject(new ChildError('ocr_engine_failed'));
      resolve(Buffer.concat(stdout));
    });
  });
}

const TSV_COLUMNS = [
  'level', 'page_num', 'block_num', 'par_num', 'line_num', 'word_num',
  'left', 'top', 'width', 'height', 'conf', 'text',
];

/**
 * Validates Tesseract TSV and reconstructs only what the contract needs: text
 * in reading order plus bounded aggregate quality. Boxes and rows are dropped.
 */
function parseTsv(tsv, maxTextBytes) {
  const lines = tsv.toString('utf8').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) throw new ChildError('ocr_tsv_empty');
  const header = lines[0].split('\t');
  if (header.length !== TSV_COLUMNS.length || header.some((value, index) => value !== TSV_COLUMNS[index])) {
    throw new ChildError('ocr_tsv_header_invalid');
  }
  let text = '';
  let textBytes = 0;
  let wordCount = 0;
  let confidenceSum = 0;
  let confidenceWords = 0;
  let lastLineKey = null;
  let lastBlockKey = null;
  for (let index = 1; index < lines.length; index += 1) {
    const parts = lines[index].split('\t');
    if (parts.length !== 12) throw new ChildError('ocr_tsv_row_invalid');
    const level = Number(parts[0]);
    const pageNum = Number(parts[1]);
    const block = Number(parts[2]);
    const par = Number(parts[3]);
    const line = Number(parts[4]);
    const word = Number(parts[5]);
    const left = Number(parts[6]);
    const top = Number(parts[7]);
    const width = Number(parts[8]);
    const height = Number(parts[9]);
    const conf = Number(parts[10]);
    const value = parts[11];
    if (
      !Number.isInteger(level) || level < 1 || level > 5 ||
      !Number.isInteger(pageNum) || pageNum < 1 ||
      !Number.isInteger(block) || block < 0 ||
      !Number.isInteger(par) || par < 0 ||
      !Number.isInteger(line) || line < 0 ||
      !Number.isInteger(word) || word < 0 ||
      !Number.isFinite(left) || left < 0 || !Number.isFinite(top) || top < 0 ||
      !Number.isFinite(width) || width < 0 || !Number.isFinite(height) || height < 0 ||
      !Number.isFinite(conf) || conf < -1 || conf > 100
    ) {
      throw new ChildError('ocr_tsv_row_invalid');
    }
    if (level !== 5) continue;
    if (pageNum !== 1) throw new ChildError('ocr_tsv_page_invalid');
    if (word < 1) throw new ChildError('ocr_tsv_word_invalid');
    if (value.length === 0) continue;
    const lineKey = `${block}:${par}:${line}`;
    const blockKey = `${block}:${par}`;
    let separator = '';
    if (lastLineKey !== null && lineKey !== lastLineKey) {
      separator = blockKey !== lastBlockKey ? '\n\n' : '\n';
    } else if (text.length > 0 && !/\s$/.test(text)) {
      separator = ' ';
    }
    text += separator + value;
    textBytes += Buffer.byteLength(separator + value, 'utf8');
    lastLineKey = lineKey;
    lastBlockKey = blockKey;
    wordCount += 1;
    if (conf >= 0) {
      confidenceSum += conf;
      confidenceWords += 1;
    }
    if (textBytes > maxTextBytes) throw new ChildError('output_text_limit_exceeded');
  }
  // Tesseract TSV may contain C0 controls in the text column; keep them out of
  // the result exactly like the document normalizer does.
  text = Array.from(text)
    .filter((char) => {
      const code = char.codePointAt(0);
      return code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f);
    })
    .join('')
    .replace(/\t/g, ' ');
  return {
    text,
    wordCount,
    meanConfidenceTimes100: confidenceWords === 0 ? -1 : Math.round((confidenceSum / confidenceWords) * 100),
  };
}

async function loadPdfjs() {
  try {
    return await import('/runtime/pdfjs/legacy/build/pdf.mjs');
  } catch {
    throw new ChildError('parser_unavailable');
  }
}

async function loadCanvas() {
  try {
    return await import('/runtime/canvas/index.js');
  } catch {
    throw new ChildError('rasterizer_unavailable');
  }
}

/** Chooses the largest scale within the requested DPI that respects the caps. */
function boundedViewport(page, requestedDpi, maxPixels, maxDimension) {
  const base = page.getViewport({ scale: 1 });
  const idealScale = requestedDpi / 72;
  let scale = idealScale;
  const fits = () => {
    const width = Math.ceil(base.width * scale);
    const height = Math.ceil(base.height * scale);
    return width <= maxDimension && height <= maxDimension && width * height <= maxPixels;
  };
  if (!fits()) {
    const widthAtIdeal = base.width * idealScale;
    const heightAtIdeal = base.height * idealScale;
    const shrink = Math.min(
      maxDimension / widthAtIdeal,
      maxDimension / heightAtIdeal,
      Math.sqrt(maxPixels / (widthAtIdeal * heightAtIdeal)),
    );
    scale = idealScale * Math.min(1, shrink);
  }
  const effectiveDpi = Math.floor(scale * 72);
  if (effectiveDpi < MIN_DPI) throw new ChildError('raster_page_too_large');
  const viewport = page.getViewport({ scale });
  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);
  if (width < 1 || height < 1 || width > maxDimension || height > maxDimension || width * height > maxPixels) {
    throw new ChildError('raster_page_too_large');
  }
  return { viewport, width, height, effectiveDpi, scale };
}

async function renderPdfPages(header, payload, emitPage) {
  const pdfjs = await loadPdfjs();
  const { createCanvas } = await loadCanvas();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(payload),
    isEvalSupported: false,
    stopAtErrors: true,
    disableStream: true,
    disableAutoFetch: true,
    disableRange: true,
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    fontExtraProperties: false,
    isOffscreenCanvasSupported: false,
    // Rendering a full page legitimately decodes page-sized images. The text
    // stage keeps the stricter 1 MP cap; here the bound is the document image
    // pixel cap, and the output frame cap still bounds what leaves the sandbox.
    maxImageSize: 20_000_000,
    verbosity: 0,
    onPassword: () => {
      throw new ChildError('pdf_encrypted');
    },
  });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    if (error instanceof ChildError) throw error;
    if (error?.name === 'PasswordException') throw new ChildError('pdf_encrypted');
    if (error?.name === 'InvalidPDFException') throw new ChildError('pdf_invalid');
    throw new ChildError('pdf_parse_failed');
  }
  try {
    if (doc.numPages !== header.pageCount) throw new ChildError('pdf_page_count_mismatch');
    for (const pageNumber of header.pageNumbers) {
      let page;
      try {
        page = await doc.getPage(pageNumber);
        let bounded;
        try {
          bounded = boundedViewport(page, header.dpi, header.maxPixels, header.maxDimension);
        } catch (error) {
          if (error instanceof ChildError) {
            writeFrame(
              { version: PROTOCOL_VERSION, kind: 'skip', pageNumber, reason: error.code },
              Buffer.alloc(0),
            );
            continue;
          }
          throw error;
        }
        const canvas = createCanvas(bounded.width, bounded.height);
        try {
          const context = canvas.getContext('2d');
          await page.render({ canvasContext: context, viewport: bounded.viewport, canvas }).promise;
          const png = canvas.toBuffer('image/png');
          if (png.length > 8 * 1024 * 1024) throw new ChildError('raster_output_too_large');
          await emitPage(pageNumber, png, {
            requestedDpi: header.dpi,
            effectiveDpi: bounded.effectiveDpi,
            width: bounded.width,
            height: bounded.height,
            scalePermille: Math.round(bounded.viewport.scale * 1000),
          });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      } finally {
        page?.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

async function emitOcrPage(header, pageNumber, image, rasterization) {
  const tsv = await runTesseract(image, header, rasterization?.effectiveDpi);
  const parsed = parseTsv(tsv, header.maxTextBytes);
  const textBuffer = Buffer.from(parsed.text, 'utf8');
  writeFrame(
    {
      version: PROTOCOL_VERSION,
      kind: 'page',
      pageNumber,
      textBytes: textBuffer.length,
      engineId: ENGINE_ID,
      engineVersion: ENGINE_VERSION,
      languageProfile: header.languageProfile,
      traineddataRevision: TESSDATA_REVISION,
      quality: {
        charCount: parsed.text.length,
        wordCount: parsed.wordCount,
        meanConfidenceTimes100: parsed.meanConfidenceTimes100,
        hasText: parsed.text.trim().length > 0,
      },
      rasterization: rasterization ?? null,
      warnings: parsed.text.trim().length === 0 ? ['ocr_no_text'] : [],
    },
    textBuffer,
  );
}

async function main() {
  const raw = await readStdin();
  const { header, payload } = parseInput(raw);

  if (header.mimeType === 'application/pdf') {
    await renderPdfPages(header, payload, (pageNumber, png, rasterization) =>
      emitOcrPage(header, pageNumber, png, rasterization),
    );
    return;
  }

  if (!imageMagicMatches(payload, header.mimeType)) throw new ChildError('input_mime_invalid');
  await emitOcrPage(header, 1, payload, null);
}

try {
  await main();
} catch (error) {
  const code = error instanceof ChildError ? error.code : 'ocr_child_failure';
  writeError(code);
  process.exitCode = 1;
}
