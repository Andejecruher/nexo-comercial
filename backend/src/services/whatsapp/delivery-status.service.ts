import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PrismaService } from '../prisma.service';
import { MessageRepository } from '../../repositories/message.repository';
import { verifiedTenantMessagingScope } from '../../repositories/messaging-scope';
import type { ParsedWebhookStatus } from '../../utils/wa-message-parser';
import { withRealtimeTransaction } from '../realtime/realtime-transaction';
import type { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import {
  CriticalEventType,
  SocketEventName,
  type RealtimeDurableEvent,
} from '../realtime/realtime-event.contracts';
import { eventBus } from '../events/event-bus.service';
import { startExclusiveInterval } from '../../utils/exclusive-interval';
import { projectCampaignDelivery } from '../campaigns/campaign-delivery';

export const DELIVERY_STATUS_RECONCILE_BATCH_SIZE = 50;
export const DELIVERY_STATUS_CRON_RECONCILE_BATCH_SIZE = 200;

/**
 * Applies WhatsApp delivery receipts (sent/delivered/read/failed).
 *
 * A receipt is only authoritative for the line that received it. The line is
 * resolved from the webhook's `metadata.phone_number_id`, its tenant is derived
 * from the persisted line row, and the message lookup is scoped to that tenant
 * and that line. A webhook for line A can never mutate a message owned by line
 * B (even inside the same tenant), and an unknown/inactive line has no effect.
 */
export class DeliveryStatusService {
  constructor(
    private readonly prisma: PrismaService,
    /** Explicit historical scope, used only for lines that have no tenant. */
    private readonly historicalRepository: MessageRepository,
    private readonly notifier?: RealtimeNotifier,
  ) {}

  private async repositoryFor(
    phoneNumberId: string,
  ): Promise<{ repository: MessageRepository; lineId: string; tenantId: string | null } | null> {
    if (!phoneNumberId) return null;
    const line = await this.prisma.communicationLine.findFirst({
      where: { whatsappPhoneNumberId: phoneNumberId },
      select: { id: true, tenantId: true, isActive: true },
    });
    // Unknown and deactivated lines fail closed: no default tenant/line.
    if (!line || !line.isActive) return null;
    if (line.tenantId) {
      return {
        repository: new MessageRepository(
          this.prisma,
          verifiedTenantMessagingScope(line.tenantId, 'webhook.delivery_status', 'write'),
        ),
        lineId: line.id,
        tenantId: line.tenantId,
      };
    }
    return { repository: this.historicalRepository, lineId: line.id, tenantId: null };
  }

  async apply(statuses: ParsedWebhookStatus[]): Promise<boolean> {
    let complete = true;
    for (const status of statuses) {
      try {
        const resolved = await this.repositoryFor(status.phoneNumberId);
        if (!resolved) {
          complete = false;
          continue;
        }
        let legacy: RealtimeDurableEvent | undefined;
        await withRealtimeTransaction(this.prisma, this.notifier, async (tx) => {
          const outcome = await resolved.repository.upsertStatusInTransaction(tx, {
            wamid: status.wamid,
            status: status.status,
            timestamp: new Date(Number(status.timestamp) * 1000),
            errorCode: status.errorCode,
            errorTitle: status.errorTitle,
            communicationLineId: resolved.lineId,
          });
          if (!outcome) {
            complete = false;
            return;
          }
          if (!outcome.created) return;
          // Project the verified provider evidence onto the owning campaign
          // recipient in the same transaction. Unknown wamids are not guessed:
          // the durable webhook log stays retryable until the intent exists.
          if (resolved.tenantId) {
            const projected = await projectCampaignDelivery(tx as Prisma.TransactionClient, {
              tenantId: resolved.tenantId,
              lineId: resolved.lineId,
              wamid: status.wamid,
              status: status.status,
              timestamp: new Date(Number(status.timestamp) * 1000),
              errorCode: status.errorCode,
              errorTitle: status.errorTitle,
            });
            // Campaign progress is a separate, minimal event routed to the
            // campaign room of the persisted tenant. It never carries the
            // message payload, phone or media.
            if (
              projected.applied &&
              projected.campaignId &&
              projected.executionId &&
              projected.recipientId &&
              projected.status &&
              projected.dispatchState &&
              this.notifier?.isEnabled()
            ) {
              await this.notifier.notifyCritical(tx as Prisma.TransactionClient, {
                eventId: randomUUID(),
                correlationId: `campaign:${projected.campaignId}:recipient:${projected.recipientId}`,
                schemaVersion: 1,
                eventType: CriticalEventType.CampaignProgress,
                socketEventName: SocketEventName.CampaignProgress,
                occurredAt: new Date().toISOString(),
                source: 'delivery-status.service',
                campaignId: projected.campaignId,
                campaignPatch: {
                  campaignId: projected.campaignId,
                  executionId: projected.executionId,
                  recipientId: projected.recipientId,
                  status: projected.status,
                  dispatchState: projected.dispatchState as
                    | 'queued'
                    | 'sending'
                    | 'accepted'
                    | 'finished'
                    | 'uncertain',
                  occurredStatus: status.status,
                },
              });
            }
          }
          const event: RealtimeDurableEvent = {
            eventId: randomUUID(),
            correlationId: status.wamid,
            schemaVersion: 1,
            eventType: CriticalEventType.MessageStatusChanged,
            socketEventName: SocketEventName.MessageStatusChanged,
            occurredAt: new Date().toISOString(),
            source: 'webhook.controller',
            conversationId: outcome.conversationId,
            messageStatusPatch: {
              messageId: outcome.messageId,
              providerMessageId: outcome.wamid,
              status: outcome.status,
              timestamp: outcome.timestamp.toISOString(),
            },
          };
          if (this.notifier?.isEnabled()) await this.notifier.notifyCritical(tx, event);
          else legacy = event;
        });
        if (legacy) eventBus.emit('message.status.changed', legacy);
      } catch {
        complete = false;
      }
    }
    return complete;
  }

  start(): () => void {
    const timer = startExclusiveInterval(
      () => this.reconcile(),
      5000,
      () => console.error('[DeliveryStatus] Reconciliation failed'),
    );
    timer.unref();
    return () => clearInterval(timer);
  }

  async reconcile(batchSize = DELIVERY_STATUS_RECONCILE_BATCH_SIZE): Promise<void> {
    const logs = await this.prisma.webhookEventLog.findMany({
      where: {
        processedOk: false,
        errorMessage: null,
        rawPayload: { path: ['kind'], equals: 'delivery-receipts-v1' },
      },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });
    for (const log of logs) {
      const payload = log.rawPayload as unknown as {
        statuses: ParsedWebhookStatus[];
        attempts: number;
        nextAttemptAt?: number;
      };
      if (payload.nextAttemptAt && payload.nextAttemptAt > Date.now()) continue;
      const complete = await this.apply(payload.statuses);
      const attempts = payload.attempts + 1;
      await this.prisma.webhookEventLog.updateMany({
        where: {
          id: log.id,
          processedOk: false,
          rawPayload: { equals: log.rawPayload as Prisma.InputJsonValue },
        },
        data: complete
          ? { processedOk: true }
          : attempts >= 10
            ? { errorMessage: 'DELIVERY_RECONCILIATION_EXHAUSTED' }
            : {
                rawPayload: {
                  ...payload,
                  attempts,
                  nextAttemptAt: Date.now() + Math.min(600000, 1000 * 2 ** attempts),
                } as unknown as Prisma.InputJsonValue,
              },
      });
    }
  }
}
