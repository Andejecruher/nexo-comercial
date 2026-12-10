import { AppError } from '../../utils/app-error';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { randomUUID } from 'crypto';
import { MetaApiError } from '../../utils/meta-error-parser';
import type { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import { CriticalEventType, SocketEventName } from '../realtime/realtime-event.contracts';
import { withRealtimeTransaction } from '../realtime/realtime-transaction';
import { eventBus } from './event-bus.service';
/**
 * OutboxProcessorService — consuming de eventos outbound (envíos a Meta).
 *
 * Request-driven: `enqueue` persiste el evento y (si hay Cloud Tasks) lo
 * despacha para que el worker lo procese vía `processEventById`. En modo
 * `polling` local, `start()` reclama lotes directamente de la tabla
 * `outbox_events` (sin colas Redis). Los reintentos los orquesta
 * `next_retry_at` + el reconciler: no hay re-enqueue interno.
 */
import { Prisma, type OutboxEvent } from '@prisma/client';
import { env } from '../../config/env.config';
import { QUEUE_CONFIG } from '../../config/messaging.constants';
import { MessageRepository } from '../../repositories/message.repository';
import {
  historicalPlatformMessagingScope,
  verifiedTenantMessagingScope,
} from '../../repositories/messaging-scope';
import {
  resolveTenantMemberAuthorization,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { WaOutboundMessage, WaSendMessageResponse } from '../../types/whatsapp.types';
import { startExclusiveInterval } from '../../utils/exclusive-interval';
import { prismaLogFields } from '../../utils/prisma-errors';
import { createStructuredLogger } from '../../utils/structured-logger';
import { PrismaService } from '../prisma.service';
import {
  BackgroundTaskDispatcher,
  BackgroundTaskResult,
} from '../tasks/cloud-tasks-dispatcher.service';
import { WhatsAppLineContext } from '../whatsapp/whatsapp-line-config.resolver';
import { WhatsAppProvider } from '../whatsapp/whatsapp.provider';
import { OutboxLineContext, parseOutboxPayload, serializeOutboxPayload } from './outbox-payload';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';

const log = createStructuredLogger('OutboxProcessor');
const QUEUE_LEASE_MS = 5 * 60_000;

const MISSING_WAMID_ERROR = 'Provider returned success without message id';

/** Raised when a worker discovers it no longer owns the outbox lease. */
class OutboxLeaseLostError extends Error {
  constructor() {
    super('OUTBOX_LEASE_LOST');
    this.name = 'OutboxLeaseLostError';
  }
}

interface OutboxWorkItem {
  outboxEventId: string;
  phone: string;
  waPayload: WaOutboundMessage;
  lineContext?: OutboxLineContext;
  retryCount: number;
  correlationId: string;
  wamid?: string;
  sendAttemptToken?: string;
}

type OutboxClaimRow = {
  id: string;
  phone: string;
  payload: Prisma.JsonValue;
  retryCount: number;
  idempotencyKey: string | null;
  wamid: string | null;
};

function extractProviderMessageId(response: WaSendMessageResponse): string | undefined {
  const id = response.messages?.[0]?.id;
  if (typeof id !== 'string') return undefined;
  const trimmed = id.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export class OutboxProcessorService {
  private isRunning = false;
  private processIntervalHandle: ReturnType<typeof setInterval> | undefined;
  private readonly pollIntervalMs: number;
  private readonly messageRepo: MessageRepository;
  private readonly realtimeNotifier?: RealtimeNotifier;
  private readonly tenantOutboundEnabled: () => boolean;
  private readonly tenantCapabilities?: TenantCapabilityService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsappProvider: WhatsAppProvider,
    private readonly taskDispatcher?: BackgroundTaskDispatcher,
    options: {
      pollIntervalMs?: number;
      realtimeNotifier?: RealtimeNotifier;
      tenantOutboundEnabled?: () => boolean;
      tenantCapabilities?: TenantCapabilityService;
    } = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? env.OUTBOX_POLL_INTERVAL_MS;
    this.realtimeNotifier = options.realtimeNotifier;
    this.tenantCapabilities = options.tenantCapabilities;
    this.tenantOutboundEnabled =
      options.tenantOutboundEnabled ?? (() => env.TENANT_OUTBOUND_MESSAGING_ENABLED);
    this.messageRepo = new MessageRepository(
      prisma,
      historicalPlatformMessagingScope('outbox-processor', 'write'),
    );
  }

  /** Dispatches an already committed outbox event. Never creates or mutates it. */
  async dispatchEvent(outboxEventId: string): Promise<void> {
    if (this.taskDispatcher) {
      await this.taskDispatcher.dispatchOutboxEvent(outboxEventId);
    }
  }

  async enqueue(
    phone: string,
    waPayload: WaOutboundMessage,
    idempotencyKey: string,
    conversationId?: string,
    lineContext?: OutboxLineContext,
  ): Promise<void> {
    const existing = await this.prisma.outboxEvent.findFirst({
      where: { idempotencyKey, tenantId: null },
    });
    if (existing) {
      log('debug', 'outbox.duplicate_ignored', idempotencyKey, {
        outboxEventId: existing.id,
      });

      if (this.taskDispatcher) {
        await this.taskDispatcher.dispatchOutboxEvent(existing.id);
      }
      return;
    }

    const outboxEvent = await this.prisma.outboxEvent.create({
      data: {
        phone,
        payload: serializeOutboxPayload(waPayload, lineContext) as object,
        idempotencyKey,
        conversationId,
      },
    });

    if (this.taskDispatcher) {
      await this.taskDispatcher.dispatchOutboxEvent(outboxEvent.id);
      return;
    }

    log('debug', 'outbox.enqueued', idempotencyKey, {
      outboxEventId: outboxEvent.id,
      dispatched: false,
    });
  }

  async processEventById(outboxEventId: string): Promise<BackgroundTaskResult> {
    const event = await this.prisma.outboxEvent.findUnique({ where: { id: outboxEventId } });
    if (!event) return 'not_found';
    if (['sent', 'dead_lettered'].includes(event.status)) return 'noop';
    if (
      event.status === 'sending' &&
      event.lockedAt &&
      event.lockedAt.getTime() > Date.now() - QUEUE_LEASE_MS
    ) {
      throw new Error('Outbox event is still being sent');
    }

    // Tenant-owned events never enter the historical path: they are resolved,
    // authorized and sent only with their persisted owner.
    if (event.tenantId) return this.processTenantEvent(event);

    const payload = parseOutboxPayload(event.payload);
    if (!payload) {
      await this.prisma.outboxEvent.updateMany({
        where: { id: outboxEventId, status: { in: ['pending', 'failed', 'sending'] } },
        data: {
          status: 'dead_lettered',
          lastError: 'Invalid persisted outbox payload',
          lockedAt: null,
          lockedBy: null,
        },
      });
      return 'processed';
    }

    const claimed = await this.claimOutboxEvent(outboxEventId, event.retryCount);
    if (!claimed) return 'noop';

    await this.processItem(
      {
        outboxEventId,
        phone: event.phone,
        waPayload: payload.waPayload,
        ...(payload.lineContext ? { lineContext: payload.lineContext } : {}),
        retryCount: event.retryCount,
        correlationId: event.idempotencyKey,
        ...(typeof event.wamid === 'string' && event.wamid.trim().length > 0
          ? { wamid: event.wamid.trim() }
          : {}),
      },
      true,
    );
    return 'processed';
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    this.processIntervalHandle = startExclusiveInterval(
      () => this.processNextBatch(),
      this.pollIntervalMs,
      (err: unknown) => {
        log('error', 'outbox.batch_failed', undefined, prismaLogFields(err));
      },
    );
    log('debug', 'outbox.worker_started');
  }

  stop(): void {
    if (this.processIntervalHandle) {
      clearInterval(this.processIntervalHandle);
      this.processIntervalHandle = undefined;
    }
    this.isRunning = false;
    log('debug', 'outbox.worker_stopped');
  }

  private async processNextBatch(): Promise<void> {
    const [items, tenantEventIds] = await Promise.all([
      this.claimDbBatch(),
      this.findTenantBatch(),
    ]);
    await Promise.allSettled([
      ...items.map((item) => this.processItem(item)),
      ...tenantEventIds.map((id) => this.processEventById(id)),
    ]);
  }

  private async processItem(item: OutboxWorkItem, propagateFailure = false): Promise<void> {
    const { outboxEventId, waPayload } = item;

    try {
      let checkpointedWamid = item.wamid?.trim() || undefined;
      if (!checkpointedWamid) {
        const attempt = await this.beginSendAttempt(outboxEventId);
        if (!attempt) {
          // Another execution already crossed the external-call boundary for
          // this row. Never resend: adopt a checkpointed wamid when present,
          // otherwise quarantine the ambiguous result.
          const fresh = await this.prisma.outboxEvent.findUnique({
            where: { id: outboxEventId },
            select: { wamid: true },
          });
          if (fresh?.wamid) checkpointedWamid = fresh.wamid;
          else {
            await this.quarantineUnresolvedAttempt(outboxEventId, item.correlationId);
            return;
          }
        } else {
          item.sendAttemptToken = attempt.token;
        }
      }
      const wamid = checkpointedWamid ?? (await this.sendAndCheckpoint(item, waPayload));

      if (!wamid) {
        log('error', 'outbox.missing_wamid', item.correlationId, { outboxEventId });
        await this.prisma.outboxEvent.updateMany({
          where: {
            id: outboxEventId,
            status: 'sending',
            ...(item.sendAttemptToken ? { sendAttemptToken: item.sendAttemptToken } : {}),
          },
          data: {
            status: 'dead_lettered',
            lastError: MISSING_WAMID_ERROR,
            nextRetryAt: null,
            lockedAt: null,
            lockedBy: null,
          },
        });
        return;
      }

      await this.prisma.$transaction(async (tx) => {
        await this.messageRepo.bindProviderMessageId(tx, {
          idempotencyKey: item.correlationId,
          wamid,
        });

        await tx.outboxEvent.updateMany({
          // The attempt token fences this write: a worker that lost the lease
          // can never overwrite the result of the execution that owns it.
          where: {
            id: outboxEventId,
            status: 'sending',
            ...(item.sendAttemptToken ? { sendAttemptToken: item.sendAttemptToken } : {}),
          },
          data: {
            status: 'sent',
            sentAt: new Date(),
            wamid,
            nextRetryAt: null,
            lockedAt: null,
            lockedBy: null,
          },
        });
      });
    } catch (err: unknown) {
      if (err instanceof AppError && err.code === 'WHATSAPP_WINDOW_CLOSED') {
        // The terminal state is written BEFORE the fence is cleared and is
        // conditional on the attempt token: a worker that lost its lease can
        // never clear another execution's fence nor overwrite its state.
        const closed = await this.prisma.outboxEvent.updateMany({
          where: {
            id: outboxEventId,
            status: 'sending',
            ...(item.sendAttemptToken ? { sendAttemptToken: item.sendAttemptToken } : {}),
          },
          data: { status: 'dead_lettered', lastError: err.code, lockedAt: null, lockedBy: null },
        });
        if (closed.count === 1 && item.sendAttemptToken)
          await this.clearSendAttempt(outboxEventId, item.sendAttemptToken);
        const message = await this.prisma.message.findUnique({
          where: { idempotencyKey: item.correlationId },
        });
        if (message)
          await this.prisma.messageStatus.create({
            data: {
              messageId: message.id,
              wamid: message.externalMessageId ?? item.correlationId,
              status: 'failed',
              timestamp: new Date(),
              errorTitle: err.message,
            },
          });
        return;
      }
      const errorMsg =
        err instanceof MetaApiError
          ? `META_${err.code}`
          : err instanceof Error
            ? err.name
            : 'OUTBOX_SEND_FAILED';
      log('error', 'outbox.item_failed', item.correlationId, {
        outboxEventId,
        retryCount: item.retryCount,
        errorType: err instanceof Error ? err.name : 'UnknownError',
      });

      const retryCount = item.retryCount + 1;
      const delaySeconds = QUEUE_CONFIG.RETRY_DELAYS_SECONDS[item.retryCount] ?? 600;
      const uncertain =
        err instanceof Error && ['AbortError', 'TimeoutError', 'TypeError'].includes(err.name);
      const terminal =
        uncertain ||
        retryCount > QUEUE_CONFIG.MAX_RETRIES ||
        (err instanceof MetaApiError && !err.retryable);
      const nextRetryAt = terminal
        ? null
        : new Date(Date.now() + delaySeconds * 1000 + Math.floor(Math.random() * 1000));

      const failureUpdate = {
        where: {
          id: outboxEventId,
          status: 'sending' as const,
          ...(item.sendAttemptToken ? { sendAttemptToken: item.sendAttemptToken } : {}),
        },
        data: {
          retryCount: { increment: 1 },
          lastError: errorMsg,
          status: terminal ? ('dead_lettered' as const) : ('failed' as const),
          nextRetryAt,
          lockedAt: null,
          lockedBy: null,
        },
      };

      if (terminal && this.realtimeNotifier) {
        let legacyConversationId: string | undefined;
        const deliveryState = uncertain ? 'uncertain' : 'failed';
        await withRealtimeTransaction(this.prisma, this.realtimeNotifier, async (tx) => {
          await tx.outboxEvent.updateMany(failureUpdate);
          const rows = await tx.$queryRaw<Array<{ conversationId: string }>>`
            UPDATE messages SET meta = jsonb_set(jsonb_set(meta, '{deliveryState}', to_jsonb(${deliveryState}::text)), '{deliveryErrorCode}', to_jsonb(${errorMsg}::text))
            WHERE idempotency_key = ${item.correlationId} RETURNING conversation_id AS "conversationId"`;
          const conversationId = rows[0]?.conversationId;
          if (!conversationId) return;
          if (this.realtimeNotifier?.isEnabled())
            await this.realtimeNotifier.notifyCritical(tx, {
              eventId: randomUUID(),
              correlationId: item.correlationId,
              schemaVersion: 1,
              eventType: CriticalEventType.ConversationUpdated,
              socketEventName: SocketEventName.ConversationUpdated,
              occurredAt: new Date().toISOString(),
              source: 'outbox-processor.service',
              conversationId,
            });
          else legacyConversationId = conversationId;
        });
        if (legacyConversationId)
          eventBus.emit('conversation.updated', {
            conversationId: legacyConversationId,
            action: 'message',
            occurredAt: new Date().toISOString(),
            triggeredBy: 'system',
          });
      } else {
        const failed = await this.prisma.outboxEvent.updateMany(failureUpdate);
        // Only a retry releases the fence, and only if this execution still
        // owned it. Terminal/uncertain outcomes keep the fence for
        // reconciliation.
        if (!terminal && failed.count === 1 && item.sendAttemptToken)
          await this.clearSendAttempt(outboxEventId, item.sendAttemptToken);
      }
      if (propagateFailure) throw err;
    }
  }

  // ── Tenant-owned execution path ─────────────────────────────────────────────

  /**
   * Processes one tenant-owned outbox event.
   *
   * Ownership, line and actor are rebuilt from persisted rows (never from the
   * JSON payload). Credentials are resolved for that line only, with
   * `allowDefault: false`, so a missing tenant configuration can never borrow
   * another line's credentials.
   */
  private async processTenantEvent(event: OutboxEvent): Promise<BackgroundTaskResult> {
    const tenantId = event.tenantId;
    if (!tenantId) return 'noop';

    // Module availability is a server-side operational condition, independent
    // from RBAC. When disabled, durable intents are parked (not sent); when it
    // returns, every authorization condition is revalidated before sending.
    if (!this.tenantOutboundEnabled()) {
      log('debug', 'outbox.tenant_paused_module_disabled', event.id, { tenantId });
      return 'noop';
    }
    // Per-tenant capability: a durable intent is parked (never sent) while the
    // tenant capability is disabled, and every authorization condition is
    // revalidated when it is enabled again. Internal reconciliation paths are
    // not gated here.
    if (
      this.tenantCapabilities &&
      !(await this.tenantCapabilities.isEnabledForTenant(
        tenantId,
        TENANT_CAPABILITY.messagingOutbound,
      ))
    ) {
      log('debug', 'outbox.tenant_paused_capability_disabled', event.id, { tenantId });
      return 'noop';
    }

    const payload = parseOutboxPayload(event.payload);
    if (!payload) {
      await this.terminateTenantEvent(event, 'Invalid persisted outbox payload', 'failed');
      return 'processed';
    }

    const claimed = await this.claimOutboxEvent(event.id, event.retryCount);
    if (!claimed) return 'noop';

    // Re-read after the claim: a previous owner may have crossed the external
    // call boundary and crashed before persisting the provider id.
    const claimedState = await this.prisma.outboxEvent.findUnique({
      where: { id: event.id },
      select: { wamid: true, sendAttemptedAt: true },
    });
    if (claimedState?.sendAttemptedAt && !claimedState.wamid) {
      await this.terminateTenantEvent(
        event,
        'OUTBOX_SEND_ATTEMPT_UNRESOLVED:UNCERTAIN',
        'uncertain',
      );
      return 'processed';
    }

    let attemptToken: string | undefined;
    if (!claimedState?.wamid) {
      const attempt = await this.beginSendAttempt(event.id);
      if (!attempt) {
        await this.terminateTenantEvent(
          event,
          'OUTBOX_SEND_ATTEMPT_UNRESOLVED:UNCERTAIN',
          'uncertain',
        );
        return 'processed';
      }
      attemptToken = attempt.token;
    }

    const ownership = await this.loadTenantOwnership(event, tenantId);
    if (!ownership.line) {
      const reason = ownership.revokedReason ?? 'OUTBOX_OWNERSHIP_MISMATCH';
      const outcome =
        reason === 'OUTBOX_OWNERSHIP_MISMATCH' ? 'failed' : 'cancelled';
      await this.terminateTenantEvent(event, reason, outcome, attemptToken);
      if (attemptToken) await this.clearSendAttempt(event.id, attemptToken);
      return 'processed';
    }
    const line = ownership.line;
    const recipientPhone = ownership.recipientPhone;
    if (
      !recipientPhone ||
      normalizePhoneForStorage(payload.waPayload.to) !== normalizePhoneForStorage(recipientPhone)
    ) {
      // The persisted intent must address the owner's contact. A tampered
      // payload can never redirect a tenant message to another number.
      await this.terminateTenantEvent(event, 'OUTBOX_RECIPIENT_MISMATCH', 'failed', attemptToken);
      if (attemptToken) await this.clearSendAttempt(event.id, attemptToken);
      return 'processed';
    }

    let wamid =
      typeof event.wamid === 'string' && event.wamid.trim().length > 0
        ? event.wamid.trim()
        : typeof claimedState?.wamid === 'string' && claimedState.wamid.trim().length > 0
          ? claimedState.wamid.trim()
          : undefined;

    try {
      if (!wamid) {
        const response = await this.whatsappProvider.send(payload.waPayload, {
          lineId: line.id,
          allowDefault: false,
          // A deactivated line or rotated credential must not be served from an
          // unexpired cache entry.
          bypassCache: true,
        });
        wamid = extractProviderMessageId(response);
        if (!wamid) {
          // The provider may have accepted the message even though the id was
          // not returned. Keep the attempt fence and quarantine as uncertain.
          await this.terminateTenantEvent(event, MISSING_WAMID_ERROR, 'uncertain');
          return 'processed';
        }
        // Checkpoint the provider id before the final transaction: a crash or
        // DB error afterwards must never cause a second external send.
        await this.prisma.outboxEvent.updateMany({
          where: {
            id: event.id,
            status: 'sending',
            ...(attemptToken ? { sendAttemptToken: attemptToken } : {}),
          },
          data: { wamid },
        });
      }

      const providerMessageId = wamid;
      await this.prisma.$transaction(async (tx) => {
        const finalized = await tx.outboxEvent.updateMany({
          // Token-fenced: a worker that lost the lease can never mark another
          // execution's event as sent.
          where: {
            id: event.id,
            status: 'sending',
            ...(attemptToken ? { sendAttemptToken: attemptToken } : {}),
          },
          data: {
            status: 'sent',
            sentAt: new Date(),
            wamid: providerMessageId,
            nextRetryAt: null,
            lockedAt: null,
            lockedBy: null,
          },
        });
        if (finalized.count === 0) throw new OutboxLeaseLostError();
        const scope = verifiedTenantMessagingScope(
          tenantId,
          'outbox.process_tenant',
          'write',
        );
        const repo = new MessageRepository(this.prisma, scope);
        await repo.bindProviderMessageId(tx, {
          idempotencyKey: event.idempotencyKey,
          wamid: providerMessageId,
        });
      });
    } catch (err: unknown) {
      if (err instanceof OutboxLeaseLostError) {
        // The provider already accepted the message and the wamid is
        // checkpointed; another owner finalizes it. Never resend.
        log('error', 'outbox.lease_lost', event.id, { outboxEventId: event.id });
        return 'processed';
      }
      if (wamid) {
        // The provider already accepted the message. Only the local checkpoint
        // failed; retry it without ever resending.
        await this.prisma.outboxEvent.updateMany({
          where: {
            id: event.id,
            status: 'sending',
            ...(attemptToken ? { sendAttemptToken: attemptToken } : {}),
          },
          data: {
            status: 'failed',
            lastError: 'OUTBOX_CHECKPOINT_FAILED',
            nextRetryAt: new Date(Date.now() + 60_000),
            lockedAt: null,
            lockedBy: null,
          },
        });
        return 'processed';
      }
      const definitive = err instanceof MetaApiError || err instanceof AppError;
      if (!definitive) {
        // Timeout, abort, network or unknown error: the provider may have
        // accepted the message. Never retry automatically.
        await this.terminateTenantEvent(
          event,
          `${err instanceof Error ? err.name : 'OUTBOX_SEND_FAILED'}:UNCERTAIN`,
          'uncertain',
          attemptToken,
        );
        return 'processed';
      }
      const retryScheduled = await this.handleTenantSendFailure(event, err, attemptToken);
      if (retryScheduled && attemptToken)
        await this.clearSendAttempt(event.id, attemptToken);
    }
    return 'processed';
  }

  private async loadTenantOwnership(
    event: OutboxEvent,
    tenantId: string,
  ): Promise<{
    line?: {
      id: string;
      isActive: boolean;
      channel: string;
      whatsappPhoneNumberId: string | null;
      whatsappAccessToken: string | null;
      whatsappAppSecret: string | null;
    };
    recipientPhone?: string | null;
    revokedReason?: string;
  }> {
    if (!event.messageId || !event.conversationId || !event.communicationLineId) {
      return { revokedReason: 'OUTBOX_OWNERSHIP_MISMATCH' };
    }

    const [tenant, line, message, conversation] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }),
      this.prisma.communicationLine.findFirst({
        where: { id: event.communicationLineId, tenantId },
        select: {
          id: true,
          isActive: true,
          channel: true,
          whatsappPhoneNumberId: true,
          whatsappAccessToken: true,
          whatsappAppSecret: true,
        },
      }),
      this.prisma.message.findFirst({
        where: { id: event.messageId, tenantId },
        select: { id: true, conversationId: true, meta: true },
      }),
      this.prisma.conversation.findFirst({
        where: { id: event.conversationId, tenantId },
        select: { id: true, communicationLineId: true, citizen: { select: { phone: true } } },
      }),
    ]);

    if (!message || !conversation || message.conversationId !== conversation.id) {
      return { revokedReason: 'OUTBOX_OWNERSHIP_MISMATCH' };
    }
    const messageLineId =
      message.meta && typeof message.meta === 'object' && !Array.isArray(message.meta)
        ? (message.meta as Record<string, unknown>).lineId
        : undefined;
    if (
      (typeof messageLineId === 'string' && messageLineId !== event.communicationLineId) ||
      (conversation.communicationLineId !== null &&
        conversation.communicationLineId !== event.communicationLineId)
    ) {
      return { revokedReason: 'OUTBOX_LINE_MISMATCH' };
    }
    if (!line) return { revokedReason: 'COMMUNICATION_LINE_NOT_FOUND' };
    if (tenant?.status !== 'active') return { revokedReason: 'TENANT_NOT_ACTIVE' };
    if (!line.isActive) return { revokedReason: 'COMMUNICATION_LINE_INACTIVE' };
    if (line.channel !== 'whatsapp') {
      return { revokedReason: 'COMMUNICATION_LINE_CHANNEL_INVALID' };
    }
    if (
      !line.whatsappPhoneNumberId ||
      !line.whatsappAccessToken ||
      !line.whatsappAppSecret
    ) {
      return { revokedReason: 'COMMUNICATION_LINE_NOT_CONFIGURED' };
    }
    if (event.actorUserId) {
      const authorization = await resolveTenantMemberAuthorization(
        this.prisma,
        tenantId,
        event.actorUserId,
      );
      if (!authorization || authorization.status !== 'active') {
        return { revokedReason: 'ACTOR_MEMBERSHIP_REVOKED' };
      }
      if (!authorization.userActive) {
        return { revokedReason: 'ACTOR_USER_INACTIVE' };
      }
      if (!authorization.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
        return { revokedReason: 'MESSAGING_SEND_PERMISSION_REVOKED' };
      }
    }
    return { line, recipientPhone: conversation.citizen.phone };
  }

  private async handleTenantSendFailure(
    event: OutboxEvent,
    err: unknown,
    attemptToken?: string,
  ): Promise<boolean> {
    const tenantId = event.tenantId ?? undefined;
    const errorCode: string =
      err instanceof MetaApiError
        ? `META_${err.code}`
        : err instanceof AppError
          ? (err.code ?? 'APP_ERROR')
          : err instanceof Error
            ? err.name
            : 'OUTBOX_SEND_FAILED';
    const uncertain =
      err instanceof Error && ['AbortError', 'TimeoutError', 'TypeError'].includes(err.name);
    const retryCount = event.retryCount + 1;
    const retryable =
      !uncertain &&
      !(err instanceof MetaApiError && !err.retryable) &&
      retryCount <= QUEUE_CONFIG.MAX_RETRIES;
    const delaySeconds = QUEUE_CONFIG.RETRY_DELAYS_SECONDS[event.retryCount] ?? 600;
    const nextRetryAt = retryable
      ? new Date(Date.now() + delaySeconds * 1000 + Math.floor(Math.random() * 1000))
      : null;

    log('error', 'outbox.tenant_item_failed', event.id, {
      tenantId,
      outboxEventId: event.id,
      retryCount: event.retryCount,
      errorType: err instanceof Error ? err.name : 'UnknownError',
      uncertain,
    });

    if (!retryable) {
      await this.terminateTenantEvent(
        event,
        uncertain ? `${errorCode}:UNCERTAIN` : errorCode,
        uncertain ? 'uncertain' : 'failed',
        attemptToken,
      );
      return false;
    }

    const retryUpdate = await this.prisma.outboxEvent.updateMany({
      where: {
        id: event.id,
        status: 'sending',
        ...(attemptToken ? { sendAttemptToken: attemptToken } : {}),
      },
      data: {
        status: 'failed',
        retryCount: { increment: 1 },
        lastError: errorCode,
        nextRetryAt,
        lockedAt: null,
        lockedBy: null,
      },
    });
    return retryUpdate.count === 1;
  }

  /**
   * Terminal transition for a tenant event. It never changes ownership and
   * never retries: an ambiguous external result stays marked uncertain until an
   * explicit reconciliation decides, instead of being resent blindly.
   */
  private async terminateTenantEvent(
    event: OutboxEvent,
    reason: string,
    outcome: 'failed' | 'uncertain' | 'cancelled',
    attemptToken?: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.outboxEvent.updateMany({
        where: {
          id: event.id,
          status: { in: ['pending', 'sending', 'failed'] },
          ...(attemptToken ? { sendAttemptToken: attemptToken } : {}),
        },
        data: {
          status: 'dead_lettered',
          lastError: reason,
          nextRetryAt: null,
          lockedAt: null,
          lockedBy: null,
        },
      });
      if (event.messageId && event.tenantId) {
        await tx.$executeRaw`
          UPDATE messages
          SET meta = meta || ${JSON.stringify({
            deliveryState: outcome,
            deliveryErrorCode: reason,
          })}::jsonb
          WHERE id = ${event.messageId}::uuid
            AND tenant_id = ${event.tenantId}::uuid
        `;
      }
    });
  }

  /**
   * Durable fence written immediately before the external provider call.
   *
   * The update is conditional on `wamid IS NULL AND send_attempted_at IS NULL`,
   * so exactly one execution can cross the boundary. If it returns null another
   * execution already did (possibly crashing afterwards), and the caller must
   * reconcile instead of sending again.
   */
  private async beginSendAttempt(outboxEventId: string): Promise<{ token: string } | null> {
    const token = randomUUID();
    const result = await this.prisma.outboxEvent.updateMany({
      where: { id: outboxEventId, wamid: null, sendAttemptedAt: null },
      data: { sendAttemptedAt: new Date(), sendAttemptToken: token },
    });
    return result.count === 1 ? { token } : null;
  }

  /** Clears the fence only for a definitive pre-acceptance failure. */
  private async clearSendAttempt(outboxEventId: string, token: string): Promise<void> {
    await this.prisma.outboxEvent.updateMany({
      where: { id: outboxEventId, sendAttemptToken: token, wamid: null },
      data: { sendAttemptedAt: null, sendAttemptToken: null },
    });
  }

  /**
   * Historical-path quarantine: the row stays owned by nobody (tenant NULL),
   * but it is never resent. The correlated message (if any) is marked uncertain.
   */
  private async quarantineUnresolvedAttempt(
    outboxEventId: string,
    correlationId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.outboxEvent.updateMany({
        where: { id: outboxEventId, wamid: null },
        data: {
          status: 'dead_lettered',
          lastError: 'OUTBOX_SEND_ATTEMPT_UNRESOLVED:UNCERTAIN',
          nextRetryAt: null,
          lockedAt: null,
          lockedBy: null,
        },
      });
      await tx.$executeRaw`
        UPDATE messages
        SET meta = jsonb_set(
          jsonb_set(meta, '{deliveryState}', to_jsonb('uncertain'::text)),
          '{deliveryErrorCode}', to_jsonb('OUTBOX_SEND_ATTEMPT_UNRESOLVED'::text)
        )
        WHERE idempotency_key = ${correlationId}
      `;
    });
  }

  private async sendAndCheckpoint(
    item: OutboxWorkItem,
    waPayload: WaOutboundMessage,
  ): Promise<string | undefined> {
    const resolvedLineContext = await this.resolveLineContext(item);
    if (waPayload.type !== 'template') {
      const event = await this.prisma.outboxEvent.findUnique({
        where: { id: item.outboxEventId },
        select: { conversationId: true },
      });
      const conversation = event?.conversationId
        ? { id: event.conversationId }
        : await this.prisma.conversation.findFirst({
            where: {
              isCanonical: true,
              communicationLineId: resolvedLineContext?.lineId ?? null,
              citizen: { phone: normalizePhoneForStorage(item.phone) },
            },
            select: { id: true },
          });
      if (!conversation || !(await this.messageRepo.customerWindow(conversation.id)).isOpen)
        throw new AppError('La ventana de atención ha expirado', 409, 'WHATSAPP_WINDOW_CLOSED');
    }
    const response = await this.whatsappProvider.send(waPayload, resolvedLineContext);
    const wamid = extractProviderMessageId(response);
    if (!wamid) return undefined;

    await this.prisma.outboxEvent.updateMany({
      where: { id: item.outboxEventId, status: 'sending' },
      data: { wamid },
    });

    return wamid;
  }

  private async claimDbBatch(): Promise<OutboxWorkItem[]> {
    const rows = await this.prisma.$queryRaw<OutboxClaimRow[]>(Prisma.sql`
      WITH eligible AS (
        SELECT oe.id
        FROM outbox_events oe
        WHERE oe.tenant_id IS NULL
          AND (
            oe.status = 'pending'
            OR (
              oe.status = 'failed'
              AND oe.retry_count <= ${QUEUE_CONFIG.MAX_RETRIES}
              AND (oe.next_retry_at IS NULL OR oe.next_retry_at <= now())
            )
            OR (
              oe.status = 'sending'
              AND (
                oe.locked_at IS NULL
                OR oe.locked_at <= now() - make_interval(secs => ${QUEUE_LEASE_MS / 1000})
              )
            )
          )
        ORDER BY oe.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT ${QUEUE_CONFIG.OUTBOX_BATCH_SIZE}
      )
      UPDATE outbox_events oe
      SET status = 'sending', locked_at = now(), locked_by = 'outbox-poller'
      FROM eligible
      WHERE oe.id = eligible.id
      RETURNING
        oe.id,
        oe.phone,
        oe.payload,
        oe.retry_count AS "retryCount",
        oe.idempotency_key AS "idempotencyKey",
        oe.wamid
    `);

    return rows.map((row) => {
      const parsed = parseOutboxPayload(row.payload);
      return {
        outboxEventId: row.id,
        phone: row.phone,
        waPayload: parsed?.waPayload ?? (row.payload as unknown as WaOutboundMessage),
        ...(parsed?.lineContext ? { lineContext: parsed.lineContext } : {}),
        retryCount: row.retryCount,
        correlationId: row.idempotencyKey ?? row.id,
        ...(typeof row.wamid === 'string' && row.wamid.trim().length > 0
          ? { wamid: row.wamid.trim() }
          : {}),
      };
    });
  }

  /**
   * Selects tenant-owned events that are eligible.
   *
   * Ownership and context are re-read by `processTenantEvent`, so this query
   * only returns ids: it never hands operational content from every tenant to a
   * single execution context. The atomic claim inside `processEventById`
   * arbitrates concurrency between workers.
   */
  private async findTenantBatch(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT oe.id
      FROM outbox_events oe
      WHERE oe.tenant_id IS NOT NULL
        AND (
          oe.status = 'pending'
          OR (
            oe.status = 'failed'
            AND oe.retry_count <= ${QUEUE_CONFIG.MAX_RETRIES}
            AND (oe.next_retry_at IS NULL OR oe.next_retry_at <= now())
          )
          OR (
            oe.status = 'sending'
            AND (
              oe.locked_at IS NULL
              OR oe.locked_at <= now() - make_interval(secs => ${QUEUE_LEASE_MS / 1000})
            )
          )
        )
      ORDER BY oe.created_at
      LIMIT ${QUEUE_CONFIG.OUTBOX_BATCH_SIZE}
    `);
    return rows.map((row) => row.id);
  }

  private async claimOutboxEvent(outboxEventId: string, retryCount: number): Promise<boolean> {
    const staleBefore = new Date(Date.now() - QUEUE_LEASE_MS);
    const claimResult = await this.prisma.outboxEvent.updateMany({
      where: {
        id: outboxEventId,
        retryCount,
        OR: [
          { status: { in: ['pending', 'failed'] } },
          {
            status: 'sending',
            OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
          },
        ],
      },
      data: {
        status: 'sending',
        lockedAt: new Date(),
        lockedBy: `worker-${process.pid}`,
      },
    });

    return claimResult.count === 1;
  }

  private async resolveLineContext(item: OutboxWorkItem): Promise<WhatsAppLineContext> {
    let lineId = item.lineContext?.lineId;
    let lineExternalIdentifier = item.lineContext?.lineExternalIdentifier;

    if (!lineId || !lineExternalIdentifier) {
      const outboxEvent = await this.prisma.outboxEvent.findUnique({
        where: { id: item.outboxEventId },
        select: { conversationId: true },
      });

      const conversationId = outboxEvent?.conversationId;

      if (conversationId) {
        type ConversationLineRow = {
          communicationLineId: string | null;
          externalIdentifier: string | null;
        };

        const rows = await this.prisma.$queryRaw<ConversationLineRow[]>(Prisma.sql`
          SELECT
            cm.communication_line_id AS "communicationLineId",
            cl.external_identifier AS "externalIdentifier"
          FROM conversation_meta cm
          LEFT JOIN communication_lines cl ON cl.id = cm.communication_line_id
          WHERE cm.conversation_id = ${conversationId}::uuid
          LIMIT 1
        `);

        const conversationLine = rows[0];

        if (!lineId && typeof conversationLine?.communicationLineId === 'string') {
          lineId = conversationLine.communicationLineId;
        }

        if (!lineExternalIdentifier && typeof conversationLine?.externalIdentifier === 'string') {
          lineExternalIdentifier = conversationLine.externalIdentifier;
        }
      }
    }

    return {
      ...(lineId ? { lineId } : {}),
      ...(lineExternalIdentifier ? { lineExternalIdentifier } : {}),
      allowDefault: true,
    };
  }
}
