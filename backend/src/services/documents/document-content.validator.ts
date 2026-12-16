import { createHash } from 'node:crypto';
import sharp, { type Metadata } from 'sharp';
import { detectFileType } from '../../utils/detect-file-type';
import { DOCUMENT_LIMITS, DOCUMENT_SUPPORTED_MIME, documentBlocked } from './document-processing.contract';
import { inspectPdf, type PdfInspection } from './pdf-structure.inspector';

export interface DocumentContentValidationInput {
  bytes: Buffer;
  declaredMimeType: string;
  expectedSha256?: string;
}

export interface ValidatedDocumentContent {
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  kind: 'pdf' | 'image';
  pdf?: PdfInspection;
  image?: { width: number; height: number; pixels: number };
  warnings: string[];
}

const normalizeMime = (value: string): string => value.toLowerCase().split(';')[0]!.trim();

/** Magic bytes are authoritative; an extension or declared type never is. */
function sniffMagic(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return DOCUMENT_SUPPORTED_MIME.pdf;
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return DOCUMENT_SUPPORTED_MIME.png;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return DOCUMENT_SUPPORTED_MIME.jpeg;
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return DOCUMENT_SUPPORTED_MIME.webp;
  return undefined;
}

/**
 * Validates a private document before any extractor runs.
 *
 * The declared MIME must match the magic bytes (no `application/octet-stream`
 * wildcard here), the size cap is the stricter of the document and media
 * policies, the digest must match the stored evidence and the PDF is inspected
 * without execution.
 */
export async function validateDocumentContent(
  input: DocumentContentValidationInput,
): Promise<ValidatedDocumentContent> {
  const { bytes } = input;
  if (bytes.length === 0) throw documentBlocked('document_empty');

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (input.expectedSha256 && input.expectedSha256 !== sha256) {
    throw documentBlocked('document_hash_mismatch');
  }

  const magic = sniffMagic(bytes);
  const detected = await detectFileType(bytes);
  const detectedMime = detected ? normalizeMime(detected.mime) : undefined;
  const declared = normalizeMime(input.declaredMimeType);
  if (magic && detectedMime && magic !== detectedMime) {
    throw documentBlocked('document_mime_conflict');
  }
  const mimeType = magic ?? detectedMime;
  if (!mimeType || !Object.values(DOCUMENT_SUPPORTED_MIME).includes(mimeType as never)) {
    throw documentBlocked('document_format_unsupported');
  }
  if (declared !== mimeType) throw documentBlocked('document_mime_mismatch');

  if (mimeType === DOCUMENT_SUPPORTED_MIME.pdf) {
    if (bytes.length > DOCUMENT_LIMITS.maxPdfBytes) throw documentBlocked('document_size_exceeded');
    const pdf = inspectPdf(bytes, { maxPages: DOCUMENT_LIMITS.maxPages });
    if (pdf.status === 'blocked') throw documentBlocked(pdf.blockReason ?? 'pdf_rejected');
    return {
      mimeType,
      sizeBytes: bytes.length,
      sha256,
      kind: 'pdf',
      pdf,
      warnings: pdf.warnings,
    };
  }

  if (bytes.length > DOCUMENT_LIMITS.maxImageBytes) throw documentBlocked('document_size_exceeded');
  let metadata: Metadata;
  try {
    metadata = await sharp(bytes, {
      limitInputPixels: DOCUMENT_LIMITS.maxImagePixels,
      sequentialRead: true,
    }).metadata();
  } catch {
    throw documentBlocked('image_invalid_or_pixel_limit_exceeded');
  }
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  const pixels = width * height;
  if (width <= 0 || height <= 0) throw documentBlocked('image_dimensions_missing');
  if (pixels > DOCUMENT_LIMITS.maxImagePixels) throw documentBlocked('image_pixel_limit_exceeded');
  return {
    mimeType,
    sizeBytes: bytes.length,
    sha256,
    kind: 'image',
    image: { width, height, pixels },
    warnings: [],
  };
}
