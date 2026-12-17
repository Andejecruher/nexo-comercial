import sharp, { type Metadata } from 'sharp';
import type { MultipartFilePart } from '../../utils/multipart';
import { AppError } from '../../utils/app-error';

/**
 * Validation and optimization of catalog images.
 *
 * The declared MIME type and the real magic bytes must agree, only PNG/JPEG/
 * WebP are accepted (SVG, HTML and every executable format are rejected), and
 * decoding is bounded so a malicious upload cannot exhaust memory. The output
 * is always a proportional WebP without animation.
 */
export const CATALOG_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const CATALOG_IMAGE_INPUT_MAX_DIMENSION = 4096;
export const CATALOG_IMAGE_INPUT_MAX_PIXELS = 50_000_000;
export const CATALOG_IMAGE_MAX_ASPECT_RATIO = 10;
export const CATALOG_IMAGE_OUTPUT_MAX_DIMENSION = 1600;
export const CATALOG_IMAGE_MIME_TYPE = 'image/webp';

const DECLARED_MIME_BY_FORMAT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export const CATALOG_IMAGE_ACCEPTED_MIME_TYPES: readonly string[] =
  Object.values(DECLARED_MIME_BY_FORMAT);

export interface ProcessedCatalogImage {
  contents: Buffer;
  mimeType: typeof CATALOG_IMAGE_MIME_TYPE;
  width: number;
  height: number;
}

function unsupportedType(): AppError {
  return new AppError(
    'Formato de imagen no admitido. Usa PNG, JPEG o WebP.',
    415,
    'CATALOG_IMAGE_UNSUPPORTED_TYPE',
  );
}

function corruptFile(): AppError {
  return new AppError(
    'La imagen está corrupta o no se puede procesar.',
    400,
    'CATALOG_IMAGE_CORRUPT',
  );
}

function sniffImageFormat(buffer: Buffer): 'png' | 'jpeg' | 'webp' | undefined {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return undefined;
}

function hasValidDimensions(width: number | undefined, height: number | undefined): boolean {
  if (width === undefined || height === undefined || width < 1 || height < 1) return false;
  if (width > CATALOG_IMAGE_INPUT_MAX_DIMENSION || height > CATALOG_IMAGE_INPUT_MAX_DIMENSION) {
    return false;
  }
  return Math.max(width, height) / Math.min(width, height) <= CATALOG_IMAGE_MAX_ASPECT_RATIO;
}

export async function processCatalogImage(
  file: MultipartFilePart,
): Promise<ProcessedCatalogImage> {
  if (file.buffer.byteLength === 0) throw AppError.badRequest('La imagen está vacía.');
  if (file.buffer.byteLength > CATALOG_IMAGE_MAX_BYTES) {
    throw new AppError(
      `La imagen supera el límite de ${CATALOG_IMAGE_MAX_BYTES / 1024 / 1024} MB.`,
      413,
      'CATALOG_IMAGE_TOO_LARGE',
    );
  }
  if (!CATALOG_IMAGE_ACCEPTED_MIME_TYPES.includes(file.mimeType)) throw unsupportedType();

  const sniffedFormat = sniffImageFormat(file.buffer);
  if (sniffedFormat === undefined || DECLARED_MIME_BY_FORMAT[sniffedFormat] !== file.mimeType) {
    throw unsupportedType();
  }

  let metadata: Metadata;
  try {
    metadata = await sharp(file.buffer, {
      limitInputPixels: CATALOG_IMAGE_INPUT_MAX_PIXELS,
    }).metadata();
  } catch {
    throw corruptFile();
  }
  if (DECLARED_MIME_BY_FORMAT[metadata.format ?? ''] !== file.mimeType) throw unsupportedType();
  if (!hasValidDimensions(metadata.width, metadata.height) || (metadata.pages ?? 1) > 1) {
    throw new AppError(
      `Dimensiones de imagen no admitidas (máximo ${CATALOG_IMAGE_INPUT_MAX_DIMENSION}px por lado y proporción hasta ${CATALOG_IMAGE_MAX_ASPECT_RATIO}:1).`,
      400,
      'CATALOG_IMAGE_INVALID_DIMENSIONS',
    );
  }

  try {
    const { data, info } = await sharp(file.buffer, {
      limitInputPixels: CATALOG_IMAGE_INPUT_MAX_PIXELS,
    })
      .rotate()
      .resize(CATALOG_IMAGE_OUTPUT_MAX_DIMENSION, CATALOG_IMAGE_OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { contents: data, mimeType: CATALOG_IMAGE_MIME_TYPE, width: info.width, height: info.height };
  } catch {
    throw corruptFile();
  }
}
