import { ConversationChannel, MessageDirection, MessageType } from '@prisma/client';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { MessageRepository } from '../../repositories/message.repository';
import { tenantMessagingScope } from '../../repositories/messaging-scope';
import { TENANT_MESSAGING_SEND_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import type { TenantContext } from '../tenants/tenant-context.service';
import type { PrismaService } from '../prisma.service';
import type { OutboxProcessorService } from '../events/outbox-processor.service';
import {
  OutboxQueueSaturatedError,
  type OutboxAdmissionService,
} from '../events/outbox-admission.service';
import { serializeOutboxPayload } from '../events/outbox-payload';
import type { WaTextOutbound } from '../../types/whatsapp.types';
import { AppError } from '../../utils/app-error';
import { createStructuredLogger } from '../../utils/structured-logger';
import type { TenantOutboundMessagingGate } from './tenant-messaging-availability';

const log = createStructuredLogger('TenantOutboundMessaging');
const MAX_TEXT_LENGTH = 4096;

export interface TenantOutboundSendInput {
  context: Extract<TenantContext, { kind: 'tenant' }>;
  conversationId: string;
  body: string;
  idempotencyKey: string;
}

export interface TenantOutboundSendResult {
  messageId: string;
  outboxEventId: string;
  isReplay: boolean;
}

/**
 * Idempotency keys are stored scoped by tenant.
 *
 * `messages.idempotency_key` and the outbox partition are unique per owner, so
 * prefixing the persisted key keeps two companies that chose the same client key
 * from colliding (and from learning about each other's keys through a conflict).
 */
export function tenantScopedIdempotencyKey(tenantId: string, clientKey: string): string {
  return `tenant:${tenantId}:${clientKey}`;
}

/**
 * Authorized outbound send for tenant-owned messaging (Phase 2.4F).
 *
 * Every condition is derived from server state:
 *   TenantContext (JWT + membership) → tenant status → membership status →
 *   send permission → module availability → conversation ownership → line
 *   ownership/configuration → idempotency → one transaction that persists the
 *   message and its outbox intent together.
 *
 * It never reads a tenant id from the request and never falls back to a
 * historical/default communication line.
 */
export class TenantOutboundMessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outboxProcessor: Pick<OutboxProcessorService, 'dispatchEvent'>,
    private readonly gate: TenantOutboundMessagingGate,
    private readonly outboxAdmission?: OutboxAdmissionService,
  ) {}

  async send(input: TenantOutboundSendInput): Promise<TenantOutboundSendResult> {
    this.gate.assertEnabled();
    this.assertAuthorizedContext(input.context);
    const body = this.assertBody(input.body);
    const clientKey = this.assertIdempotencyKey(input.idempotencyKey);
    const tenantId = input.context.tenantId;
    const scopedKey = tenantScopedIdempotencyKey(tenantId, clientKey);

    const conversations = new ConversationRepository(
      this.prisma,
      tenantMessagingScope(input.context, 'read'),
    );
    const conversation = await conversations.getConversationContext(input.conversationId);
    if (!conversation) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }
    const phone = conversation.citizen.phone;
    if (!phone) {
      throw new AppError('Conversation has no contact phone', 409, 'CONVERSATION_PHONE_MISSING');
    }
    const lineId = conversation.communicationLineId ?? conversation.meta?.communicationLineId;
    if (!lineId) {
      throw new AppError(
        'Conversation has no communication line',
        409,
        'CONVERSATION_LINE_REQUIRED',
      );
    }
    await this.assertUsableLine(tenantId, lineId);

    const payload: WaTextOutbound = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phone,
      type: 'text',
      text: { body },
    };
    const lineContext = { lineId };
    const messages = new MessageRepository(
      this.prisma,
      tenantMessagingScope(input.context, 'send'),
    );

    const persisted = await this.prisma.$transaction(async (tx) => {
      // Serializes the same tenant + client key before any insert. The partial
      // unique indexes are the final arbiter if the lock is bypassed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scopedKey}, 0))`;

      const replay = await tx.message.findFirst({
        where: { idempotencyKey: scopedKey, tenantId },
        select: {
          id: true,
          conversationId: true,
          sendByUserId: true,
          body: true,
        },
      });
      if (replay) {
        if (
          replay.conversationId !== input.conversationId ||
          replay.sendByUserId !== input.context.userId ||
          replay.body !== body
        ) {
          throw new AppError(
            'Idempotency key was already used with a different request',
            409,
            'IDEMPOTENCY_KEY_REUSED',
          );
        }
        const event = await tx.outboxEvent.findFirst({
          where: { tenantId, idempotencyKey: scopedKey },
          select: { id: true },
        });
        if (!event) {
          throw new AppError(
            'Outbound intent is incomplete for this idempotency key',
            409,
            'OUTBOUND_INTENT_INCONSISTENT',
          );
        }
        return { messageId: replay.id, outboxEventId: event.id, isReplay: true };
      }

      // Atomic queue admission: the count and the insert share this
      // transaction under a per-tenant advisory lock, so two concurrent
      // producers can never exceed the configured depth. A replay above never
      // reaches this point.
      if (this.outboxAdmission) {
        try {
          await this.outboxAdmission.assertTenantCapacity(tx, tenantId);
        } catch (error) {
          if (error instanceof OutboxQueueSaturatedError) {
            throw new AppError(
              'Outbound queue is saturated for this workspace; retry later',
              429,
              error.code,
            );
          }
          throw error;
        }
      }

      const message = await messages.createInTransaction(tx, {
        conversationId: input.conversationId,
        body,
        direction: MessageDirection.outbound,
        messageType: MessageType.text,
        idempotencyKey: scopedKey,
        sendByUserId: input.context.userId,
        meta: { lineId, clientIdempotencyKey: clientKey },
      });

      const event = await tx.outboxEvent.create({
        data: {
          tenantId,
          conversationId: input.conversationId,
          messageId: message.id,
          communicationLineId: lineId,
          actorUserId: input.context.userId,
          correlationId: scopedKey,
          phone,
          idempotencyKey: scopedKey,
          payload: serializeOutboxPayload(payload, lineContext) as object,
        },
        select: { id: true },
      });

      return { messageId: message.id, outboxEventId: event.id, isReplay: false };
    });

    // Dispatch is an optimization: the committed outbox row is recoverable by
    // the reconciler/poller, so a Cloud Tasks failure never loses the intent.
    try {
      await this.outboxProcessor.dispatchEvent(persisted.outboxEventId);
    } catch {
      log('warn', 'outbound.dispatch_deferred', persisted.outboxEventId, { tenantId });
    }

    return persisted;
  }

  private assertAuthorizedContext(context: TenantContext): void {
    if (context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    if (context.membershipStatus !== 'active' || context.tenantStatus !== 'active') {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
    if (!context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
  }

  private assertBody(body: unknown): string {
    if (typeof body !== 'string') {
      throw new AppError('Message body is required', 422, 'INVALID_MESSAGE_BODY');
    }
    const trimmed = body.trim();
    if (trimmed.length === 0 || body.length > MAX_TEXT_LENGTH) {
      throw new AppError('Invalid message body', 422, 'INVALID_MESSAGE_BODY');
    }
    return body;
  }

  private assertIdempotencyKey(key: unknown): string {
    if (typeof key !== 'string') {
      throw new AppError('Idempotency-Key is required', 422, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const trimmed = key.trim();
    // Scope prefix + key must fit the 255-char persisted column.
    if (trimmed.length < 8 || trimmed.length > 200) {
      throw new AppError('Invalid Idempotency-Key', 422, 'INVALID_IDEMPOTENCY_KEY');
    }
    return trimmed;
  }

  private async assertUsableLine(tenantId: string, lineId: string): Promise<void> {
    const line = await this.prisma.communicationLine.findFirst({
      where: { id: lineId, tenantId },
      select: {
        id: true,
        isActive: true,
        channel: true,
        whatsappPhoneNumberId: true,
        whatsappAccessToken: true,
        whatsappAppSecret: true,
      },
    });
    if (!line) {
      // No existence leak: for this tenant the line simply is not available.
      throw new AppError(
        'Communication line is not available',
        409,
        'COMMUNICATION_LINE_NOT_AVAILABLE',
      );
    }
    if (!line.isActive) {
      throw new AppError('Communication line is inactive', 409, 'COMMUNICATION_LINE_INACTIVE');
    }
    if (line.channel !== ConversationChannel.whatsapp) {
      throw new AppError(
        'Communication line is not a WhatsApp line',
        409,
        'COMMUNICATION_LINE_CHANNEL_INVALID',
      );
    }
    if (
      !line.whatsappPhoneNumberId ||
      !line.whatsappAccessToken ||
      !line.whatsappAppSecret
    ) {
      // Missing tenant configuration never falls back to another line.
      throw new AppError(
        'Communication line is not configured',
        409,
        'COMMUNICATION_LINE_NOT_CONFIGURED',
      );
    }
  }
}
