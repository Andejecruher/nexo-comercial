import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TicketRepository } from '../../repositories/ticket.repository';
import { verifiedTenantTicketScope } from '../../repositories/ticket-scope';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { TicketStatus } from '../../services/tickets/ticket.types';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.5F durable production: the ticket mutation, its realtime outbox
 * envelope and the addressed notification are written in one transaction.
 */
describe('Ticket notification production — real PostgreSQL', () => {
  const database = `ticket_notif_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let service: TicketService;
  let tenantId: string;
  let assigneeA: string;
  let assigneeB: string;
  let outsider: string;
  let ticketId: string;

  async function member(userId: string, slugs: string[]): Promise<void> {
    const membership = await prisma.tenantMembership.create({
      data: { tenantId, userId, status: 'active', joinedAt: new Date() },
    });
    const role = await prisma.tenantRole.create({
      data: { tenantId, name: `r-${randomUUID().slice(0, 6)}`, slug: `r-${randomUUID()}` },
    });
    for (const slug of slugs) {
      const permission = await prisma.permission.findUniqueOrThrow({ where: { slug } });
      await prisma.tenantRolePermission.create({
        data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
      });
    }
    await prisma.tenantMembershipRole.create({
      data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
    });
  }

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const tenant = await prisma.tenant.create({
      data: {
        name: 'Notif',
        slug: `notif-${randomUUID()}`,
        contactEmail: `notif-${randomUUID()}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
    tenantId = tenant.id;

    const users = await Promise.all(
      ['a', 'b', 'out'].map((label) =>
        prisma.user.create({
          data: {
            email: `${label}-${randomUUID()}@example.test`,
            hashedPassword: 'test-only-hash',
            fullName: label,
          },
        }),
      ),
    );
    [assigneeA, assigneeB, outsider] = users.map((user) => user.id);
    await member(assigneeA, ['tenant.tickets.read']);
    await member(assigneeB, ['tenant.tickets.read']);

    const citizen = await prisma.citizen.create({
      data: { phone: `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`, tenantId },
    });
    const conversation = await prisma.conversation.create({
      data: { citizenId: citizen.id, tenantId },
    });
    const ticket = await prisma.ticket.create({
      data: {
        tenantId,
        conversationId: conversation.id,
        citizenId: citizen.id,
        folio: `F-${randomUUID().slice(0, 12)}`,
        status: 'OPEN',
      },
    });
    ticketId = ticket.id;

    const scope = verifiedTenantTicketScope(tenantId, 'test.notification-production', 'write');
    const notifier = new RealtimeNotifier(undefined, true);
    service = new TicketService(
      new TicketRepository(prisma as never, scope),
      scope,
      notifier,
      prisma as unknown as PrismaService,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });

  it('persists the outbox envelope and an addressed notification in one mutation', async () => {
    await service.assignTicket(ticketId, { userId: assigneeA });

    const outbox = await prisma.realtimeOutboxEvent.findFirst({
      where: { eventType: 'ticket.assigned' },
    });
    expect(outbox).not.toBeNull();
    expect(outbox?.tenantId).toBe(tenantId);

    const notification = await prisma.notification.findFirst({
      where: { eventId: outbox!.id },
    });
    expect(notification).not.toBeNull();
    expect(notification?.tenantId).toBe(tenantId);
    expect(notification?.ticketId).toBe(ticketId);
    expect(notification?.recipientUserId).toBe(assigneeA);
  });

  it('addresses a reassignment to the new assignee without rewriting history', async () => {
    await service.assignTicket(ticketId, { userId: assigneeB });

    const rows = await prisma.notification.findMany({
      where: { ticketId, type: 'ticket.assigned' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((row) => row.recipientUserId)).toEqual([assigneeA, assigneeB]);
  });

  it('rolls back the ticket change when the assignee is not eligible', async () => {
    const before = await prisma.notification.count({ where: { ticketId } });
    await expect(service.assignTicket(ticketId, { userId: outsider })).rejects.toThrow();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.assignedUserId).toBe(assigneeB);
    expect(await prisma.notification.count({ where: { ticketId } })).toBe(before);
  });

  it('emits a status update event in the same transaction', async () => {
    await service.updateStatus(ticketId, TicketStatus.IN_PROGRESS);
    const outbox = await prisma.realtimeOutboxEvent.findFirst({
      where: { eventType: 'ticket.updated' },
      orderBy: { createdAt: 'desc' },
    });
    expect(outbox).not.toBeNull();
    const notification = await prisma.notification.findFirst({ where: { eventId: outbox!.id } });
    expect(notification?.recipientUserId).toBe(assigneeB);
  });
});
