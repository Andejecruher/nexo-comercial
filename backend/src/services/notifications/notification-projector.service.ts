import type { PrismaService } from '../prisma.service';
import { RealtimeDurableEvent, SocketEventName } from '../realtime/realtime-event.contracts';
import {
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
  resolveTenantMemberAuthorization,
  type TenantMemberAuthorization,
} from '../../repositories/tenant-membership.repository';

export type NotificationPrismaClient = Pick<
  PrismaService,
  'notification' | 'ticket' | 'tenantMembership'
>;

export interface ProjectedNotification {
  communicationLineId?: string;
  tenantId?: string;
  eventId: string;
  ticketId?: string;
  type: string;
  conversationId: string;
  occurredAt: Date;
  contactName?: string;
  phone?: string;
  messagePreview?: string;
  flowState?: string;
  channel?: string;
  priority?: string;
  departmentSlug?: string;
  assignedUserId?: string;
}

/**
 * Derives the notification-center entry a durable event would produce.
 * Mirrors the `emitAdminNotification` calls inside
 * `WebsocketGatewayService.emitDurableEvent` so the persisted projection
 * matches exactly what connected clients see live.
 *
 * `recipientUserId` is deliberately NOT derived here: it is resolved from
 * persisted authorization in `NotificationProjector.project` so a payload can
 * never address a notification to an arbitrary user.
 */
export function deriveNotification(event: RealtimeDurableEvent): ProjectedNotification | null {
  // Campaign progress (and any other non-conversation event) has no
  // notification-center projection.
  if (!event.conversationId) return null;
  const base = {
    ...(event.communicationLineId ? { communicationLineId: event.communicationLineId } : {}),
    // Ownership is derived from the durable envelope (conversation row), never
    // from the notification payload.
    ...(event.tenantId ? { tenantId: event.tenantId } : {}),
    eventId: event.eventId,
    ticketId: event.notificationPatch?.ticketId ?? event.ticketPatch?.id,
    conversationId: event.conversationId,
    occurredAt: new Date(event.occurredAt),
  };

  if (
    event.socketEventName === SocketEventName.ConversationMessageNew &&
    event.messagePatch?.direction === 'inbound'
  ) {
    return {
      ...base,
      type: 'message.received',
      contactName: event.notificationPatch?.contactName,
      phone: event.notificationPatch?.phone,
      messagePreview: event.notificationPatch?.messagePreview,
      flowState: event.notificationPatch?.flowState,
      channel: event.notificationPatch?.channel,
      priority: event.notificationPatch?.priority,
      departmentSlug: event.notificationPatch?.departmentSlug,
      assignedUserId: event.notificationPatch?.assignedUserId,
    };
  }

  if (event.socketEventName === SocketEventName.ConversationHandover) {
    return {
      ...base,
      type: 'conversation.handover',
      contactName: event.notificationPatch?.contactName,
      phone: event.notificationPatch?.phone,
      departmentSlug:
        event.notificationPatch?.departmentSlug ??
        event.conversationPatch?.assignedDept ??
        undefined,
      assignedUserId:
        event.inboxPatch?.assignedUserId ??
        event.conversationPatch?.assignedUserId ??
        event.notificationPatch?.assignedUserId ??
        undefined,
    };
  }

  if (
    [
      'ticket.created',
      'ticket.closed',
      'ticket.reopened',
      'ticket.assigned',
      'ticket.updated',
    ].includes(event.eventType)
  ) {
    return {
      ...base,
      type: event.eventType,
      contactName: event.notificationPatch?.contactName,
      phone: event.notificationPatch?.phone,
      departmentSlug: event.notificationPatch?.departmentSlug,
      assignedUserId: event.notificationPatch?.assignedUserId,
    };
  }
  return null;
}

function isTicketNotification(notification: ProjectedNotification): boolean {
  return notification.ticketId !== undefined || notification.type.startsWith('ticket.');
}

/**
 * Resolves who may receive a projected notification from persisted rows.
 *
 * Rules (fail closed):
 *  - A row without an owner is never delivered to a tenant feed.
 *  - Ticket notifications go to the ticket's current assignee only, and only
 *    while that user is an active member holding ticket read/manage. A
 *    reassigned ticket therefore stops delivering to the previous assignee.
 *  - Other tenant notifications go to the conversation assignee carried by the
 *    event, revalidated against active membership and messaging read.
 *  - A suspended user, revoked membership or removed permission yields NULL:
 *    the notification is retained as history but delivered to nobody.
 */
async function resolveRecipientUserId(
  client: NotificationPrismaClient,
  notification: ProjectedNotification,
): Promise<string | undefined> {
  const tenantId = notification.tenantId;
  if (!tenantId) return undefined;

  const authorized = (
    authorization: TenantMemberAuthorization | null,
    permission: readonly string[],
  ): boolean => {
    if (!authorization) return false;
    if (authorization.status !== 'active' || !authorization.userActive) return false;
    return permission.some((slug) => authorization.permissions.includes(slug));
  };

  if (isTicketNotification(notification) && notification.ticketId) {
    const ticket = await client.ticket.findUnique({
      where: { id: notification.ticketId },
      select: { tenantId: true, assignedUserId: true },
    });
    if (!ticket || ticket.tenantId !== tenantId || !ticket.assignedUserId) return undefined;
    const authorization = await resolveTenantMemberAuthorization(
      client,
      tenantId,
      ticket.assignedUserId,
    );
    // The membership id is not the user id; return the validated user.
    return authorized(authorization, [
      TENANT_TICKETS_READ_PERMISSION_SLUG,
      TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
    ])
      ? ticket.assignedUserId
      : undefined;
  }

  const candidate = notification.assignedUserId;
  if (!candidate) return undefined;
  const authorization = await resolveTenantMemberAuthorization(client, tenantId, candidate);
  return authorized(authorization, [TENANT_MESSAGING_READ_PERMISSION_SLUG])
    ? candidate
    : undefined;
}

/**
 * Persists notification-center entries derived from durable realtime events.
 * `createMany({ skipDuplicates: true })` keyed by the unique `event_id` makes
 * the projection idempotent under Pub/Sub redelivery — the same at-least-once
 * contract the realtime delivery itself relies on.
 *
 * Recipient selection happens inside the same transaction as the durable event
 * and the ticket mutation, so a notification can never claim a recipient that
 * the transaction did not authorize.
 */
export class NotificationProjector {
  constructor(private readonly prisma: NotificationPrismaClient) {}

  async project(event: RealtimeDurableEvent): Promise<void> {
    const notification = deriveNotification(event);
    if (!notification) return;

    const recipientUserId = await resolveRecipientUserId(this.prisma, notification);
    await this.prisma.notification.createMany({
      data: [{ ...notification, recipientUserId }],
      skipDuplicates: true,
    });
  }
}
