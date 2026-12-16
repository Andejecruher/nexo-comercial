/**
 * Phase 2.8F.5.1 · closed wire protocol between the trusted supervisor and the
 * isolated PDF parser child.
 *
 * The child receives bytes, caps and a digest only. It never receives a tenant,
 * user, role, permission, storage key, lease, attempt token or correlation id,
 * and its output never carries authority fields: the parent owns the job.
 */

export const SANDBOX_PROTOCOL_VERSION = 1;
export const SANDBOX_INPUT_MAGIC = 'NDX1';
export const SANDBOX_OUTPUT_MAGIC = 'NDO1';
export const SANDBOX_EXTRACTOR_ID = 'pdfjs';
export const SANDBOX_EXTRACTOR_VERSION = '6.5.438';

export interface SandboxInputHeader {
  version: typeof SANDBOX_PROTOCOL_VERSION;
  mimeType: 'application/pdf';
  pageCount: number;
  maxPages: number;
  maxTextBytes: number;
  timeoutMs: number;
  sha256: string;
}

export interface SandboxPageHeader {
  version: typeof SANDBOX_PROTOCOL_VERSION;
  kind: 'page';
  pageNumber: number;
  textBytes: number;
  extractorId: string;
  extractorVersion: string;
  warnings: string[];
  quality: { charCount: number; itemCount: number; hasText: boolean };
}

export interface SandboxErrorHeader {
  version: typeof SANDBOX_PROTOCOL_VERSION;
  kind: 'error';
  code: string;
}

export type SandboxOutputHeader = SandboxPageHeader | SandboxErrorHeader;

export interface SandboxDecodedPage {
  pageNumber: number;
  text: string;
  warnings: string[];
  quality: { charCount: number; itemCount: number; hasText: boolean };
}

export interface SandboxDecodedOutput {
  pages: SandboxDecodedPage[];
  errorCode?: string;
}

export interface SandboxOutputLimits {
  pageCount: number;
  maxTextBytes: number;
  maxFrameBytes: number;
  maxFrames: number;
}

const ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const WARNING_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const QUALITY_KEYS = new Set(['charCount', 'itemCount', 'hasText']);

/** Authority-like keys the child may never declare. */
const FORBIDDEN_KEYS = new Set([
  'tenantid',
  'userid',
  'principalid',
  'providerid',
  'operation',
  'credential',
  'budget',
  'reservationid',
  'attempttoken',
  'leaseowner',
  'url',
  'path',
  'storagekey',
]);

export class SandboxProtocolError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'SandboxProtocolError';
  }
}

export function encodeSandboxInput(header: SandboxInputHeader, payload: Buffer): Buffer {
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(8);
  prefix.write(SANDBOX_INPUT_MAGIC, 0, 'latin1');
  prefix.writeUInt32BE(headerJson.length, 4);
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.length));
  return Buffer.concat([prefix, headerJson, length, payload]);
}

function closedKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(value);
  if (keys.length !== allowed.size) return false;
  return keys.every((key) => allowed.has(key) && !FORBIDDEN_KEYS.has(key.toLowerCase()));
}

/**
 * Parses the child's stdout. Any malformed frame rejects the whole output: a
 * partially trusted stream never becomes a partial result.
 */
export function decodeSandboxOutput(
  buffer: Buffer,
  limits: SandboxOutputLimits,
): SandboxDecodedOutput {
  let offset = 0;
  const pages: SandboxDecodedPage[] = [];
  const seenPages = new Set<number>();
  let totalTextBytes = 0;
  let frames = 0;
  let errorCode: string | undefined;

  while (offset < buffer.length) {
    frames += 1;
    if (frames > limits.maxFrames) throw new SandboxProtocolError('sandbox_output_frame_limit');
    if (buffer.length - offset < 4) throw new SandboxProtocolError('sandbox_output_truncated');
    if (buffer.subarray(offset, offset + 4).toString('latin1') !== SANDBOX_OUTPUT_MAGIC) {
      throw new SandboxProtocolError('sandbox_output_frame_magic_invalid');
    }
    offset += 4;
    if (buffer.length - offset < 4) throw new SandboxProtocolError('sandbox_output_truncated');
    const headerLength = buffer.readUInt32BE(offset);
    offset += 4;
    if (headerLength === 0 || headerLength > 8192) {
      throw new SandboxProtocolError('sandbox_output_header_invalid');
    }
    if (buffer.length - offset < headerLength + 8) {
      throw new SandboxProtocolError('sandbox_output_truncated');
    }
    let header: Record<string, unknown>;
    try {
      header = JSON.parse(buffer.subarray(offset, offset + headerLength).toString('utf8'));
    } catch {
      throw new SandboxProtocolError('sandbox_output_header_not_json');
    }
    offset += headerLength;
    const payloadLength = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
    if (!Number.isSafeInteger(payloadLength) || payloadLength < 0) {
      throw new SandboxProtocolError('sandbox_output_payload_length_invalid');
    }
    if (payloadLength > limits.maxFrameBytes) {
      throw new SandboxProtocolError('sandbox_output_frame_too_large');
    }
    if (buffer.length - offset < payloadLength) {
      throw new SandboxProtocolError('sandbox_output_truncated');
    }
    const payload = buffer.subarray(offset, offset + payloadLength);
    offset += payloadLength;

    if (header.version !== SANDBOX_PROTOCOL_VERSION) {
      throw new SandboxProtocolError('sandbox_output_version_unsupported');
    }
    if (header.kind === 'error') {
      if (errorCode !== undefined) throw new SandboxProtocolError('sandbox_output_multiple_errors');
      if (typeof header.code !== 'string' || !ERROR_CODE_PATTERN.test(header.code)) {
        throw new SandboxProtocolError('sandbox_output_error_code_invalid');
      }
      if (payloadLength !== 0) throw new SandboxProtocolError('sandbox_output_error_payload');
      errorCode = header.code;
      continue;
    }
    if (header.kind !== 'page') throw new SandboxProtocolError('sandbox_output_kind_invalid');
    if (errorCode !== undefined) throw new SandboxProtocolError('sandbox_output_page_after_error');

    const pageNumber = header.pageNumber;
    if (
      typeof pageNumber !== 'number' ||
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > limits.pageCount ||
      seenPages.has(pageNumber)
    ) {
      throw new SandboxProtocolError('sandbox_output_page_number_invalid');
    }
    seenPages.add(pageNumber);
    if (header.extractorId !== SANDBOX_EXTRACTOR_ID) {
      throw new SandboxProtocolError('sandbox_output_extractor_mismatch');
    }
    if (header.extractorVersion !== SANDBOX_EXTRACTOR_VERSION) {
      throw new SandboxProtocolError('sandbox_output_extractor_version_mismatch');
    }
    if (header.textBytes !== payloadLength) {
      throw new SandboxProtocolError('sandbox_output_text_length_mismatch');
    }
    totalTextBytes += payloadLength;
    if (totalTextBytes > limits.maxTextBytes) {
      throw new SandboxProtocolError('sandbox_output_text_limit');
    }
    const text = payload.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(payload)) {
      throw new SandboxProtocolError('sandbox_output_text_not_utf8');
    }
    if (text.includes('\u0000')) throw new SandboxProtocolError('sandbox_output_text_nul');

    const warnings = header.warnings;
    if (
      !Array.isArray(warnings) ||
      warnings.length > 8 ||
      warnings.some((entry) => typeof entry !== 'string' || !WARNING_PATTERN.test(entry))
    ) {
      throw new SandboxProtocolError('sandbox_output_warnings_invalid');
    }
    const quality = header.quality;
    if (
      typeof quality !== 'object' ||
      quality === null ||
      Array.isArray(quality) ||
      !closedKeys(quality as Record<string, unknown>, QUALITY_KEYS)
    ) {
      throw new SandboxProtocolError('sandbox_output_quality_invalid');
    }
    const typedQuality = quality as SandboxPageHeader['quality'];
    if (
      typedQuality.charCount !== text.length ||
      typeof typedQuality.itemCount !== 'number' ||
      !Number.isInteger(typedQuality.itemCount) ||
      typedQuality.itemCount < 0 ||
      typedQuality.hasText !== text.trim().length > 0
    ) {
      throw new SandboxProtocolError('sandbox_output_quality_mismatch');
    }
    pages.push({
      pageNumber,
      text,
      warnings: [...warnings],
      quality: {
        charCount: typedQuality.charCount,
        itemCount: typedQuality.itemCount,
        hasText: typedQuality.hasText,
      },
    });
  }

  return { pages, ...(errorCode ? { errorCode } : {}) };
}
