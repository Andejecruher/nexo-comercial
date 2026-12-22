import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PrismaService } from '../prisma.service';
import { GcsMediaStorage } from './gcs-media-storage';
import { GoogleConfigurationError, GoogleProviderError } from '../ine/google-auth';
import type { WhatsAppProvider } from '../whatsapp/whatsapp.provider';
import { MEDIA_POLICY, safeFilename } from '../whatsapp/media-policy';
import { PrivateMediaStore } from '../whatsapp/private-media.store';
import { startExclusiveInterval } from '../../utils/exclusive-interval';
import { eventBus } from '../events/event-bus.service';
import { CriticalEventType, SocketEventName } from '../realtime/realtime-event.contracts';
import type { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import { withRealtimeTransaction } from '../realtime/realtime-transaction';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { assertAdmissionOpen } from '../../utils/process-lifecycle';
import { createStructuredLogger } from '../../utils/structured-logger';

export const MEDIA_RECONCILE_BATCH_SIZE = 5;
export const MEDIA_CRON_RECONCILE_BATCH_SIZE = 30;

const log = createStructuredLogger('MessageMedia');

/** Attachment itself is the durable work item, independent of AI/inbox success. */
export class MessageMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: WhatsAppProvider,
    private readonly notifier?: RealtimeNotifier,
    private readonly storage = new GcsMediaStorage(),
    private readonly cache: Pick<PrivateMediaStore, 'delete'> = new PrivateMediaStore(),
  ) {}

  start(): () => void {
    const timer = startExclusiveInterval(
      () => this.reconcile(),
      MEDIA_POLICY.pollMs,
      () => console.error('[MessageMedia] Reconciliation failed'),
    );
    timer.unref();
    return () => clearInterval(timer);
  }

  async processAttachment(id: string): Promise<'processed' | 'noop' | 'not_found'> {
    assertAdmissionOpen();
    const row = await runAsSystem(
      () =>
        this.prisma.attachment.findUnique({
          where: { id },
          include: { message: { include: { conversation: { include: { meta: true } } } } },
        }),
      'message-media:load-attachment',
    );
    if (!row) return 'not_found';
    if (row.processingState !== 'pending') return 'noop';

    return runWithTenant(row.tenantId, async () => this.processRow(row));
  }

  async reconcile(batchSize = MEDIA_RECONCILE_BATCH_SIZE): Promise<void> {
    const rows = await runAsSystem(async () => {
      await this.prisma.$executeRaw(Prisma.sql`
        WITH eligible AS (
          SELECT a.id, a.tenant_id
          FROM attachments a
          WHERE a.processing_state IN ('pending', 'processing')
            AND a.attempts >= ${MEDIA_POLICY.maxAttempts}
            AND (
              a.locked_at IS NULL
              OR a.locked_at < clock_timestamp() - make_interval(secs => ${MEDIA_POLICY.leaseMs / 1000})
            )
        )
        UPDATE attachments a
        SET processing_state = 'failed',
            locked_at = NULL,
            last_error_code = 'MEDIA_ATTEMPTS_EXHAUSTED'
        FROM eligible
        WHERE a.id = eligible.id
          AND a.tenant_id = eligible.tenant_id
          AND a.processing_state IN ('pending', 'processing')
          AND a.attempts >= ${MEDIA_POLICY.maxAttempts}
          AND (
            a.locked_at IS NULL
            OR a.locked_at < clock_timestamp() - make_interval(secs => ${MEDIA_POLICY.leaseMs / 1000})
          )
      `);
      await this.prisma.$executeRaw(Prisma.sql`
        WITH eligible AS (
          SELECT a.id, a.tenant_id
          FROM attachments a
          WHERE a.processing_state = 'processing'
            AND a.locked_at IS NOT NULL
            AND a.locked_at < clock_timestamp() - make_interval(secs => ${MEDIA_POLICY.leaseMs / 1000})
        )
        UPDATE attachments a
        SET processing_state = 'pending',
            locked_at = NULL
        FROM eligible
        WHERE a.id = eligible.id
          AND a.tenant_id = eligible.tenant_id
          AND a.processing_state = 'processing'
          AND a.locked_at IS NOT NULL
          AND a.locked_at < clock_timestamp() - make_interval(secs => ${MEDIA_POLICY.leaseMs / 1000})
      `);
      const [{ now }] = await this.prisma.$queryRaw<Array<{ now: Date }>>`
        SELECT clock_timestamp() AS now
      `;
      return this.prisma.attachment.findMany({
        where: {
          processingState: 'pending',
          nextAttemptAt: { lte: now },
          attempts: { lt: MEDIA_POLICY.maxAttempts },
          messageId: { not: null },
        },
        orderBy: { nextAttemptAt: 'asc' },
        take: batchSize,
        include: { message: { include: { conversation: { include: { meta: true } } } } },
      });
    }, 'message-media:reconcile-scan');

    for (const row of rows) {
      await runWithTenant(row.tenantId, () => this.processRow(row));
    }
  }

  private async processRow(
    row: Prisma.AttachmentGetPayload<{
      include: { message: { include: { conversation: { include: { meta: true } } } } };
    }>,
  ): Promise<'processed' | 'noop'> {
    const tenantId = row.tenantId;
    const claimed = await this.prisma.$queryRaw<Array<{ attempts: number }>>(Prisma.sql`
      WITH claimed AS (
        UPDATE attachments
        SET processing_state = 'processing',
            locked_at = clock_timestamp(),
            attempts = attempts + 1
        WHERE id = ${row.id}::uuid
          AND tenant_id = ${tenantId}::uuid
          AND processing_state = 'pending'
          AND attempts = ${row.attempts}
        RETURNING attempts
      )
      SELECT attempts FROM claimed
    `);
    const generation = claimed[0]?.attempts;
    if (generation === undefined) return 'noop';

    const renewClaim = async (): Promise<boolean> => {
      const renewed = await this.prisma.$queryRaw<Array<{ lockedAt: Date }>>(Prisma.sql`
        UPDATE attachments
        SET locked_at = clock_timestamp()
        WHERE id = ${row.id}::uuid
          AND tenant_id = ${tenantId}::uuid
          AND processing_state = 'processing'
          AND attempts = ${generation}
          AND locked_at IS NOT NULL
          AND locked_at >= clock_timestamp() - make_interval(secs => ${MEDIA_POLICY.leaseMs / 1000})
        RETURNING locked_at AS "lockedAt"
      `);
      if (renewed.length === 0) {
        this.logOwnershipLost(row.id, generation);
        return false;
      }
      return true;
    };

    const ownershipWhere = {
      id: row.id,
      tenantId,
      processingState: 'processing',
      attempts: generation,
    };
    const finish = async (data: Prisma.AttachmentUpdateManyMutationInput): Promise<boolean> => {
      let owner = false;
      await withRealtimeTransaction(this.prisma, this.notifier, async (tx) => {
        const updated = await tx.attachment.updateMany({
          where: ownershipWhere,
          data: {
            ...data,
            processingState: 'stored',
            lockedAt: null,
            storedAt: new Date(),
            lastErrorCode: null,
          },
        });
        owner = updated.count === 1;
        if (owner && this.notifier?.isEnabled())
          await this.notifier.notifyCritical(tx, {
            eventId: randomUUID(),
            correlationId: row.id,
            schemaVersion: 1,
            eventType: CriticalEventType.ConversationUpdated,
            socketEventName: SocketEventName.ConversationUpdated,
            conversationId: row.message!.conversationId,
            occurredAt: new Date().toISOString(),
            source: 'message-media.service',
          });
      });
      if (!owner) {
        this.logOwnershipLost(row.id, generation);
        return false;
      }
      if (!this.notifier?.isEnabled())
        eventBus.emit('conversation.updated', {
          conversationId: row.message!.conversationId,
          action: 'message',
          occurredAt: new Date().toISOString(),
          triggeredBy: 'system',
        });
      return true;
    };
    try {
      const message = row.message;
      if (!message || !row.providerMediaId) throw new Error('MEDIA_REFERENCE_MISSING');
      const lineId = row.communicationLineId ?? message.conversation.meta?.communicationLineId;
      if (!lineId) throw new Error('MEDIA_LINE_MISSING');
      const key = this.storage.key(
        row.tenantId,
        lineId,
        message.conversationId,
        row.id,
        row.originalFilename ?? message.messageType,
      );
      if (!(await renewClaim())) return 'noop';
      // Deterministic object names recover a completed upload even if the DB commit
      // failed and the original Meta download URL has since expired.
      const recovered = await this.storage.recover(key, row.id);
      if (recovered) {
        if (!(await finish(recovered))) return 'noop';
        await this.evictCache(row.providerMediaId, lineId);
        return 'processed';
      }
      if (!(await renewClaim())) return 'noop';
      const stream = await this.provider.downloadMediaStream(
        row.providerMediaId,
        row.providerPhoneNumberId
          ? { lineExternalIdentifier: row.providerPhoneNumberId, allowDefault: false }
          : { lineId: lineId!, allowDefault: false },
      );
      if (!(await renewClaim())) return 'noop';
      const stored = await this.storage.put({
        key,
        attachmentId: row.id,
        stream,
        mimeType: row.mimeType,
        kind: message.messageType,
        expectedHash: (message.meta as { media?: { sha256?: string } }).media?.sha256,
      });
      if (
        !(await finish({
          ...stored,
          originalFilename: safeFilename(row.originalFilename ?? message.messageType),
        }))
      )
        return 'noop';
      await this.evictCache(row.providerMediaId, lineId);
      return 'processed';
    } catch (error) {
      const code =
        error instanceof GoogleProviderError || error instanceof GoogleConfigurationError
          ? error.code
          : /^MEDIA_[A-Z_0-9]+$/.test((error as Error).message)
            ? (error as Error).message
            : 'MEDIA_PROCESSING_FAILED';
      const permanent =
        error instanceof GoogleConfigurationError ||
        (error instanceof GoogleProviderError &&
          !error.retryable &&
          !error.code.endsWith('_FAILED')) ||
        (error as { statusCode?: number }).statusCode === 400 ||
        /MEDIA_HTTP_(400|401|403|404)|REJECTED|REFERENCE_MISSING|LINE_MISSING|SIZE_EXCEEDED|HASH_MISMATCH/.test(
          code,
        );
      const delayMs =
        Math.min(600000, 1000 * 2 ** generation) + Math.floor(Math.random() * 1000);
      const updated = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE attachments
        SET processing_state = ${permanent || generation >= MEDIA_POLICY.maxAttempts ? 'failed' : 'pending'},
            locked_at = NULL,
            last_error_code = ${code},
            next_attempt_at = clock_timestamp() + make_interval(secs => ${delayMs / 1000})
        WHERE id = ${row.id}::uuid
          AND tenant_id = ${tenantId}::uuid
          AND processing_state = 'processing'
          AND attempts = ${generation}
      `);
      if (updated !== 1) this.logOwnershipLost(row.id, generation);
    }
    return 'noop';
  }

  private logOwnershipLost(attachmentId: string, attempts: number): void {
    log('warn', 'media.ownership_lost', attachmentId, { attempts });
  }

  /**
   * GCS now holds the durable bytes, so the local copy is pure duplication.
   * Best-effort: the TTL/size sweep retries whatever this misses.
   */
  private async evictCache(providerMediaId: string, lineId: string): Promise<void> {
    try {
      await this.cache.delete(providerMediaId, lineId);
    } catch {
      // Never fail an archive because the cache entry could not be removed.
    }
  }
}
