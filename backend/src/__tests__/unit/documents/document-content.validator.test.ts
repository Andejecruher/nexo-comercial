import { describe, expect, it } from '@jest/globals';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { validateDocumentContent } from '../../../services/documents/document-content.validator';
import {
  syntheticActiveContentPdf,
  syntheticEncryptedPdf,
  syntheticPdf,
} from '../../fixtures/synthetic-documents';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe('document content validation', () => {
  it('accepts a structurally inspectable synthetic PDF', async () => {
    const bytes = syntheticPdf();
    const result = await validateDocumentContent({
      bytes,
      declaredMimeType: 'application/pdf',
      expectedSha256: sha256(bytes),
    });
    expect(result.kind).toBe('pdf');
    expect(result.mimeType).toBe('application/pdf');
    expect(result.pdf?.pageCount).toBe(2);
  });

  it('rejects a declared MIME that disagrees with magic bytes', async () => {
    await expect(
      validateDocumentContent({
        bytes: syntheticPdf(),
        declaredMimeType: 'text/plain',
      }),
    ).rejects.toThrow('document_mime_mismatch');
  });

  it('rejects an unsupported real format even with a plausible declaration', async () => {
    await expect(
      validateDocumentContent({
        bytes: Buffer.from('plain text is not a document pipeline input'),
        declaredMimeType: 'text/plain',
      }),
    ).rejects.toThrow('document_format_unsupported');
  });

  it('rejects a hash that does not match the stored evidence', async () => {
    await expect(
      validateDocumentContent({
        bytes: syntheticPdf(),
        declaredMimeType: 'application/pdf',
        expectedSha256: '0'.repeat(64),
      }),
    ).rejects.toThrow('document_hash_mismatch');
  });

  it('rejects an oversized PDF before parsing it', async () => {
    const bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
    bytes.write('%PDF-1.4', 0, 'latin1');
    await expect(
      validateDocumentContent({ bytes, declaredMimeType: 'application/pdf' }),
    ).rejects.toThrow('document_size_exceeded');
  });

  it('rejects encrypted and active-content PDFs', async () => {
    await expect(
      validateDocumentContent({
        bytes: syntheticEncryptedPdf(),
        declaredMimeType: 'application/pdf',
      }),
    ).rejects.toThrow('pdf_encrypted');
    await expect(
      validateDocumentContent({
        bytes: syntheticActiveContentPdf(),
        declaredMimeType: 'application/pdf',
      }),
    ).rejects.toThrow('pdf_active_content');
  });

  it('accepts a supported image and rejects one above the pixel cap', async () => {
    const small = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    const accepted = await validateDocumentContent({
      bytes: small,
      declaredMimeType: 'image/png',
    });
    expect(accepted.kind).toBe('image');
    expect(accepted.image).toMatchObject({ width: 2, height: 2 });

    const huge = await sharp({
      create: { width: 4500, height: 4500, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    await expect(
      validateDocumentContent({ bytes: huge, declaredMimeType: 'image/png' }),
    ).rejects.toThrow(/image_invalid_or_pixel_limit_exceeded|image_pixel_limit_exceeded/);
  });
});
