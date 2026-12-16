/**
 * Synthetic, non-personal PDF fixtures for the document pipeline tests.
 *
 * They are intentionally simple, uncompressed objects so the bounded structure
 * inspector can reason about them. They are not derived from any real document.
 */

const escapeText = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export interface SyntheticPdfOptions {
  pageTexts?: string[];
  /** Adds a token to the catalog, for a security-control fixture. */
  catalogExtra?: string;
  /** Adds an object-level token, for a security-control fixture. */
  objectExtra?: string;
  encrypt?: boolean;
  objectStream?: boolean;
  truncate?: boolean;
  noPages?: boolean;
}

export function syntheticPdf(options: SyntheticPdfOptions = {}): Buffer {
  const pageTexts = options.pageTexts ?? ['Synthetic page one', 'Synthetic page two'];
  const objects: string[] = [];
  const pageObjectNumbers = pageTexts.map((_, index) => 4 + index * 2);
  objects.push(
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${options.catalogExtra ?? ''} >>\nendobj\n`,
  );
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectNumbers
      .map((number) => `${number} 0 R`)
      .join(' ')}] /Count ${pageTexts.length} >>\nendobj\n`,
  );
  objects.push(`3 0 obj\n<< /Producer (synthetic) ${options.objectExtra ?? ''} >>\nendobj\n`);
  pageTexts.forEach((text, index) => {
    const pageNumber = 4 + index * 2;
    const contentNumber = pageNumber + 1;
    const content = text
      ? `BT /F1 12 Tf 72 720 Td (${escapeText(text)}) Tj ET\n`
      : 'q 1 0 0 1 0 0 cm Q\n';
    objects.push(
      `${pageNumber} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentNumber} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentNumber} 0 obj\n<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream\nendobj\n`,
    );
  });
  if (options.objectStream) {
    objects.push('99 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length 20 >>\nstream\nx\nendstream\nendobj\n');
  }
  if (options.encrypt) {
    objects.push('98 0 obj\n<< /Filter /Standard /V 1 /R 2 >>\nendobj\n');
  }
  const header = '%PDF-1.4\n';
  const trailer = [
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R ${options.encrypt ? '/Encrypt 98 0 R' : ''} >>`,
    'startxref',
    '0',
    '%%EOF',
    '',
  ].join('\n');
  const document = `${header}${objects.join('')}${trailer}`;
  if (!options.truncate) return Buffer.from(document, 'latin1');
  return Buffer.from(document.slice(0, Math.max(8, Math.floor(document.length / 3))), 'latin1');
}

/** A PDF whose pages carry no text operators at all (scanned-like fixture). */
export function syntheticScannedPdf(pages = 2): Buffer {
  return syntheticPdf({ pageTexts: Array.from({ length: pages }, () => '') });
}

/** A PDF with `pages` pages, used for page cap tests. */
export function syntheticPdfWithPages(pages: number): Buffer {
  return syntheticPdf({
    pageTexts: Array.from({ length: pages }, (_, index) => `Page ${index + 1}`),
  });
}

export function syntheticEncryptedPdf(): Buffer {
  return syntheticPdf({ encrypt: true });
}

export function syntheticActiveContentPdf(): Buffer {
  return syntheticPdf({ catalogExtra: '/OpenAction 5 0 R /JavaScript (app.alert(1))' });
}

export function syntheticExternalReferencePdf(): Buffer {
  return syntheticPdf({ catalogExtra: '/URI (https://example.invalid/never-follow)' });
}

export function syntheticObjectStreamPdf(): Buffer {
  return syntheticPdf({ objectStream: true });
}

export function syntheticCorruptPdf(): Buffer {
  return syntheticPdf({ truncate: true });
}
