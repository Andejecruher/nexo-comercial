import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TicketRepository } from '../../repositories/ticket.repository';
import {
  historicalPlatformTicketScope,
  verifiedTenantTicketScope,
} from '../../repositories/ticket-scope';
import { TicketService } from '../../services/tickets/ticket.service';
import { TicketStatus } from '../../services/tickets/ticket.types';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.5B ticket ownership and PostgreSQL integrity.
 *
 * Every rejection below is produced by PostgreSQL itself (FK, unique index or
 * trigger), not by a repository mock.
 */
describe('Ticket tenant integrity — real PostgreSQL', () => {
  const database = `ticket_integrity_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let userA: string;
  let userB: string;
  let userDual: string;
  let userNone: string;
  let citizenA: string;
  let citizenB: string;
  let citizenHist: string;
  let conversationA: string;
  let conversationA2: string;
  let conversationB: string;
  let conversationHist: string;
  let departmentA: string;
  let departmentB: string;
  let ticketA: string;
  let ticketB: string;
  let ticketHist: string;
  let messageA: string;
  let messageB: string;
  let messageHist: string;

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const makeTenant = (label: string) =>
      prisma.tenant.create({
        data: {
          name: `Ticket ${label} ${suffix}`,
          slug: `ticket-${label}-${suffix}`,
          contactEmail: `ticket-${label}-${suffix}@example.test`,
          timezone: 'UTC',
          currency: 'MXN',
          status: 'active',
        },
      });
    tenantA = (await makeTenant('a')).id;
    tenantB = (await makeTenant('b')).id;

    const makeUser = async (label: string) =>
      (
        await prisma.user.create({
          data: {
            email: `ticket-${label}-${suffix}@example.test`,
            hashedPassword: 'not-a-real-hash',
          },
        })
      ).id;
    userA = await makeUser('a');
    userB = await makeUser('b');
    userDual = await makeUser('dual');
    userNone = await makeUser('none');

    await prisma.tenantMembership.create({
      data: { tenantId: tenantA, userId: userA, status: 'active' },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenantB, userId: userB, status: 'active' },
    });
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
    citizenB = await makeCitizen('b', tenantB);
    citizenHist = await makeCitizen('h');

    const makeConversation = async (citizenId: string, tenantId?: string) =>
      (
        await prisma.conversation.create({
          data: { citizenId, ...(tenantId ? { tenantId } : {}), isCanonical: false },
        })
      ).id;
    conversationA = await makeConversation(citizenA, tenantA);
    // A second conversation for the same contact must not be concurrently
    // active (uq_conversations_active_per_citizen_channel_line).
    conversationA2 = (
      await prisma.conversation.create({
        data: { citizenId: citizenA, tenantId: tenantA, isCanonical: false, status: 'closed' },
      })
    ).id;
    conversationB = await makeConversation(citizenB, tenantB);
    conversationHist = await makeConversation(citizenHist);

    departmentA = (
      await prisma.department.create({
        data: { tenantId: tenantA, slug: `dept-a-${suffix}`, name: 'Dept A' },
      })
    ).slug;
    departmentB = (
      await prisma.department.create({
        data: { tenantId: tenantB, slug: `dept-b-${suffix}`, name: 'Dept B' },
      })
    ).slug;

    ticketA = (
      await prisma.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA,
          citizenId: citizenA,
          folio: `A-${suffix}`,
          departmentSlug: departmentA,
        },
      })
    ).id;
    ticketB = (
      await prisma.ticket.create({
        data: {
          tenantId: tenantB,
          conversationId: conversationB,
          citizenId: citizenB,
          folio: `B-${suffix}`,
          departmentSlug: departmentB,
        },
      })
    ).id;
    ticketHist = (
      await prisma.ticket.create({
        data: { conversationId: conversationHist, citizenId: citizenHist, folio: `H-${suffix}` },
      })
    ).id;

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
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  describe('ticket ownership', () => {
    it('creates valid tickets in tenant A and tenant B', async () => {
      const [a, b] = await Promise.all([
        prisma.ticket.findUniqueOrThrow({ where: { id: ticketA } }),
        prisma.ticket.findUniqueOrThrow({ where: { id: ticketB } }),
      ]);
      expect(a.tenantId).toBe(tenantA);
      expect(b.tenantId).toBe(tenantB);
    });

    it('rejects a citizen of another tenant', async () => {
      await expect(
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationA,
            citizenId: citizenB,
            folio: `X-cit-${suffix}`,
          },
        }),
      ).rejects.toThrow();
    });

    it('rejects a conversation of another tenant', async () => {
      await expect(
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationB,
            citizenId: citizenA,
            folio: `X-conv-${suffix}`,
          },
        }),
      ).rejects.toThrow();
    });

    it('rejects a department of another tenant', async () => {
      await expect(
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationA,
            citizenId: citizenA,
            folio: `X-dept-${suffix}`,
            departmentSlug: departmentB,
          },
        }),
      ).rejects.toThrow();
    });

    it('rejects a historical ticket linked to private parents (MATCH SIMPLE gap)', async () => {
      await expect(
        prisma.ticket.create({
          data: {
            conversationId: conversationA,
            citizenId: citizenA,
            folio: `X-hist-${suffix}`,
          },
        }),
      ).rejects.toThrow(/historical ticket cannot reference tenant-owned resources/);
    });

    it('rejects a ticket whose citizen is not the conversation contact', async () => {
      const otherCitizen = await prisma.citizen.create({
        data: { phone: `+5255other${Date.now()}`, tenantId: tenantA },
      });
      await expect(
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationA,
            citizenId: otherCitizen.id,
            folio: `X-contact-${suffix}`,
          },
        }),
      ).rejects.toThrow(/ticket contact does not match conversation contact/);
    });
  });

  describe('assignments', () => {
    it('accepts an active member of the ticket tenant', async () => {
      const updated = await prisma.ticket.update({
        where: { id: ticketA },
        data: { assignedUserId: userA },
      });
      expect(updated.assignedUserId).toBe(userA);
    });

    it('rejects a user without membership and a member of another tenant', async () => {
      await expect(
        prisma.ticket.update({ where: { id: ticketA }, data: { assignedUserId: userNone } }),
      ).rejects.toThrow(/active membership/);
      await expect(
        prisma.ticket.update({ where: { id: ticketA }, data: { assignedUserId: userB } }),
      ).rejects.toThrow(/active membership/);
    });

    it('accepts a dual member in each tenant but revalidates the current membership', async () => {
      await prisma.ticket.update({ where: { id: ticketA }, data: { assignedUserId: userDual } });
      await prisma.ticket.update({ where: { id: ticketB }, data: { assignedUserId: userDual } });

      await prisma.tenantMembership.updateMany({
        where: { tenantId: tenantB, userId: userDual },
        data: { status: 'suspended' },
      });
      // Existing assignment remains as history...
      expect(
        (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketB } })).assignedUserId,
      ).toBe(userDual);
      // ...but no new assignment is accepted while the membership is suspended.
      await expect(
        prisma.ticket.update({ where: { id: ticketB }, data: { assignedUserId: userDual } }),
      ).rejects.toThrow(/active membership/);

      await prisma.tenantMembership.updateMany({
        where: { tenantId: tenantB, userId: userDual },
        data: { status: 'active' },
      });
    });
  });

  describe('ticket messages', () => {
    it('accepts a message from the ticket conversation', async () => {
      const row = await prisma.ticketMessage.create({
        data: { ticketId: ticketA, messageId: messageA },
      });
      expect(row.ticketId).toBe(ticketA);
    });

    it('rejects a message of another tenant', async () => {
      await expect(
        prisma.ticketMessage.create({ data: { ticketId: ticketA, messageId: messageB } }),
      ).rejects.toThrow();
    });

    it('rejects private/historical combinations in both directions', async () => {
      await expect(
        prisma.ticketMessage.create({ data: { ticketId: ticketHist, messageId: messageA } }),
      ).rejects.toThrow(/historical ticket cannot link a tenant-owned message/);
      await expect(
        prisma.ticketMessage.create({ data: { ticketId: ticketA, messageId: messageHist } }),
      ).rejects.toThrow(/cross-tenant ticket message/);
    });
  });

  describe('message.ticketId', () => {
    it('rejects a message linked to a ticket of another tenant', async () => {
      await expect(
        prisma.message.update({ where: { id: messageA }, data: { ticketId: ticketB } }),
      ).rejects.toThrow();
    });

    it('rejects a historical message linked to a private ticket', async () => {
      await expect(
        prisma.message.update({ where: { id: messageHist }, data: { ticketId: ticketA } }),
      ).rejects.toThrow(/historical message cannot link a tenant-owned ticket/);
    });

    it('rejects clearing the ticket link on a tenant-owned message', async () => {
      const linked = await prisma.message.create({
        data: {
          conversationId: conversationA,
          tenantId: tenantA,
          ticketId: ticketA,
          body: 'linked',
          direction: 'inbound',
        },
      });
      await expect(
        prisma.message.update({ where: { id: linked.id }, data: { ticketId: null } }),
      ).rejects.toThrow(/cannot clear ticket link/);
    });
  });

  describe('conversation.activeTicketId', () => {
    it('accepts a ticket of the same conversation and tenant', async () => {
      const updated = await prisma.conversation.update({
        where: { id: conversationA },
        data: { activeTicketId: ticketA },
      });
      expect(updated.activeTicketId).toBe(ticketA);
    });

    it('rejects a ticket of another tenant', async () => {
      await expect(
        prisma.conversation.update({
          where: { id: conversationA },
          data: { activeTicketId: ticketB },
        }),
      ).rejects.toThrow();
    });

    it('rejects a ticket of another conversation of the same tenant', async () => {
      await expect(
        prisma.conversation.update({
          where: { id: conversationA2 },
          data: { activeTicketId: ticketA },
        }),
      ).rejects.toThrow(/another conversation/);
    });

    it('rejects a historical conversation activating a private ticket', async () => {
      await expect(
        prisma.conversation.update({
          where: { id: conversationHist },
          data: { activeTicketId: ticketA },
        }),
      ).rejects.toThrow(/historical conversation cannot activate/);
    });
  });

  describe('notifications', () => {
    it('accepts a notification carrying its ticket tenant', async () => {
      const row = await prisma.notification.create({
        data: {
          eventId: randomUUID(),
          type: 'ticket.created',
          tenantId: tenantA,
          ticketId: ticketA,
          conversationId: conversationA,
          occurredAt: new Date(),
        },
      });
      expect(row.tenantId).toBe(tenantA);
    });

    it('rejects a notification tied to another tenant ticket or to a private ticket without owner', async () => {
      await expect(
        prisma.notification.create({
          data: {
            eventId: randomUUID(),
            type: 'ticket.created',
            tenantId: tenantA,
            ticketId: ticketB,
            occurredAt: new Date(),
          },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.notification.create({
          data: {
            eventId: randomUUID(),
            type: 'ticket.created',
            ticketId: ticketA,
            occurredAt: new Date(),
          },
        }),
      ).rejects.toThrow(/historical notification cannot reference/);
    });
  });

  describe('owner immutability', () => {
    it('rejects reassigning and clearing a ticket owner', async () => {
      await expect(
        prisma.ticket.update({ where: { id: ticketA }, data: { tenantId: tenantB } }),
      ).rejects.toThrow();
      await expect(
        prisma.ticket.update({ where: { id: ticketA }, data: { tenantId: null } }),
      ).rejects.toThrow();
      expect(
        (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketA } })).tenantId,
      ).toBe(tenantA);
    });

    it('rejects changing the conversation or citizen of an owned ticket', async () => {
      await expect(
        prisma.ticket.update({
          where: { id: ticketA },
          data: { conversationId: conversationA2 },
        }),
      ).rejects.toThrow(/ownership links cannot change/);
    });

    it('rejects parent owner changes that would invalidate children', async () => {
      await expect(
        prisma.conversation.update({ where: { id: conversationA }, data: { tenantId: tenantB } }),
      ).rejects.toThrow();
      await expect(
        prisma.citizen.update({ where: { id: citizenA }, data: { tenantId: tenantB } }),
      ).rejects.toThrow();
    });

    it('does not convert tickets to historical when a tenant is deleted', async () => {
      await expect(prisma.tenant.delete({ where: { id: tenantA } })).rejects.toThrow();
      expect(
        (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketA } })).tenantId,
      ).toBe(tenantA);
    });
  });

  describe('folio uniqueness', () => {
    it('allows the same folio in two tenants', async () => {
      const folio = `SHARED-${suffix}`;
      await prisma.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA,
          citizenId: citizenA,
          folio,
          status: 'CLOSED',
        },
      });
      await prisma.ticket.create({
        data: {
          tenantId: tenantB,
          conversationId: conversationB,
          citizenId: citizenB,
          folio,
          status: 'CLOSED',
        },
      });
    });

    it('rejects a duplicate folio inside one tenant', async () => {
      const folio = `DUP-${suffix}`;
      await prisma.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA,
          citizenId: citizenA,
          folio,
          status: 'CLOSED',
        },
      });
      await expect(
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationA,
            citizenId: citizenA,
            folio,
            status: 'CLOSED',
          },
        }),
      ).rejects.toThrow();
    });

    it('preserves historical uniqueness', async () => {
      const folio = `HIST-DUP-${suffix}`;
      await prisma.ticket.create({
        data: {
          conversationId: conversationHist,
          citizenId: citizenHist,
          folio,
          status: 'CLOSED',
        },
      });
      await expect(
        prisma.ticket.create({
          data: {
            conversationId: conversationHist,
            citizenId: citizenHist,
            folio,
            status: 'CLOSED',
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe('concurrency', () => {
    it('keeps one winner for a duplicate folio and independent tenants', async () => {
      const folio = `RACE-${suffix}`;
      const sameTenant = await Promise.allSettled([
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
      expect(sameTenant.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      const crossTenant = await Promise.allSettled([
        prisma.ticket.create({
          data: {
            tenantId: tenantA,
            conversationId: conversationA,
            citizenId: citizenA,
            folio: `RACE-X-${suffix}`,
            status: 'CLOSED',
          },
        }),
        prisma.ticket.create({
          data: {
            tenantId: tenantB,
            conversationId: conversationB,
            citizenId: citizenB,
            folio: `RACE-X-${suffix}`,
            status: 'CLOSED',
          },
        }),
      ]);
      expect(crossTenant.every((r) => r.status === 'fulfilled')).toBe(true);
    });
  });

  describe('scope isolation and historical compatibility', () => {
    const scopeA = () => verifiedTenantTicketScope(tenantA, 'test.ticket-integrity', 'write');
    const scopeB = () => verifiedTenantTicketScope(tenantB, 'test.ticket-integrity', 'write');
    const scopeHistorical = historicalPlatformTicketScope('test.ticket-integrity', 'write');

    it('keeps legitimate historical tickets readable and updatable', async () => {
      const updated = await prisma.ticket.update({
        where: { id: ticketHist },
        data: { status: TicketStatus.IN_PROGRESS },
      });
      expect(updated.tenantId).toBeNull();
      expect(updated.status).toBe(TicketStatus.IN_PROGRESS);
    });

    it('scopes repository reads to the authorized partition', async () => {
      const repoA = new TicketRepository(prisma as never, scopeA());
      const pageA = await repoA.listTicketsPage({ page: 1, limit: 50 });
      expect(pageA.rows.length).toBeGreaterThan(0);
      expect(pageA.rows.every((row) => row.tenantId === tenantA)).toBe(true);
      expect(pageA.rows.some((row) => row.id === ticketA)).toBe(true);
      expect(pageA.rows.some((row) => row.id === ticketB)).toBe(false);
      expect(await repoA.findTicketWithRelations(ticketB)).toBeNull();
      expect(await repoA.findTicketWithRelations(ticketA)).not.toBeNull();

      const repoHistorical = new TicketRepository(prisma as never, scopeHistorical);
      const pageHistorical = await repoHistorical.listTicketsPage({ page: 1, limit: 50 });
      expect(pageHistorical.rows.every((row) => row.tenantId === null)).toBe(true);
      expect(pageHistorical.rows.some((row) => row.id === ticketHist)).toBe(true);
      expect(pageHistorical.rows.some((row) => row.id === ticketA)).toBe(false);
      expect(await repoHistorical.findTicketWithRelations(ticketA)).toBeNull();
    });

    it('rejects cross-tenant mutations and keeps the target unchanged', async () => {
      const before = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketA } });
      const serviceB = new TicketService(prisma as never, scopeB());

      await expect(
        serviceB.assignTicket(ticketA, { departmentSlug: departmentB }),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(serviceB.closeTicket(ticketA)).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        serviceB.updateStatus(ticketA, TicketStatus.IN_PROGRESS),
      ).rejects.toMatchObject({ statusCode: 404 });

      const after = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketA } });
      expect(after.status).toBe(before.status);
      expect(after.departmentSlug).toBe(before.departmentSlug);
    });

    it('does not let a historical scope read or mutate a private ticket', async () => {
      const serviceHistorical = new TicketService(prisma as never, scopeHistorical);
      await expect(serviceHistorical.closeTicket(ticketA)).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(await serviceHistorical.getTicketById(ticketA)).toBeUndefined();
      expect(await serviceHistorical.getTicketById(ticketHist)).toBeDefined();
    });
  });
});
