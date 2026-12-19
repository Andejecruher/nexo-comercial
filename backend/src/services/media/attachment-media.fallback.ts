import { gcsStorage } from '../../config/gcs.client';
import { getCurrentTenantId } from '../../database/tenant-context';
import type { PrismaService } from '../prisma.service';
import { assertTenantObjectPath } from '../storage/object-path';
import type { MediaBytesFallback } from '../whatsapp/private-media.store';

/**
 * Reads already-archived bytes from GCS by provider media ID.
 *
 * `PrivateMediaStore` is a bounded cache: when an entry is evicted (TTL or size
 * cap) the bytes must come back from the durable archive instead of Meta, whose
 * media URLs expire.
 *
 * The lookup is tenant-scoped: when a tenant context is active the query is
 * filtered by it, and the stored key must carry that same tenant as its first
 * segment. A key belonging to another tenant resolves to `null`.
 */
export function createAttachmentMediaFallback(
  prisma: Pick<PrismaService, 'attachment'>,
  bucketName = process.env.GCS_MEDIA_BUCKET || 'voz_ciudadana',
): MediaBytesFallback {
  return async (id, lineId) => {
    const activeTenantId = getCurrentTenantId();
    const row = await prisma.attachment.findFirst({
      where: {
        providerMediaId: id,
        processingState: 'stored',
        ...(lineId ? { communicationLineId: lineId } : {}),
        ...(activeTenantId ? { tenantId: activeTenantId } : {}),
      },
      orderBy: { storedAt: 'desc' },
      select: { storageKey: true, tenantId: true },
    });
    if (!row) return null;
    let objectName: string;
    try {
      objectName = assertTenantObjectPath(row.tenantId, row.storageKey, 'conversations');
      if (activeTenantId && activeTenantId !== row.tenantId) return null;
    } catch {
      return null;
    }
    try {
      const [bytes] = await gcsStorage.bucket(bucketName).file(objectName).download();
      return bytes;
    } catch (error) {
      if (Number((error as { code?: number }).code) === 404) return null;
      throw error;
    }
  };
}
