import { createHash } from 'node:crypto';
import {
  DOCUMENT_LIMITS,
  documentBlocked,
  type DocumentPageText,
  type NormalizedDocument,
} from './document-processing.contract';

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

/**
 * Conservative normalization: line endings and control characters are
 * normalized, but case, accents and word order are preserved so a later field
 * can still be located on its page. Nothing is silently truncated.
 */
/** Drops C0 controls except tab/newline and DEL; keeps every printable char. */
function stripControlCharacters(value: string): string {
  let result = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)) result += char;
  }
  return result;
}

export function normalizePageText(value: string): string {
  return stripControlCharacters(value.replace(/\r\n?/g, '\n'))
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeDocumentText(pages: DocumentPageText[]): NormalizedDocument {
  if (pages.length === 0) throw documentBlocked('document_has_no_pages');

  const seen = new Set<number>();
  const ordered = [...pages].sort((left, right) => left.pageNumber - right.pageNumber);
  for (const page of ordered) {
    if (!Number.isInteger(page.pageNumber) || page.pageNumber < 1) {
      throw documentBlocked('document_page_number_invalid');
    }
    if (seen.has(page.pageNumber)) throw documentBlocked('document_page_duplicated');
    seen.add(page.pageNumber);
  }

  let textBytes = 0;
  const normalized = ordered.map((page) => {
    const text = normalizePageText(page.text);
    textBytes += Buffer.byteLength(text, 'utf8');
    return {
      ...page,
      text,
      textSha256: sha256(text),
      // PostgreSQL char_length() counts code points, not UTF-16 units.
      charCount: Array.from(text).length,
    };
  });
  if (textBytes > DOCUMENT_LIMITS.maxNormalizedTextBytes) {
    throw documentBlocked('document_text_limit_exceeded');
  }

  // The aggregate commits to page order, page number, method and exact text;
  // pages of different documents can never produce the same digest.
  const canonical = normalized
    .map((page) => `${page.pageNumber}\u0000${page.method}\u0000${page.text.length}\u0000${page.text}`)
    .join('\u0001');
  const emptyPages = normalized.filter((page) => page.charCount === 0).map((page) => page.pageNumber);
  return {
    pages: normalized,
    textSha256: sha256(canonical),
    textBytes,
    warnings: emptyPages.length > 0 ? [`pages_without_text:${emptyPages.join(',')}`] : [],
    quality: {
      pageCount: normalized.length,
      pagesWithText: normalized.length - emptyPages.length,
      emptyPages,
      averageCharsPerPage:
        normalized.length === 0
          ? 0
          : Math.round(
              normalized.reduce((total, page) => total + page.charCount, 0) / normalized.length,
            ),
    },
  };
}

/**
 * Combines native and OCR page results without mixing them silently: a page
 * number is filled by exactly one method, native first.
 */
export function mergePageExtractions(
  nativePages: DocumentPageText[],
  ocrPages: DocumentPageText[],
): DocumentPageText[] {
  const byPage = new Map<number, DocumentPageText>();
  for (const page of nativePages) byPage.set(page.pageNumber, page);
  for (const page of ocrPages) {
    if (!byPage.has(page.pageNumber)) byPage.set(page.pageNumber, page);
  }
  return [...byPage.values()].sort((left, right) => left.pageNumber - right.pageNumber);
}
