import { InboxEvent, MessageType, Prisma } from '@prisma/client';
import { env } from '../../config/env.config';
import { PRISMA_INTERACTIVE_TRANSACTION_OPTIONS } from '../../database/transaction-options';
import { CitizenRepository } from '../../repositories/citizen.repository';
import {
  historicalPlatformCrmScope,
  verifiedTenantCrmScope,
  type CrmRepositoryScope,
} from '../../repositories/crm-scope';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { MessageRepository } from '../../repositories/message.repository';
import {
  historicalPlatformMessagingScope,
  infrastructureMessagingScope,
  verifiedTenantMessagingScope,
  type MessagingRepositoryScope,
} from '../../repositories/messaging-scope';
import { ParsedWebhookMessage, extractMessageText } from '../../utils/wa-message-parser';
import { AppError } from '../../utils/app-error';
import { inboundContent, internalMessageType } from '../message-content';
import { PrismaService } from '../prisma.service';
import {
  buildConversationUpdatedEvent,
  buildMessageCreatedEvent,
} from '../realtime/message-event.builder';
import { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import { withRealtimeTransaction } from '../realtime/realtime-transaction';
import { TicketService } from '../tickets/ticket.service';
import {
  historicalPlatformTicketScope,
  verifiedTenantTicketScope,
} from '../../repositories/ticket-scope';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import { InboundWorkflowEventProducer } from '../workflows/inbound-workflow-event.producer';

/**
 * Derives the ingestion scope from the verified receiving line.
 * - Tenant-owned line → verified tenant scope (citizen/conversation/message get
 *   that tenant).
 * - Legacy line without tenant → explicit historical scope (NULL rows only).
 * The webhook payload never contributes tenant identity.
 */
function scopeForLine(lineTenantId: string | null, lineId: string): CrmRepositoryScope {
  return lineTenantId
    ? verifiedTenantCrmScope(lineTenantId, `inbound-ingestion:${lineId}`)
    : historicalPlatformCrmScope(`inbound-ingestion.legacy-line:${lineId}`);
}

/**
 * Messaging ownership follows the same verified line, never the payload. The
 * inbound writer needs the write capability because it creates the message.
 */
function messagingScopeForLine(
  lineTenantId: string | null,
  lineId: string,
): MessagingRepositoryScope {
  return lineTenantId
    ? verifiedTenantMessagingScope(lineTenantId, `inbound-ingestion:${lineId}`, 'write')
    : historicalPlatformMessagingScope(`inbound-ingestion.legacy-line:${lineId}`, 'write');
}

/** Persists visible state before the debounce/AI turn. No AI dependencies. */
export class InboundIngestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: RealtimeNotifier,
    private readonly tickets: TicketService,
    private readonly capabilities?: TenantCapabilityService,
  ) {}

  async ingest(input: ParsedWebhookMessage, correlationId: string): Promise<InboxEvent> {
    // Retry the entire transaction: a unique violation aborts PostgreSQL's TX.
    for (let attempt = 0; ; attempt++) {
      try {
        return await withRealtimeTransaction(
          this.prisma,
          this.notifier,
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'inbound:' + input.phone}, 0))`;
            const db = tx as unknown as PrismaService;
            // Resolve the receiving line BEFORE any write. Tenant identity comes
            // from this verified row, never from the payload.
            const lineRepo = new ConversationRepository(
              db,
              infrastructureMessagingScope(`inbound-ingestion.line:${input.wamid}`),
            );
            const line = await lineRepo.resolveInboundLine(input.phoneNumberId);
            if (!line) {
              throw new AppError(
                'Línea receptora desconocida o inactiva',
                409,
                'UNKNOWN_COMMUNICATION_LINE',
              );
            }
            const tenantId = line.tenantId;
            const scope = scopeForLine(tenantId, line.id);
            const messagingScope = messagingScopeForLine(tenantId, line.id);
            const conversations = new ConversationRepository(db, messagingScope);
            const inbox = await tx.inboxEvent.upsert({
              where: { wamid: input.wamid },
              update: {},
              create: {
                wamid: input.wamid,
                phone: input.phone,
                payload: input as unknown as Prisma.InputJsonValue,
                idempotencyKey: input.wamid,
                correlationId,
                tenantId,
                communicationLineId: line.id,
              },
            });
            if (inbox.tenantId && inbox.tenantId !== tenantId) {
              throw new AppError(
                'El evento ya pertenece a otro tenant',
                409,
                'INBOX_TENANT_MISMATCH',
              );
            }
            if (inbox.communicationLineId && inbox.communicationLineId !== line.id) {
              throw new AppError(
                'El evento ya pertenece a otra línea',
                409,
                'INBOX_LINE_MISMATCH',
              );
            }
            if (inbox.ingestedAt) return inbox;
            // Tenant status and inbound capability are operational conditions:
            // the durable event is kept with its owner, but no consumer runs.
            if (tenantId) {
              const tenant = await tx.tenant.findUnique({
                where: { id: tenantId },
                select: { status: true },
              });
              if (tenant?.status !== 'active') return inbox;
            }
            if (
              tenantId &&
              this.capabilities &&
              !(await this.capabilities.isEnabledForTenant(
                tenantId,
                TENANT_CAPABILITY.messagingInbound,
              ))
            ) {
              return inbox;
            }
            const messages = new MessageRepository(db, messagingScope);
            const existing = await messages.findByExternalId(input.message.id, tenantId);
            if (existing) {
              const ingested = await tx.inboxEvent.update({
                where: { id: inbox.id },
                data: { ingestedAt: new Date(), messageId: existing.id, correlationId },
              });
              // A replay of an already persisted message is still allowed to
              // settle its durable event candidate; the producer is idempotent.
              await this.produceInboundEvent(tx, ingested.id, existing.id);
              return ingested;
            }
            const citizen = await new CitizenRepository(db).findOrCreate(
              input.phone,
              input.profileName,
              scope,
            );
            const conversation = await conversations.findOrCreateCanonical(citizen.id, {
              communicationLineId: line.id,
              tenantId,
            });
            const context = await conversations.getConversationContext(conversation.id);
            // Ticket availability is a commercial capability, independent from
            // inbound messaging. When it is disabled (or no capability service
            // is wired, which is default-deny) the message is still persisted
            // with its tenant owner, but no ticket is created, attached or
            // announced. Legacy lines without a tenant keep the historical
            // behaviour: they are not a tenant's commercial module.
            const ticketsAvailable =
              tenantId === null ||
              (this.capabilities !== undefined &&
                (await this.capabilities.isEnabledForTenant(
                  tenantId,
                  TENANT_CAPABILITY.tickets,
                )));
            let ticketService: TicketService | undefined;
            let ticketId: string | undefined;
            if (ticketsAvailable) {
              const ticketScope = tenantId
                ? verifiedTenantTicketScope(tenantId, 'inbound-ingestion', 'write')
                : historicalPlatformTicketScope('inbound-ingestion', 'write');
              ticketService = this.tickets.forScope(ticketScope).inTransaction(tx, correlationId);
              ticketId = (
                await ticketService.getOrCreateActiveTicket(conversation.id, citizen.id)
              ).ticket.id;
            }
            const message = await messages.createInTransaction(tx, {
              conversationId: conversation.id,
              ...(ticketId ? { ticketId } : {}),
              body: extractMessageText(input.message) ?? '',
              direction: 'inbound',
              messageType: this.messageType(input.message.type),
              externalMessageId: input.message.id,
              meta: {
                ...inboundContent(input.message, input.phoneNumberId),
                ...(line ? { lineId: line.id } : {}),
              },
            });
            if (ticketId && ticketService) {
              await ticketService.attachMessageToTicket(ticketId, message.id);
            }
            const ingested = await tx.inboxEvent.update({
              where: { id: inbox.id },
              data: { ingestedAt: new Date(), messageId: message.id, correlationId },
            });
            // Same transaction as the message: a crash before commit leaves
            // neither; a crash after commit leaves both. There is no in-memory
            // post-commit delivery step.
            await this.produceInboundEvent(tx, ingested.id, message.id);
            {
              const snapshot = {
                contactName: citizen.name ?? undefined,
                phone: input.phone,
                flowState: context?.meta?.flowState ?? 'BOT_FLOW',
                channel: context?.channel,
                departmentSlug: context?.meta?.departmentSlug ?? undefined,
                assignedUserId: context?.assignedUserId ?? undefined,
                // Línea resuelta desde el webhook (phoneNumberId) y enlazada arriba.
                communicationLineId: line?.id,
              };
              const received = buildMessageCreatedEvent(
                message,
                conversation.id,
                correlationId,
                message.createdAt.toISOString(),
                snapshot,
              );
              if (ticketId) {
                received.notificationPatch = { ...received.notificationPatch!, ticketId };
              }
              await this.notifier.notifyCritical(tx, received);
              await this.notifier.notifyCritical(
                tx,
                buildConversationUpdatedEvent(
                  conversation.id,
                  correlationId,
                  message.createdAt.toISOString(),
                  snapshot.flowState,
                  message,
                  snapshot,
                ),
              );
            }
            return ingested;
          },
          PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
        );
      } catch (error) {
        if (attempt >= 2 || !['P2002', 'P2034'].includes((error as { code?: string }).code ?? ''))
          throw error;
      }
    }
  }

  /**
   * Writes the inbound event candidate in the caller's transaction. The
   * producer derives tenant, line, conversation, message and external identity
   * from persisted rows; this method passes only their ids.
   */
  private async produceInboundEvent(
    tx: Prisma.TransactionClient,
    inboxEventId: string,
    messageId: string,
  ): Promise<void> {
    await new InboundWorkflowEventProducer().produceFromPersistedMessage(tx, {
      inboxEventId,
      messageId,
    });
  }

  private messageType(type: string): MessageType {
    return internalMessageType(type);
  }
}

export function eagerIngestionEnabled(): boolean {
  return env.REALTIME_DURABLE_ENABLED && env.INBOUND_EAGER_INGESTION_ENABLED;
}
