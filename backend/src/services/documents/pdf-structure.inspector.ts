/**
 * Bounded, non-executing PDF structure inspection.
 *
 * It never renders, executes, follows a link, decompresses a stream or trusts a
 * PDF library. It only looks for the security properties this pipeline must
 * know before any extractor sees the bytes. A positive result is NOT a claim
 * that the document is safe: the real parser still needs process isolation.
 */

export interface PdfInspectionLimits {
  maxPages: number;
}

export interface PdfInspection {
  status: 'inspected' | 'blocked';
  headerVersion?: string;
  pageCount: number | null;
  encrypted: boolean;
  objectStreams: number;
  activeContent: string[];
  externalReferences: string[];
  warnings: string[];
  blockReason?: string;
}

const DEFAULT_LIMITS: PdfInspectionLimits = { maxPages: 30 };

const ACTIVE_CONTENT_TOKENS: ReadonlyArray<[token: string, label: string]> = [
  ['/JavaScript', 'javascript'],
  ['/JS', 'javascript'],
  ['/Launch', 'launch_action'],
  ['/EmbeddedFile', 'embedded_file'],
  ['/OpenAction', 'open_action'],
  ['/AA', 'additional_action'],
  ['/XFA', 'xfa_form'],
  ['/RichMedia', 'rich_media'],
  ['/SubmitForm', 'submit_form'],
  ['/ImportData', 'import_data'],
];

const EXTERNAL_REFERENCE_TOKENS: ReadonlyArray<[token: string, label: string]> = [
  ['/URI', 'uri_action'],
  ['/GoToR', 'remote_goto'],
  ['/GoToE', 'embedded_goto'],
];

const isPdfWhitespace = (value: number): boolean =>
  value === 0x00 ||
  value === 0x09 ||
  value === 0x0a ||
  value === 0x0c ||
  value === 0x0d ||
  value === 0x20;

function countToken(bytes: Buffer, token: string, cap: number): number {
  const needle = Buffer.from(token, 'latin1');
  let from = 0;
  let count = 0;
  for (;;) {
    const index = bytes.indexOf(needle, from);
    if (index < 0) return count;
    count += 1;
    if (count >= cap) return count;
    from = index + needle.length;
  }
}

/** Counts `/Type /Page` (not `/Pages`) without parsing the object graph. */
function countPages(bytes: Buffer, cap: number): number {
  const type = Buffer.from('/Type', 'latin1');
  const page = Buffer.from('/Page', 'latin1');
  let from = 0;
  let count = 0;
  for (;;) {
    const typeIndex = bytes.indexOf(type, from);
    if (typeIndex < 0) return count;
    let cursor = typeIndex + type.length;
    while (cursor < bytes.length && isPdfWhitespace(bytes[cursor]!)) cursor += 1;
    if (bytes.subarray(cursor, cursor + page.length).equals(page)) {
      const next = bytes[cursor + page.length];
      // `/Pages` is the tree node, not a page.
      if (next === undefined || !/[A-Za-z]/.test(String.fromCharCode(next))) {
        count += 1;
        if (count >= cap) return count;
      }
    }
    from = typeIndex + type.length;
  }
}

export function inspectPdf(
  bytes: Buffer,
  limits: PdfInspectionLimits = DEFAULT_LIMITS,
): PdfInspection {
  const base: PdfInspection = {
    status: 'blocked',
    pageCount: null,
    encrypted: false,
    objectStreams: 0,
    activeContent: [],
    externalReferences: [],
    warnings: [],
  };

  if (bytes.length < 8) return { ...base, blockReason: 'pdf_empty' };
  const headerIndex = bytes.subarray(0, Math.min(bytes.length, 1024)).indexOf('%PDF-');
  if (headerIndex < 0) return { ...base, blockReason: 'pdf_header_missing' };
  const version = bytes.subarray(headerIndex + 5, headerIndex + 8).toString('latin1');
  if (!/^[12]\.[0-7]$/.test(version)) {
    return { ...base, blockReason: 'pdf_version_unsupported' };
  }
  const eofIndex = bytes.lastIndexOf(Buffer.from('%%EOF', 'latin1'));
  if (eofIndex < 0 || eofIndex < bytes.length - 2048) {
    return { ...base, headerVersion: version, blockReason: 'pdf_truncated' };
  }

  const encrypted = countToken(bytes, '/Encrypt', 1) > 0;
  const objectStreams = countToken(bytes, '/ObjStm', 2);
  const activeContent = ACTIVE_CONTENT_TOKENS.filter(
    ([token]) => countToken(bytes, token, 1) > 0,
  ).map(([, label]) => label);
  const externalReferences = EXTERNAL_REFERENCE_TOKENS.filter(
    ([token]) => countToken(bytes, token, 1) > 0,
  ).map(([, label]) => label);
  const pageCount = countPages(bytes, limits.maxPages + 1);
  const warnings: string[] = [];
  if (externalReferences.length > 0) {
    // Never followed: the pipeline performs no network access. Recorded so a
    // reviewer knows the document carries outbound references.
    warnings.push('pdf_external_references_not_followed');
  }
  if (countToken(bytes, '/Filter', 1) > 0) {
    warnings.push('pdf_compressed_streams_not_decompressed');
  }

  const inspection: PdfInspection = {
    status: 'inspected',
    headerVersion: version,
    pageCount,
    encrypted,
    objectStreams,
    activeContent,
    externalReferences,
    warnings,
  };

  if (encrypted) return { ...inspection, status: 'blocked', blockReason: 'pdf_encrypted' };
  if (activeContent.length > 0) {
    return { ...inspection, status: 'blocked', blockReason: 'pdf_active_content' };
  }
  // Compressed object streams may hide pages or actions from a bounded scan.
  // Until an isolated parser is authorized, the document is contained.
  if (objectStreams > 0) {
    return {
      ...inspection,
      status: 'blocked',
      blockReason: 'pdf_object_stream_unverifiable',
    };
  }
  if (pageCount === 0) return { ...inspection, status: 'blocked', blockReason: 'pdf_no_pages' };
  if (pageCount > limits.maxPages) {
    return { ...inspection, status: 'blocked', blockReason: 'pdf_page_limit_exceeded' };
  }
  return inspection;
}
