/**
 * Phase 2.8F.5.2 · closed wire protocol for local OCR.
 *
 * The trusted supervisor sends bounded document bytes, a closed language
 * profile id and rasterization caps. The isolated child returns per-page text
 * with bounded provenance. Images never cross the boundary back: rasterization
 * happens inside the sandbox and only text leaves it.
 *
 * The child never receives a tenant, principal, credential, storage key, lease,
 * attempt token or correlation id, and its output never carries authority
 * fields: the parent owns the job.
 */
import {
  OCR_ENGINE_ID,
  OCR_ENGINE_VERSION,
  OCR_LANGUAGE_PROFILES,
  OCR_RASTER_LIMITS,
  TESSDATA_FAST_REVISION,
  isOcrLanguageProfile,
  type OcrLanguageProfileId,
} from './document-ocr.catalog';

export const OCR_PROTOCOL_VERSION = 1;
export const OCR_INPUT_MAGIC = 'NOX1';
export const OCR_OUTPUT_MAGIC = 'NOO1';

export const OCR_SUPPORTED_MIME = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'] as const;
export type OcrMimeType = (typeof OCR_SUPPORTED_MIME)[number];

export interface OcrInputHeader {
  version: typeof OCR_PROTOCOL_VERSION;
  mimeType: OcrMimeType;
  pageCount: number;
  pageNumbers: number[];
  languageProfile: OcrLanguageProfileId;
  dpi: number;
  maxPixels: number;
  maxDimension: number;
  maxTextBytes: number;
  timeoutMs: number;
  sha256: string;
}

export interface OcrRasterizationEvidence {
  requestedDpi: number;
  effectiveDpi: number;
  width: number;
  height: number;
  scalePermille: number;
}

export interface OcrPageQuality {
  charCount: number;
  wordCount: number;
  /** Mean Tesseract word confidence × 100 (integer 0..10000); -1 without words. */
  meanConfidenceTimes100: number;
  hasText: boolean;
}

export interface OcrPageHeader {
  version: typeof OCR_PROTOCOL_VERSION;
  kind: 'page';
  pageNumber: number;
  textBytes: number;
  engineId: typeof OCR_ENGINE_ID;
  engineVersion: typeof OCR_ENGINE_VERSION;
  languageProfile: OcrLanguageProfileId;
  traineddataRevision: string;
  quality: OcrPageQuality;
  rasterization: OcrRasterizationEvidence | null;
  warnings: string[];
}

export interface OcrSkipHeader {
  version: typeof OCR_PROTOCOL_VERSION;
  kind: 'skip';
  pageNumber: number;
  reason: OcrSkipReason;
}

export type OcrSkipReason = 'raster_page_too_large';

export const OCR_SKIP_REASONS: readonly OcrSkipReason[] = ['raster_page_too_large'];

export interface OcrErrorHeader {
  version: typeof OCR_PROTOCOL_VERSION;
  kind: 'error';
  code: string;
}

export type OcrOutputHeader = OcrPageHeader | OcrSkipHeader | OcrErrorHeader;

export interface OcrDecodedPage {
  pageNumber: number;
  text: string;
  quality: OcrPageQuality;
  rasterization: OcrRasterizationEvidence | null;
  warnings: string[];
}

export interface OcrDecodedOutput {
  pages: OcrDecodedPage[];
  skipped: Array<{ pageNumber: number; reason: OcrSkipReason }>;
  errorCode?: string;
}

export interface OcrOutputLimits {
  pageNumbers: readonly number[];
  maxTextBytes: number;
  maxFrameBytes: number;
  maxFrames: number;
  /** PDF inputs must carry rasterization evidence; image inputs must not. */
  expectsRasterization: boolean;
}

const ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const WARNING_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

const INPUT_KEYS = new Set([
  'version',
  'mimeType',
  'pageCount',
  'pageNumbers',
  'languageProfile',
  'dpi',
  'maxPixels',
  'maxDimension',
  'maxTextBytes',
  'timeoutMs',
  'sha256',
]);

const PAGE_KEYS = new Set([
  'version',
  'kind',
  'pageNumber',
  'textBytes',
  'engineId',
  'engineVersion',
  'languageProfile',
  'traineddataRevision',
  'quality',
  'rasterization',
  'warnings',
]);

const QUALITY_KEYS = new Set(['charCount', 'wordCount', 'meanConfidenceTimes100', 'hasText']);
const RASTER_KEYS = new Set(['requestedDpi', 'effectiveDpi', 'width', 'height', 'scalePermille']);
const SKIP_KEYS = new Set(['version', 'kind', 'pageNumber', 'reason']);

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

export class OcrProtocolError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'OcrProtocolError';
  }
}

export function encodeOcrInput(header: OcrInputHeader, payload: Buffer): Buffer {
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(8);
  prefix.write(OCR_INPUT_MAGIC, 0, 'latin1');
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

export function normalizeOcrInputHeader(header: OcrInputHeader): OcrInputHeader {
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    throw new OcrProtocolError('ocr_input_header_keys_invalid');
  }
  if (!closedKeys(header as unknown as Record<string, unknown>, INPUT_KEYS)) {
    throw new OcrProtocolError('ocr_input_header_keys_invalid');
  }
  if (header.version !== OCR_PROTOCOL_VERSION) throw new OcrProtocolError('ocr_input_version_unsupported');
  if (!(OCR_SUPPORTED_MIME as readonly string[]).includes(header.mimeType)) {
    throw new OcrProtocolError('ocr_input_mime_invalid');
  }
  if (!Number.isInteger(header.pageCount) || header.pageCount < 1 || header.pageCount > 10_000) {
    throw new OcrProtocolError('ocr_input_page_count_invalid');
  }
  const isImage = header.mimeType !== 'application/pdf';
  if (isImage && header.pageCount !== 1) throw new OcrProtocolError('ocr_input_page_count_invalid');
  if (!Array.isArray(header.pageNumbers) || header.pageNumbers.length < 1) {
    throw new OcrProtocolError('ocr_input_page_numbers_invalid');
  }
  const seen = new Set<number>();
  for (const pageNumber of header.pageNumbers) {
    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > header.pageCount ||
      seen.has(pageNumber)
    ) {
      throw new OcrProtocolError('ocr_input_page_numbers_invalid');
    }
    seen.add(pageNumber);
  }
  if (!isOcrLanguageProfile(header.languageProfile)) {
    throw new OcrProtocolError('ocr_input_language_invalid');
  }
  if (
    !Number.isInteger(header.dpi) ||
    header.dpi < OCR_RASTER_LIMITS.minDpi ||
    header.dpi > OCR_RASTER_LIMITS.maxDpi
  ) {
    throw new OcrProtocolError('ocr_input_dpi_invalid');
  }
  if (
    !Number.isInteger(header.maxPixels) ||
    header.maxPixels < 1 ||
    header.maxPixels > OCR_RASTER_LIMITS.maxPixelsPerPage
  ) {
    throw new OcrProtocolError('ocr_input_pixel_limit_invalid');
  }
  if (
    !Number.isInteger(header.maxDimension) ||
    header.maxDimension < 1 ||
    header.maxDimension > OCR_RASTER_LIMITS.maxWidth
  ) {
    throw new OcrProtocolError('ocr_input_dimension_limit_invalid');
  }
  if (
    !Number.isInteger(header.maxTextBytes) ||
    header.maxTextBytes < 1 ||
    header.maxTextBytes > OCR_RASTER_LIMITS.maxTextBytes
  ) {
    throw new OcrProtocolError('ocr_input_text_limit_invalid');
  }
  if (!Number.isInteger(header.timeoutMs) || header.timeoutMs < 1 || header.timeoutMs > 600_000) {
    throw new OcrProtocolError('ocr_input_timeout_invalid');
  }
  if (typeof header.sha256 !== 'string' || !SHA256_PATTERN.test(header.sha256)) {
    throw new OcrProtocolError('ocr_input_digest_invalid');
  }
  return { ...header, pageNumbers: [...header.pageNumbers].sort((left, right) => left - right) };
}

/**
 * Parses the child's stdout. Any malformed frame rejects the whole output: a
 * partially trusted stream never becomes a partial result.
 */
export function decodeOcrOutput(buffer: Buffer, limits: OcrOutputLimits): OcrDecodedOutput {
  const requested = new Set(limits.pageNumbers);
  let offset = 0;
  const pages: OcrDecodedPage[] = [];
  const skipped: Array<{ pageNumber: number; reason: OcrSkipReason }> = [];
  const seenPages = new Set<number>();
  let totalTextBytes = 0;
  let frames = 0;
  let errorCode: string | undefined;

  while (offset < buffer.length) {
    frames += 1;
    if (frames > limits.maxFrames) throw new OcrProtocolError('ocr_output_frame_limit');
    if (buffer.length - offset < 4) throw new OcrProtocolError('ocr_output_truncated');
    if (buffer.subarray(offset, offset + 4).toString('latin1') !== OCR_OUTPUT_MAGIC) {
      throw new OcrProtocolError('ocr_output_frame_magic_invalid');
    }
    offset += 4;
    if (buffer.length - offset < 4) throw new OcrProtocolError('ocr_output_truncated');
    const headerLength = buffer.readUInt32BE(offset);
    offset += 4;
    if (headerLength === 0 || headerLength > 8192) throw new OcrProtocolError('ocr_output_header_invalid');
    if (buffer.length - offset < headerLength + 8) throw new OcrProtocolError('ocr_output_truncated');
    let header: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(buffer.subarray(offset, offset + headerLength).toString('utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('not an object');
      }
      header = parsed as Record<string, unknown>;
    } catch {
      throw new OcrProtocolError('ocr_output_header_not_json');
    }
    offset += headerLength;
    const payloadLength = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
    if (!Number.isSafeInteger(payloadLength) || payloadLength < 0) {
      throw new OcrProtocolError('ocr_output_payload_length_invalid');
    }
    if (payloadLength > limits.maxFrameBytes) throw new OcrProtocolError('ocr_output_frame_too_large');
    if (buffer.length - offset < payloadLength) throw new OcrProtocolError('ocr_output_truncated');
    const payload = buffer.subarray(offset, offset + payloadLength);
    offset += payloadLength;

    if (header.version !== OCR_PROTOCOL_VERSION) {
      throw new OcrProtocolError('ocr_output_version_unsupported');
    }
    if (header.kind === 'error') {
      if (errorCode !== undefined) throw new OcrProtocolError('ocr_output_multiple_errors');
      if (typeof header.code !== 'string' || !ERROR_CODE_PATTERN.test(header.code)) {
        throw new OcrProtocolError('ocr_output_error_code_invalid');
      }
      if (payloadLength !== 0) throw new OcrProtocolError('ocr_output_error_payload');
      errorCode = header.code;
      continue;
    }
    if (header.kind === 'skip') {
      if (errorCode !== undefined) throw new OcrProtocolError('ocr_output_page_after_error');
      if (!closedKeys(header, SKIP_KEYS)) throw new OcrProtocolError('ocr_output_skip_keys_invalid');
      const pageNumber = header.pageNumber;
      if (
        typeof pageNumber !== 'number' ||
        !Number.isInteger(pageNumber) ||
        !requested.has(pageNumber) ||
        seenPages.has(pageNumber)
      ) {
        throw new OcrProtocolError('ocr_output_page_number_invalid');
      }
      if (
        typeof header.reason !== 'string' ||
        !(OCR_SKIP_REASONS as readonly string[]).includes(header.reason)
      ) {
        throw new OcrProtocolError('ocr_output_skip_reason_invalid');
      }
      if (payloadLength !== 0) throw new OcrProtocolError('ocr_output_skip_payload');
      seenPages.add(pageNumber);
      skipped.push({ pageNumber, reason: header.reason as OcrSkipReason });
      continue;
    }
    if (header.kind !== 'page') throw new OcrProtocolError('ocr_output_kind_invalid');
    if (errorCode !== undefined) throw new OcrProtocolError('ocr_output_page_after_error');
    if (!closedKeys(header, PAGE_KEYS)) throw new OcrProtocolError('ocr_output_page_keys_invalid');

    const pageNumber = header.pageNumber;
    if (
      typeof pageNumber !== 'number' ||
      !Number.isInteger(pageNumber) ||
      !requested.has(pageNumber) ||
      seenPages.has(pageNumber)
    ) {
      throw new OcrProtocolError('ocr_output_page_number_invalid');
    }
    seenPages.add(pageNumber);

    if (header.engineId !== OCR_ENGINE_ID) throw new OcrProtocolError('ocr_output_engine_mismatch');
    if (header.engineVersion !== OCR_ENGINE_VERSION) {
      throw new OcrProtocolError('ocr_output_engine_version_mismatch');
    }
    if (!isOcrLanguageProfile(header.languageProfile)) {
      throw new OcrProtocolError('ocr_output_language_invalid');
    }
    if (header.traineddataRevision !== TESSDATA_FAST_REVISION) {
      throw new OcrProtocolError('ocr_output_traineddata_mismatch');
    }
    if (header.textBytes !== payloadLength) {
      throw new OcrProtocolError('ocr_output_text_length_mismatch');
    }
    totalTextBytes += payloadLength;
    if (totalTextBytes > limits.maxTextBytes) throw new OcrProtocolError('ocr_output_text_limit');

    const text = payload.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(payload)) {
      throw new OcrProtocolError('ocr_output_text_not_utf8');
    }
    if (text.includes('\u0000')) throw new OcrProtocolError('ocr_output_text_nul');

    const warnings = header.warnings;
    if (
      !Array.isArray(warnings) ||
      warnings.length > 8 ||
      warnings.some((entry) => typeof entry !== 'string' || !WARNING_PATTERN.test(entry))
    ) {
      throw new OcrProtocolError('ocr_output_warnings_invalid');
    }

    const quality = header.quality;
    if (
      typeof quality !== 'object' ||
      quality === null ||
      Array.isArray(quality) ||
      !closedKeys(quality as Record<string, unknown>, QUALITY_KEYS)
    ) {
      throw new OcrProtocolError('ocr_output_quality_invalid');
    }
    const typedQuality = quality as unknown as OcrPageQuality;
    if (
      typedQuality.charCount !== text.length ||
      typeof typedQuality.wordCount !== 'number' ||
      !Number.isInteger(typedQuality.wordCount) ||
      typedQuality.wordCount < 0 ||
      typeof typedQuality.meanConfidenceTimes100 !== 'number' ||
      !Number.isInteger(typedQuality.meanConfidenceTimes100) ||
      typedQuality.meanConfidenceTimes100 < -1 ||
      typedQuality.meanConfidenceTimes100 > 10_000 ||
      typedQuality.hasText !== text.trim().length > 0
    ) {
      throw new OcrProtocolError('ocr_output_quality_mismatch');
    }

    const rasterization = header.rasterization;
    if (limits.expectsRasterization) {
      if (
        typeof rasterization !== 'object' ||
        rasterization === null ||
        Array.isArray(rasterization) ||
        !closedKeys(rasterization as Record<string, unknown>, RASTER_KEYS)
      ) {
        throw new OcrProtocolError('ocr_output_rasterization_missing');
      }
      const raster = rasterization as unknown as OcrRasterizationEvidence;
      if (
        !Number.isInteger(raster.requestedDpi) ||
        raster.requestedDpi < OCR_RASTER_LIMITS.minDpi ||
        raster.requestedDpi > OCR_RASTER_LIMITS.maxDpi ||
        !Number.isInteger(raster.effectiveDpi) ||
        raster.effectiveDpi < OCR_RASTER_LIMITS.minDpi ||
        raster.effectiveDpi > raster.requestedDpi ||
        !Number.isInteger(raster.width) ||
        raster.width < 1 ||
        raster.width > OCR_RASTER_LIMITS.maxWidth ||
        !Number.isInteger(raster.height) ||
        raster.height < 1 ||
        raster.height > OCR_RASTER_LIMITS.maxHeight ||
        raster.width * raster.height > OCR_RASTER_LIMITS.maxPixelsPerPage ||
        !Number.isInteger(raster.scalePermille) ||
        raster.scalePermille < 1 ||
        raster.scalePermille > 10_000
      ) {
        throw new OcrProtocolError('ocr_output_rasterization_invalid');
      }
    } else if (rasterization !== null) {
      throw new OcrProtocolError('ocr_output_rasterization_unexpected');
    }

    pages.push({
      pageNumber,
      text,
      quality: {
        charCount: typedQuality.charCount,
        wordCount: typedQuality.wordCount,
        meanConfidenceTimes100: typedQuality.meanConfidenceTimes100,
        hasText: typedQuality.hasText,
      },
      rasterization: limits.expectsRasterization
        ? (rasterization as unknown as OcrRasterizationEvidence)
        : null,
      warnings: [...warnings],
    });
  }

  if (errorCode === undefined && pages.length + skipped.length !== limits.pageNumbers.length) {
    throw new OcrProtocolError('ocr_output_pages_missing');
  }
  return { pages, skipped, ...(errorCode ? { errorCode } : {}) };
}

/** Exact `-l` argument for a profile id, built only from the closed catalogue. */
export function languagesForProfile(profile: OcrLanguageProfileId): string {
  return OCR_LANGUAGE_PROFILES[profile].languages;
}
