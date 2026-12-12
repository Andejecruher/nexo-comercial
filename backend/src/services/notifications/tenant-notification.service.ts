import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { PrismaService } from '../prisma.service';
import type { TenantContext } from '../tenants/tenant-context.service';
import { AppError } from '../../utils/app-error';

export type TenantOperationalContext = Extract<TenantContext, { kind: 'tenant' }>;

export interface TenantNotificationDto {
  id: string;
  type: string;
  ticketId: string;
  conversationId: string | null;
  departmentSlug: string | null;
  priority: string | null;
  occurredAt: string;
  createdAt: string;
  readAt: string | null;
}

const CursorSchema = z.object({ at: z.string().datetime(), id: z.string().uuid() });

function decodeCursor(cursor: string): { at: Date; id: string } {
  try {
    const parsed = CursorSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown,
    );
    return { at: new Date(parsed.at), id: parsed.id };
  } catch {
    throw new AppError('Invalid notification cursor', 400, 'INVALID_NOTIFICATION_CURSOR');
  }
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ at: at.toISOString(), id })).toString('base64url');
}

/**
 * Tenant-scoped private notification feed for ticket notifications.
 *
 * Three independent conditions are required for every row, on every request:
 *  1. owner:       notification.tenant_id = selected workspace
 *  2. recipient:   notification.recipient_user_id = authenticated user
 *  3. revalidation: the ticket still belongs to that tenant and is still
 *                   assigned to that user
 *
 * Membership/tenant status, the `tenant.tickets.read|manage` permission and
 * the `tickets` capability are enforced by the route chain. Knowing a
 * notification id is never authorization: a foreign id returns the same
 * opaque 404 as a missing one.
 */
export class TenantNotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: TenantOperationalContext,
  ) {}

  private ownedWhere(): Prisma.NotificationWhereInput {
    return {
      tenantId: this.context.tenantId,
      recipientUserId: this.context.userId,
      ticketId: { not: null },
      ticket: {
        is: {
          tenantId: this.context.tenantId,
          assignedUserId: this.context.userId,
        },
      },
    };
  }

  private toDto(row: {
    id: string;
    type: string;
    ticketId: string | null;
    conversationId: string | null;
    departmentSlug: string | null;
    priority: string | null;
    occurredAt: Date;
    createdAt: Date;
    readAt: Date | null;
  }): TenantNotificationDto {
    return {
      id: row.id,
      type: row.type,
      ticketId: row.ticketId!,
      conversationId: row.conversationId,
      departmentSlug: row.departmentSlug,
      priority: row.priority,
      occurredAt: row.occurredAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt?.toISOString() ?? null,
    };
  }

  async list(input: { cursor?: string; limit: number }): Promise<{
    items: TenantNotificationDto[];
    nextCursor: string | null;
    hasNextPage: boolean;
  }> {
    const limit = Math.min(Math.max(Math.trunc(input.limit), 1), 50);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const rows = await this.prisma.notification.findMany({
      where: {
        ...this.ownedWhere(),
        ...(cursor
          ? {
              OR: [
                { occurredAt: { lt: cursor.at } },
                { occurredAt: cursor.at, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        type: true,
        ticketId: true,
        conversationId: true,
        departmentSlug: true,
        priority: true,
        occurredAt: true,
        createdAt: true,
        readAt: true,
      },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => this.toDto(row)),
      hasNextPage: rows.length > limit,
      nextCursor: rows.length > limit && last ? encodeCursor(last.occurredAt, last.id) : null,
    };
  }

  async unreadCount(): Promise<number> {
    return this.prisma.notification.count({
      where: { ...this.ownedWhere(), readAt: null },
    });
  }

  async markRead(notificationId: string): Promise<{ id: string; readAt: string }> {
    const row = await this.prisma.notification.findFirst({
      where: { ...this.ownedWhere(), id: notificationId },
      select: { id: true, readAt: true },
    });
    if (!row) throw new AppError('Notification not found', 404, 'NOTIFICATION_NOT_FOUND');
    if (row.readAt) return { id: row.id, readAt: row.readAt.toISOString() };

    const readAt = new Date();
    const updated = await this.prisma.notification.updateMany({
      where: { ...this.ownedWhere(), id: notificationId, readAt: null },
      data: { readAt },
    });
    if (updated.count === 0) {
      // Concurrent read or authorization changed between both statements.
      throw new AppError('Notification not found', 404, 'NOTIFICATION_NOT_FOUND');
    }
    return { id: notificationId, readAt: readAt.toISOString() };
  }

  async markAllRead(): Promise<{ updated: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { ...this.ownedWhere(), readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
}
