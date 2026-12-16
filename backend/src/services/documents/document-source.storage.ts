import { gcsStorage } from '../../config/gcs.client';
import { GcsMediaStorage } from '../media/gcs-media-storage';
import type { DocumentSourceStorage } from './document-source.reader';

/**
 * Bounded private object read for document processing.
 *
 * `GcsMediaStorage.download` is convenient but trusts object metadata for its
 * first check. This adapter streams and counts every byte, destroying the
 * stream as soon as the cap is crossed, so a lying or oversized object cannot be
 * fully materialized. The object name still goes through the existing tenant
 * namespace validation.
 */
export class BoundedGcsDocumentSourceStorage implements DocumentSourceStorage {
  constructor(
    private readonly media = new GcsMediaStorage(),
    private readonly bucketName = process.env.GCS_MEDIA_BUCKET || 'voz_ciudadana',
  ) {}

  async download(key: string, maxBytes: number): Promise<Buffer> {
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new Error('DOCUMENT_READ_LIMIT_INVALID');
    const objectName = this.media.objectName(key);
    const stream = gcsStorage.bucket(this.bucketName).file(objectName).createReadStream();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of stream) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += bytes.length;
        if (total > maxBytes) {
          stream.destroy();
          throw new Error('MEDIA_SIZE_EXCEEDED');
        }
        chunks.push(bytes);
      }
    } catch (error) {
      stream.destroy();
      throw error;
    }
    return Buffer.concat(chunks, total);
  }
}
