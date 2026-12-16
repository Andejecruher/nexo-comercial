/**
 * Phase 2.8F.5.1 · isolated PDF parser child.
 *
 * Runs only inside the Bubblewrap sandbox created by the supervisor. It gets
 * PDF bytes, caps and a digest over stdin; it returns one framed text payload
 * per page over stdout. It never sees a tenant, a credential, a URL, a storage
 * key or a database, and it never renders, executes document script, follows a
 * link or fetches a resource.
 *
 * This file is plain ESM on purpose: it is a separate process from the
 * CommonJS backend and is never imported by it.
 */
import { createHash } from 'node:crypto';

const PROTOCOL_VERSION = 1;
const INPUT_MAGIC = 'NDX1';
const OUTPUT_MAGIC = 'NDO1';
const EXTRACTOR_ID = 'pdfjs';
const EXTRACTOR_VERSION = '6.5.438';
const MAX_HEADER_BYTES = 8192;
const MAX_INPUT_BYTES = 10 * 1024 * 1024;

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
    if (total > MAX_INPUT_BYTES + MAX_HEADER_BYTES + 64) {
      throw new ChildError('input_too_large');
    }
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
  if (headerLength === 0 || headerLength > MAX_HEADER_BYTES) {
    throw new ChildError('input_header_invalid');
  }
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
  if (header?.mimeType !== 'application/pdf') throw new ChildError('input_mime_invalid');
  if (
    !Number.isInteger(header?.pageCount) ||
    header.pageCount < 1 ||
    !Number.isInteger(header?.maxPages) ||
    header.maxPages < 1 ||
    header.pageCount > header.maxPages
  ) {
    throw new ChildError('input_page_count_invalid');
  }
  if (!Number.isInteger(header?.maxTextBytes) || header.maxTextBytes < 1) {
    throw new ChildError('input_text_limit_invalid');
  }
  if (typeof header?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(header.sha256)) {
    throw new ChildError('input_digest_invalid');
  }
  const payload = buffer.subarray(payloadStart);
  const digest = createHash('sha256').update(payload).digest('hex');
  if (digest !== header.sha256) throw new ChildError('input_digest_mismatch');
  return { header, payload };
}

function pageText(items) {
  let text = '';
  let itemCount = 0;
  for (const item of items) {
    if (typeof item?.str !== 'string') continue;
    itemCount += 1;
    const value = item.str;
    if (value.length === 0) {
      if (item.hasEOL) text += '\n';
      continue;
    }
    const needsSeparator =
      text.length > 0 && !/\s$/.test(text) && !/^\s/.test(value) && !item.hasEOL;
    text += (needsSeparator ? ' ' : '') + value;
    if (item.hasEOL) text += '\n';
  }
  return { text, itemCount };
}

async function main() {
  const raw = await readStdin();
  const { header, payload } = parseInput(raw);

  let pdfjs;
  try {
    pdfjs = await import('/runtime/pdfjs/legacy/build/pdf.mjs');
  } catch {
    throw new ChildError('parser_unavailable');
  }

  let loadingTask;
  try {
    loadingTask = pdfjs.getDocument({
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
      maxImageSize: 1_000_000,
      verbosity: 0,
      onPassword: () => {
        throw new ChildError('pdf_encrypted');
      },
    });
  } catch {
    throw new ChildError('parser_initialization_failed');
  }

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
    if (!Number.isInteger(doc.numPages) || doc.numPages < 1) throw new ChildError('pdf_no_pages');
    if (doc.numPages > header.maxPages) throw new ChildError('pdf_page_limit_exceeded');
    if (doc.numPages > header.pageCount) throw new ChildError('pdf_page_count_mismatch');

    let totalBytes = 0;
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      let page;
      try {
        page = await doc.getPage(pageNumber);
        const content = await page.getTextContent();
        const { text, itemCount } = pageText(content.items);
        const textBytes = Buffer.byteLength(text, 'utf8');
        totalBytes += textBytes;
        if (totalBytes > header.maxTextBytes) throw new ChildError('output_text_limit_exceeded');
        writeFrame(
          {
            version: PROTOCOL_VERSION,
            kind: 'page',
            pageNumber,
            textBytes,
            extractorId: EXTRACTOR_ID,
            extractorVersion: EXTRACTOR_VERSION,
            warnings: text.trim().length === 0 ? ['page_empty'] : [],
            quality: { charCount: text.length, itemCount, hasText: text.trim().length > 0 },
          },
          Buffer.from(text, 'utf8'),
        );
      } finally {
        page?.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

try {
  await main();
} catch (error) {
  const code = error instanceof ChildError ? error.code : 'parser_failure';
  writeError(code);
  process.exitCode = 1;
}
