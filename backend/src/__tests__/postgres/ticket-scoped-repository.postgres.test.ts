import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { historicalNotificationWhere } from '../../controllers/notifications.controller';
import { TicketRepository } from '../../repositories/ticket.repository';
import {
  historicalPlatformTicketScope,
  verifiedTenantTicketScope,
} from '../../repositories/ticket-scope';
import { TicketService } from '../../services/tickets/ticket.service';
import { TicketPriority, TicketSource, TicketStatus } from '../../services/tickets/ticket.types';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.5C: scoped ticket repository and service against real PostgreSQL.
 * Every isolation assertion uses the scope filters, not a Prisma mock.
 */
describe('Ticket scoped repository and service — real PostgreSQL', () => {
  const database = `ticket_scoped_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  const sharedFolio = `SHARED-${suffix}`;

  let tenantA: string;
  let tenantB: string;
  let userDual: string;
  let citizenA: string;
  let citizenA3: string;
  let citizenB: string;
  let citizenHist: string;
  let conversationA: string;
  let conversationA3: string;
  let conversationB: string;
  let conversationHist: string;
  let ticketA: string;
  let ticketB: string;
  let ticketHist: string;
  let messageA: string;
  let messageB: string;
  let messageHist: string;

  const scopeAWrite = () => verifiedTenantTicketScope(tenantA, 'test.scoped', 'write');
  const scopeBWrite = () => verifiedTenantTicketScope(tenantB, 'test.scoped', 'write');
  const scopeHistorical = () => historicalPlatformTicketScope('test.scoped', 'write');

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const makeTenant = (label: string) =>
      prisma.tenant.create({
        data: {
          name: `Scoped ${label} ${suffix}`,
          slug: `scoped-${label}-${suffix}`,
          contactEmail: `scoped-${label}-${suffix}@example.test`,
          timezone: 'UTC',
          currency: 'MXN',
          status: 'active',
        },
      });
    tenantA = (await makeTenant('a')).id;
    tenantB = (await makeTenant('b')).id;

    userDual = (
      await prisma.user.create({
        data: { email: `scoped-dual-${suffix}@example.test`, hashedPassword: 'x' },
      })
    ).id;
    await prisma.tenantMembership.create({
      data: { tenantId: tenantA, userId: userDual, status: 'active' },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenantB, userId: userDual, status: 'active' },
    });

    const makeCitizen = async (label: string, tenantId?: string) =>
      (
        await prisma.citizen.create({
          data: { phone: `+5255${Date.now()}${label}`, ...(tenantId ? { tenantId } : {}) },
        })
      ).id;
    citizenA = await makeCitizen('a', tenantA);
    citizenA3 = await makeCitizen('a3', tenantA);
    citizenB = await makeCitizen('b', tenantB);
    citizenHist = await makeCitizen('h');

    conversationA = (
      await prisma.conversation.create({
        data: { citizenId: citizenA, tenantId: tenantA, isCanonical: true },
      })
    ).id;
    conversationA3 = (
      await prisma.conversation.create({
        data: { citizenId: citizenA3, tenantId: tenantA, isCanonical: true },
      })
    ).id;
    conversationB = (
      await prisma.conversation.create({
        data: { citizenId: citizenB, tenantId: tenantB, isCanonical: true },
      })
    ).id;
    conversationHist = (
      await prisma.conversation.create({ data: { citizenId: citizenHist, isCanonical: true } })
    ).id;

    const makeTicket = async (data: {
      tenantId?: string;
      conversationId: string;
      citizenId: string;
      folio: string;
      status?: TicketStatus;
    }) =>
      (
        await prisma.ticket.create({
          data: {
            ...(data.tenantId ? { tenantId: data.tenantId } : {}),
            conversationId: data.conversationId,
            citizenId: data.citizenId,
            folio: data.folio,
            ...(data.status ? { status: data.status } : {}),
          },
        })
      ).id;

    ticketA = await makeTicket({
      tenantId: tenantA,
      conversationId: conversationA,
      citizenId: citizenA,
      folio: sharedFolio,
      status: TicketStatus.CLOSED,
    });
    ticketB = await makeTicket({
      tenantId: tenantB,
      conversationId: conversationB,
      citizenId: citizenB,
      folio: sharedFolio,
      status: TicketStatus.CLOSED,
    });
    ticketHist = await makeTicket({
      conversationId: conversationHist,
      citizenId: citizenHist,
      folio: `HIST-${suffix}`,
    });

    const makeMessage = async (conversationId: string, tenantId?: string) =>
      (
        await prisma.message.create({
          data: {
            conversationId,
            ...(tenantId ? { tenantId } : {}),
            body: 'hola',
            direction: 'inbound',
          },
        })
      ).id;
    messageA = await makeMessage(conversationA, tenantA);
    messageB = await makeMessage(conversationB, tenantB);
    messageHist = await makeMessage(conversationHist);

    // Two extra open tickets for pagination inside tenant A.
    await makeTicket({
      tenantId: tenantA,
      conversationId: conversationA,
      citizenId: citizenA,
      folio: `A2-${suffix}`,
      status: TicketStatus.CLOSED,
    });
    await makeTicket({
      tenantId: tenantA,
      conversationId: conversationA,
      citizenId: citizenA,
      folio: `A3-${suffix}`,
      status: TicketStatus.CLOSED,
    });
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  it('01-02: each tenant only lists its own tickets', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    const repoB = new TicketRepository(prisma as never, scopeBWrite());
    const pageA = await repoA.listTicketsPage({ page: 1, limit: 50 });
    const pageB = await repoB.listTicketsPage({ page: 1, limit: 50 });

    expect(pageA.rows.length).toBeGreaterThan(0);
    expect(pageA.rows.every((row) => row.tenantId === tenantA)).toBe(true);
    expect(pageB.rows.length).toBeGreaterThan(0);
    expect(pageB.rows.every((row) => row.tenantId === tenantB)).toBe(true);
  });

  it('03: a foreign UUID grants no access', async () => {
    const serviceA = new TicketService(prisma as never, scopeAWrite());
    expect(await serviceA.getTicketById(ticketB)).toBeUndefined();
    expect(await serviceA.getTicketDetail(ticketB)).toBeUndefined();
    await expect(serviceA.closeTicket(ticketB)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('04-05: the same folio does not cross tenants and search respects scope', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    const byFolioA = await repoA.listTicketsPage({ page: 1, limit: 50, search: sharedFolio });
    expect(byFolioA.rows.every((row) => row.tenantId === tenantA)).toBe(true);

    const byForeignPhone = await repoA.listTicketsPage({
      page: 1,
      limit: 50,
      search: (await prisma.citizen.findUniqueOrThrow({ where: { id: citizenB } })).phone!,
    });
    expect(byForeignPhone.rows).toHaveLength(0);
  });

  it('06-07: pagination and counts stay inside the scope', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    const first = await repoA.listTicketsPage({ page: 1, limit: 2 });
    const second = await repoA.listTicketsPage({ page: 2, limit: 2 });

    expect(first.rows).toHaveLength(2);
    expect(first.totalItems).toBe(3);
    expect(second.rows).toHaveLength(1);
    expect([...first.rows, ...second.rows].every((row) => row.tenantId === tenantA)).toBe(true);

    const totalB = await new TicketRepository(
      prisma as never,
      scopeBWrite(),
    ).countTickets({});
    expect(totalB).toBe(1);
  });

  it('08: caller filters cannot override ownership', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    const attempted = await repoA.listTicketsPage({
      page: 1,
      limit: 50,
      ...({ tenantId: tenantB } as unknown as object),
    } as never);
    expect(attempted.rows.every((row) => row.tenantId === tenantA)).toBe(true);

    const count = await repoA.countTickets({ tenantId: tenantB });
    expect(count).toBe(3);
  });

  it('09: tenant A cannot create using tenant B parents', async () => {
    const serviceA = new TicketService(prisma as never, scopeAWrite());
    await expect(
      serviceA.createTicket({ conversationId: conversationB, citizenId: citizenB }),
    ).rejects.toThrow(/Conversación no encontrada/);

    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    await expect(
      repoA.createTicket({
        tenantId: tenantB,
        conversationId: conversationB,
        citizenId: citizenB,
        folio: `CROSS-${suffix}`,
        status: TicketStatus.CLOSED,
        priority: TicketPriority.MEDIUM,
        source: TicketSource.WHATSAPP,
      }),
    ).rejects.toMatchObject({ code: 'TICKET_SCOPE_OWNERSHIP_MISMATCH' });
  });

  it('10-12: tenant A cannot modify, close or assign tenant B tickets', async () => {
    const serviceA = new TicketService(prisma as never, scopeAWrite());
    await expect(
      serviceA.assignTicket(ticketB, { departmentSlug: 'x' }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(serviceA.closeTicket(ticketB)).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      serviceA.updateStatus(ticketB, TicketStatus.IN_PROGRESS),
    ).rejects.toMatchObject({ statusCode: 404 });

    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    await expect(repoA.updateTicket(ticketB, { priority: 'HIGH' })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('13: TicketMessage respects the scope', async () => {
    const serviceA = new TicketService(prisma as never, scopeAWrite());
    await expect(serviceA.attachMessageToTicket(ticketA, messageB)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(serviceA.attachMessageToTicket(ticketB, messageA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(serviceA.attachMessageToTicket(ticketA, messageA)).resolves.toBeDefined();
  });

  it('14: Message.ticketId respects the scope', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    const attempted = (await repoA.setMessageTicketId(messageB, ticketA)) as { count: number };
    expect(attempted.count).toBe(0);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: messageB } })).ticketId).toBeNull();

    const freshMessage = await prisma.message.create({
      data: {
        conversationId: conversationA,
        tenantId: tenantA,
        body: 'own',
        direction: 'inbound',
      },
    });
    const own = (await repoA.setMessageTicketId(freshMessage.id, ticketA)) as { count: number };
    expect(own.count).toBe(1);
  });

  it('15: activeTicketId stays coherent with the conversation and tenant', async () => {
    const repoA = new TicketRepository(prisma as never, scopeAWrite());
    await expect(repoA.setConversationActiveTicket(conversationA, ticketB)).rejects.toThrow();
    await expect(repoA.setConversationActiveTicket(conversationB, ticketA)).rejects.toThrow();
    await expect(repoA.setConversationActiveTicket(conversationA, ticketA)).resolves.toBeDefined();
    await expect(repoA.setConversationActiveTicket(conversationA, null)).resolves.toBeDefined();
  });

  it('16: concurrent get-or-create keeps one active ticket', async () => {
    const serviceA = new TicketService(prisma as never, scopeAWrite());
    const results = await Promise.allSettled([
      serviceA.getOrCreateActiveTicket(conversationA3, citizenA3),
      serviceA.getOrCreateActiveTicket(conversationA3, citizenA3),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    expect(fulfilled.length).toBeGreaterThan(0);
    const active = await prisma.ticket.count({
      where: {
        conversationId: conversationA3,
        status: { in: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS] },
      },
    });
    expect(active).toBe(1);
  });

  it('17: concurrent folio generation never creates an invalid duplicate', async () => {
    const folio = `RACE-${suffix}`;
    const results = await Promise.allSettled([
      prisma.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA,
          citizenId: citizenA,
          folio,
          status: 'CLOSED',
        },
      }),
      prisma.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA,
          citizenId: citizenA,
          folio,
          status: 'CLOSED',
        },
      }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('18: a failed transaction leaves no partial association', async () => {
    const freshMessage = await prisma.message.create({
      data: {
        conversationId: conversationA,
        tenantId: tenantA,
        body: 'rollback',
        direction: 'inbound',
      },
    });
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.ticketMessage.create({
          data: { ticketId: ticketA, messageId: freshMessage.id },
        });
        throw new Error('forced rollback');
      }),
    ).rejects.toThrow('forced rollback');
    expect(
      await prisma.ticketMessage.count({ where: { messageId: freshMessage.id } }),
    ).toBe(0);
  });

  it('19-20: historical scope does not recover private resources or inconsistent parents', async () => {
    const repoHistorical = new TicketRepository(prisma as never, scopeHistorical());
    expect(await repoHistorical.findTicketById(ticketA)).toBeNull();
    expect(await repoHistorical.findTicketWithRelations(ticketA)).toBeNull();
    expect(await repoHistorical.findTicketWithRelations(ticketHist)).not.toBeNull();

    // Simulate a pre-2.5B row: historical ticket whose parents are private.
    try {
      await prisma.$executeRawUnsafe('ALTER TABLE conversations DISABLE TRIGGER USER');
      await prisma.$executeRawUnsafe('ALTER TABLE citizens DISABLE TRIGGER USER');
      await prisma.$executeRawUnsafe(
        `UPDATE citizens SET citizen_tenant_id = '${tenantA}' WHERE id = '${citizenHist}'`,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE conversations SET conversation_tenant_id = '${tenantA}' WHERE id = '${conversationHist}'`,
      );
      await prisma.$executeRawUnsafe('ALTER TABLE conversations ENABLE TRIGGER USER');
      await prisma.$executeRawUnsafe('ALTER TABLE citizens ENABLE TRIGGER USER');

      expect(await repoHistorical.findTicketWithRelations(ticketHist)).toBeNull();
      const list = await repoHistorical.listTicketsPage({ page: 1, limit: 100 });
      expect(list.rows.some((row) => row.id === ticketHist)).toBe(false);
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE conversations DISABLE TRIGGER USER');
      await prisma.$executeRawUnsafe('ALTER TABLE citizens DISABLE TRIGGER USER');
      await prisma.$executeRawUnsafe(
        `UPDATE conversations SET conversation_tenant_id = NULL WHERE id = '${conversationHist}'`,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE citizens SET citizen_tenant_id = NULL WHERE id = '${citizenHist}'`,
      );
      await prisma.$executeRawUnsafe('ALTER TABLE conversations ENABLE TRIGGER USER');
      await prisma.$executeRawUnsafe('ALTER TABLE citizens ENABLE TRIGGER USER');
    }
  });

  it('21: an inconsistent historical notification does not expose a private ticket', async () => {
    const eventId = randomUUID();
    const notificationId = randomUUID();
    // Reproduce a row written before ownership existed: no tenant, private ticket.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.$executeRawUnsafe(`
        INSERT INTO notifications (id, event_id, type, tenant_id, ticket_id, occurred_at, created_at)
        VALUES ('${notificationId}', '${eventId}', 'ticket.created', NULL, '${ticketA}', now(), now())
      `);
    });

    const feed = await prisma.notification.findMany({ where: historicalNotificationWhere() });
    expect(feed.some((row) => row.id === notificationId)).toBe(false);
  });

  it('22-23: legitimate historical rows work and non-isolated consumers stay blocked', async () => {
    const serviceHistorical = new TicketService(prisma as never, scopeHistorical());
    expect(await serviceHistorical.getTicketById(ticketHist)).toBeDefined();
    await expect(serviceHistorical.closeTicket(ticketA)).rejects.toMatchObject({
      statusCode: 404,
    });

    // A read-only scope cannot mutate even its own partition.
    const readA = new TicketService(
      prisma as never,
      verifiedTenantTicketScope(tenantA, 'test.scoped', 'read'),
    );
    await expect(readA.closeTicket(ticketA)).rejects.toMatchObject({ code: 'TICKET_SCOPE_DENIED' });
  });
});
