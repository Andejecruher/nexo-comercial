import sharp, { type Metadata } from 'sharp';
import type { MultipartFilePart } from '../../utils/multipart';
import { AppError } from '../../utils/app-error';

/**
 * Validation and optimization of tenant logos.
 *
 * The declared MIME type and the real content must agree, only PNG/JPEG/SVG/WebP are
 * accepted, and the result is always a proportional WebP (transparency preserved).
 * SVG is rasterized (never served as-is) and active/external content is rejected
 * before it reaches the parser. Decoding is bounded so a malicious upload cannot
 * exhaust memory.
 */
export const TENANT_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const TENANT_LOGO_INPUT_MAX_DIMENSION = 4096;
export const TENANT_LOGO_INPUT_MAX_PIXELS = 50_000_000;
/** Widest/narrowest accepted width:height ratio. */
export const TENANT_LOGO_MAX_ASPECT_RATIO = 5;
export const TENANT_LOGO_OUTPUT_MAX_DIMENSION = 1024;
export const TENANT_LOGO_MIME_TYPE = 'image/webp';

const DECLARED_MIME_BY_FORMAT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

export const TENANT_LOGO_ACCEPTED_MIME_TYPES: readonly string[] =
  Object.values(DECLARED_MIME_BY_FORMAT);

export interface ProcessedTenantLogo {
  contents: Buffer;
  mimeType: typeof TENANT_LOGO_MIME_TYPE;
}

function unsupportedType(): AppError {
  return new AppError(
    'Formato de logotipo no admitido. Usa PNG, JPEG, SVG o WebP.',
    415,
    'TENANT_LOGO_UNSUPPORTED_TYPE',
  );
}

function invalidSvg(): AppError {
  return new AppError(
    'El SVG contiene elementos no admitidos (scripts, handlers o referencias externas).',
    400,
    'TENANT_LOGO_INVALID_SVG',
  );
}

/**
 * The stored/served artifact is always a raster WebP, but the SVG parser must
 * never see active content: reject scripts, event handlers, external
 * references and entity declarations before rasterizing.
 */
const SVG_FORBIDDEN_PATTERN =
  /<script\b|<foreignObject\b|<!ENTITY\b|<!DOCTYPE[^>]*?(?:\[|SYSTEM|PUBLIC)|\bon\w+\s*=|javascript:|\bhref\s*=\s*["']\s*https?:\/\//i;

function assertSafeSvg(buffer: Buffer): void {
  if (SVG_FORBIDDEN_PATTERN.test(buffer.toString('utf8'))) throw invalidSvg();
}

function corruptFile(): AppError {
  return new AppError(
    'El archivo de imagen está corrupto o no se puede procesar.',
    400,
    'TENANT_LOGO_CORRUPT',
  );
}

type SniffedFormat = 'png' | 'jpeg' | 'webp' | 'svg';

/** Detects the real format from magic bytes, independent of the declared MIME. */
function sniffImageFormat(buffer: Buffer): SniffedFormat | undefined {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  const head = buffer.subarray(0, 1024).toString('utf8').trimStart();
  if (/^(<\?xml[\s\S]*?<\s*svg\b|<\s*svg\b)/i.test(head)) return 'svg';
  return undefined;
}

function hasValidDimensions(width: number | undefined, height: number | undefined): boolean {
  if (width === undefined || height === undefined || width < 1 || height < 1) return false;
  if (width > TENANT_LOGO_INPUT_MAX_DIMENSION || height > TENANT_LOGO_INPUT_MAX_DIMENSION) {
    return false;
  }
  const ratio = Math.max(width, height) / Math.min(width, height);
  return ratio <= TENANT_LOGO_MAX_ASPECT_RATIO;
}

export async function processTenantLogo(file: MultipartFilePart): Promise<ProcessedTenantLogo> {
  if (file.buffer.byteLength === 0) {
    throw AppError.badRequest('El logotipo está vacío.');
  }
  if (file.buffer.byteLength > TENANT_LOGO_MAX_BYTES) {
    throw new AppError(
      `El logotipo supera el límite de ${TENANT_LOGO_MAX_BYTES / 1024 / 1024} MB.`,
      413,
      'TENANT_LOGO_TOO_LARGE',
    );
  }
  if (!TENANT_LOGO_ACCEPTED_MIME_TYPES.includes(file.mimeType)) {
    throw unsupportedType();
  }

  const sniffedFormat = sniffImageFormat(file.buffer);
  if (sniffedFormat === undefined || DECLARED_MIME_BY_FORMAT[sniffedFormat] !== file.mimeType) {
    throw unsupportedType();
  }
  if (sniffedFormat === 'svg') assertSafeSvg(file.buffer);

  // Header pass: identifies dimensions. A supported signature with a broken
  // header is a corrupt file, not an unsupported format.
  let metadata: Metadata;
  try {
    metadata = await sharp(file.buffer, {
      limitInputPixels: TENANT_LOGO_INPUT_MAX_PIXELS,
    }).metadata();
  } catch {
    throw corruptFile();
  }
  if (DECLARED_MIME_BY_FORMAT[metadata.format ?? ''] !== file.mimeType) {
    throw unsupportedType();
  }
  // An SVG may declare dimensions only via viewBox; sharp still rasterizes it
  // and the output cap below bounds the result, so missing intrinsic size is
  // acceptable for SVG (present dimensions are still validated).
  const dimensionsOk =
    sniffedFormat === 'svg' && metadata.width === undefined && metadata.height === undefined
      ? true
      : hasValidDimensions(metadata.width, metadata.height);
  if (!dimensionsOk || (metadata.pages ?? 1) > 1) {
    throw new AppError(
      `Dimensiones de imagen no admitidas (máximo ${TENANT_LOGO_INPUT_MAX_DIMENSION}px por lado y proporción hasta ${TENANT_LOGO_MAX_ASPECT_RATIO}:1).`,
      400,
      'TENANT_LOGO_INVALID_DIMENSIONS',
    );
  }

  try {
    const contents = await sharp(file.buffer, {
      limitInputPixels: TENANT_LOGO_INPUT_MAX_PIXELS,
    })
      .rotate()
      .resize(TENANT_LOGO_OUTPUT_MAX_DIMENSION, TENANT_LOGO_OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
    return { contents, mimeType: TENANT_LOGO_MIME_TYPE };
  } catch {
    throw corruptFile();
  }
}
