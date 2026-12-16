import { createHash } from 'node:crypto';
import type { PrismaService } from '../prisma.service';
import { assertObjectPath } from '../storage/object-path';
import { documentBlocked, DOCUMENT_LIMITS } from './document-processing.contract';

/** Minimal private-storage read port. Never a public/signed URL. */
export interface DocumentSourceStorage {
  download(key: string, maxBytes: number): Promise<Buffer>;
}

export interface VerifiedDocumentSource {
  tenantId: string;
  attachmentId: string;
  messageId: string | null;
  conversationId: string | null;
  communicationLineId: string | null;
  citizenId: string | null;
  storageKey: string;
  declaredMimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Buffer;
}

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_CATEGORIES = new Set(['messages', 'templates', 'campaigns']);

/**
 * The storage prefix is not authorization, but an incompatible namespace is a
 * physical ownership error. The key must belong to this tenant and mention
 * this exact attachment; a UUID supplied by a caller never replaces the row.
 */
export function assertTenantDocumentKey(
  tenantId: string,
  attachmentId: string,
  storageKey: string,
): string {
  if (!TENANT_ID_RE.test(tenantId) || !TENANT_ID_RE.test(attachmentId)) {
    throw documentBlocked('document_ownership_invalid');
  }
  let path: string;
  try {
    path = assertObjectPath(storageKey);
  } catch {
    throw documentBlocked('document_storage_key_invalid');
  }
  const parts = path.split('/');
  if (
    parts[0] !== 'tenants' ||
    parts[1]?.toLowerCase() !== tenantId.toLowerCase() ||
    !MEDIA_CATEGORIES.has(parts[2] ?? '')
  ) {
    throw documentBlocked('document_storage_namespace_mismatch');
  }
  const mentionsAttachment =
    parts.includes(attachmentId) || parts.some((part) => part.startsWith(`${attachmentId}-`));
  if (!mentionsAttachment) throw documentBlocked('document_storage_key_mismatch');
  return path;
}

/**
 * Rebuilds the ownership chain from persisted rows and only then reads the
 * private object. The caller-supplied attachment id is a lookup key, never an
 * authorization.
 */
export class AttachmentDocumentSourceReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentSourceStorage,
  ) {}

  async read(input: { tenantId: string; attachmentId: string }): Promise<VerifiedDocumentSource> {
    const attachment = await this.prisma.attachment.findFirst({
      where: { id: input.attachmentId, tenantId: input.tenantId },
      include: {
        message: {
          include: {
            conversation: { include: { meta: true } },
          },
        },
      },
    });
    // Missing, foreign and unusable states are deliberately indistinguishable.
    if (!attachment || attachment.processingState !== 'stored') {
      throw documentBlocked('document_attachment_not_available');
    }
    if (attachment.tenantId !== input.tenantId) {
      throw documentBlocked('document_ownership_invalid');
    }
    if (!attachment.checksumSha256 || !/^[0-9a-f]{64}$/i.test(attachment.checksumSha256)) {
      throw documentBlocked('document_source_hash_missing');
    }

    const message = attachment.message;
    let conversationId: string | null = null;
    let citizenId: string | null = null;
    let lineId: string | null = attachment.communicationLineId ?? null;
    if (attachment.messageId !== null) {
      if (!message) throw documentBlocked('document_message_missing');
      if (message.tenantId !== null && message.tenantId !== input.tenantId) {
        throw documentBlocked('document_ownership_invalid');
      }
      const conversation = message.conversation;
      if (!conversation || conversation.tenantId !== input.tenantId) {
        throw documentBlocked('document_ownership_invalid');
      }
      const citizen = await this.prisma.citizen.findFirst({
        where: { id: conversation.citizenId, tenantId: input.tenantId },
        select: { id: true },
      });
      if (!citizen) throw documentBlocked('document_ownership_invalid');
      conversationId = conversation.id;
      citizenId = citizen.id;
      const conversationLineId = conversation.meta?.communicationLineId ?? null;
      if (lineId && conversationLineId && lineId !== conversationLineId) {
        throw documentBlocked('document_ownership_invalid');
      }
      lineId = lineId ?? conversationLineId;
    }

    if (lineId) {
      const line = await this.prisma.communicationLine.findFirst({
        where: { id: lineId, tenantId: input.tenantId, isActive: true },
        select: { id: true },
      });
      if (!line) throw documentBlocked('document_ownership_invalid');
    }

    const storageKey = assertTenantDocumentKey(
      input.tenantId,
      attachment.id,
      attachment.storageKey,
    );
    const maxBytes = Math.max(DOCUMENT_LIMITS.maxPdfBytes, DOCUMENT_LIMITS.maxImageBytes);
    if (attachment.fileSizeBytes > BigInt(maxBytes)) {
      throw documentBlocked('document_size_exceeded');
    }
    const bytes = await this.storage.download(storageKey, maxBytes);
    if (BigInt(bytes.length) !== attachment.fileSizeBytes) {
      throw documentBlocked('document_size_mismatch');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== attachment.checksumSha256.toLowerCase()) {
      throw documentBlocked('document_hash_mismatch');
    }

    return {
      tenantId: input.tenantId,
      attachmentId: attachment.id,
      messageId: attachment.messageId,
      conversationId,
      communicationLineId: lineId,
      citizenId,
      storageKey,
      declaredMimeType: attachment.mimeType,
      sizeBytes: bytes.length,
      sha256,
      bytes,
    };
  }
}
