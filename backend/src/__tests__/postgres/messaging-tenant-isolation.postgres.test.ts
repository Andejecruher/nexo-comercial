import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { infrastructureMessagingScope } from '../../repositories/messaging-scope';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { historicalPlatformTicketScope } from '../../repositories/ticket-scope';
import type { ParsedWebhookMessage } from '../../utils/wa-message-parser';

/**
 * Real-PostgreSQL guarantees for messaging tenant ownership (Phase 2.4).
 *
 * These assertions exercise the database constraints and triggers created by
 * migrations 65/66 plus the inbound derivation path. Nothing here is mocked:
 * PostgreSQL must reject the cross-tenant writes itself.
 */
describe('Messaging tenant isolation — real PostgreSQL', () => {
  const prisma = new PrismaClient();
  const db = prisma as never;
  const notifier = new RealtimeNotifier(undefined, true);
  const ingestion = new InboundIngestionService(
    db,
    notifier,
    new TicketService(db, historicalPlatformTicketScope('test.messaging-isolation', 'write')),
  );
  const repo = new ConversationRepository(
    db,
    infrastructureMessagingScope('test.inbound-line-resolution'),
  );

  const suffix = randomUUID().slice(0, 8);
  const tenantIds: string[] = [];
  const lineIds: string[] = [];
  const citizenIds: string[] = [];

  let tenantA: string;
  let tenantB: string;
  let lineA: { id: string; phoneNumberId: string };
  let lineB: { id: string; phoneNumberId: string };

  beforeAll(async () => {
    const makeTenant = (label: string) =>
      prisma.tenant.create({
        data: {
          name: `Isolation ${label} ${suffix}`,
          slug: `isolation-${label}-${suffix}`,
          contactEmail: `isolation-${label}-${suffix}@example.test`,
          timezone: 'UTC',
          currency: 'MXN',
          status: 'active',
        },
      });
    const a = await makeTenant('a');
    const b = await makeTenant('b');
    tenantA = a.id;
    tenantB = b.id;
    tenantIds.push(a.id, b.id);

    const makeLine = async (tenantId: string, label: string) => {
      const phoneNumberId = `wa-${label}-${randomUUID()}`;
      const line = await prisma.communicationLine.create({
        data: {
          tenantId,
          displayName: `Line ${label}`,
          externalIdentifier: phoneNumberId,
          whatsappPhoneNumberId: phoneNumberId,
        },
      });
      lineIds.push(line.id);
      return { id: line.id, phoneNumberId };
    };
    lineA = await makeLine(tenantA, 'a');
    lineB = await makeLine(tenantB, 'b');
  });

  afterAll(async () => {
    const conversations = await prisma.conversation.findMany({
      where: { tenantId: { in: tenantIds } },
      select: { id: true },
    });
    const conversationIds = conversations.map((c) => c.id);
    await prisma.messageStatus.deleteMany({
      where: { message: { conversationId: { in: conversationIds } } },
    });
    await prisma.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
    await prisma.assignment.deleteMany({ where: { conversationId: { in: conversationIds } } });
    await prisma.notification.deleteMany({
      where: { conversationId: { in: conversationIds } },
    });
    await prisma.ticket.deleteMany({ where: { conversationId: { in: conversationIds } } });
    await prisma.conversationMeta.deleteMany({
      where: { conversationId: { in: conversationIds } },
    });
    await prisma.conversationRead.deleteMany({
      where: { conversationId: { in: conversationIds } },
    });
    await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.inboxEvent.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.citizen.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.communicationLine.deleteMany({ where: { id: { in: lineIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.$disconnect();
  });

  function inbound(line: { phoneNumberId: string }, phone: string, wamid: string = randomUUID()) {
    const parsed: ParsedWebhookMessage = {
      wamid,
      phone,
      timestamp: String(Math.floor(Date.now() / 1000)),
      phoneNumberId: line.phoneNumberId,
      profileName: 'Isolation',
      message: {
        id: wamid,
        type: 'text',
        from: phone,
        timestamp: String(Math.floor(Date.now() / 1000)),
        text: { body: 'hola' },
      },
    };
    return parsed;
  }

  it('allows the same phone in two tenants but rejects a reused line phone number id', async () => {
    const phone = `+5255${Date.now()}`;
    const a = await prisma.citizen.create({ data: { phone, tenantId: tenantA } });
    const b = await prisma.citizen.create({ data: { phone, tenantId: tenantB } });
    citizenIds.push(a.id, b.id);
    expect(a.id).not.toBe(b.id);

    await expect(
      prisma.communicationLine.create({
        data: {
          tenantId: tenantB,
          displayName: 'Duplicated provider id',
          externalIdentifier: `dup-${randomUUID()}`,
          whatsappPhoneNumberId: lineA.phoneNumberId,
        },
      }),
    ).rejects.toThrow();
  });

  it('rejects a conversation whose citizen belongs to another tenant', async () => {
    const phone = `+5255${Date.now()}a`;
    const citizen = await prisma.citizen.create({ data: { phone, tenantId: tenantB } });
    citizenIds.push(citizen.id);
    await expect(
      prisma.conversation.create({
        data: { citizenId: citizen.id, tenantId: tenantA, communicationLineId: lineA.id },
      }),
    ).rejects.toThrow();
  });

  it('rejects a message whose conversation belongs to another tenant', async () => {
    const phone = `+5255${Date.now()}b`;
    const citizen = await prisma.citizen.create({ data: { phone, tenantId: tenantB } });
    citizenIds.push(citizen.id);
    const conversation = await prisma.conversation.create({
      data: { citizenId: citizen.id, tenantId: tenantB, communicationLineId: lineB.id },
    });
    await expect(
      prisma.message.create({
        data: {
          conversationId: conversation.id,
          tenantId: tenantA,
          body: 'cross tenant',
          direction: 'inbound',
        },
      }),
    ).rejects.toThrow();
  });

  it('rejects clearing tenant ownership and reassigning it', async () => {
    const phone = `+5255${Date.now()}c`;
    const citizen = await prisma.citizen.create({ data: { phone, tenantId: tenantA } });
    citizenIds.push(citizen.id);
    const conversation = await prisma.conversation.create({
      data: { citizenId: citizen.id, tenantId: tenantA, communicationLineId: lineA.id },
    });
    await expect(
      prisma.conversation.update({ where: { id: conversation.id }, data: { tenantId: null } }),
    ).rejects.toThrow();
  });

  it('rejects an inbox event bound to a line of another tenant', async () => {
    await expect(
      prisma.inboxEvent.create({
        data: {
          wamid: randomUUID(),
          phone: `+5255${Date.now()}d`,
          payload: {},
          tenantId: tenantA,
          communicationLineId: lineB.id,
        },
      }),
    ).rejects.toThrow();
  });

  it('derives tenant ownership from the verified line during inbound ingestion', async () => {
    const phone = `+5255${Date.now()}e`;
    const parsed = inbound(lineB, phone);

    const event = await ingestion.ingest(parsed, randomUUID());
    expect(event.tenantId).toBe(tenantB);
    expect(event.communicationLineId).toBe(lineB.id);

    const message = await prisma.message.findUniqueOrThrow({
      where: { id: event.messageId! },
      include: { conversation: { include: { citizen: true, meta: true } } },
    });
    expect(message.tenantId).toBe(tenantB);
    expect(message.conversation.tenantId).toBe(tenantB);
    expect(message.conversation.citizen.tenantId).toBe(tenantB);
    expect(message.conversation.meta?.tenantId).toBe(tenantB);
  });

  it('never lets a retried wamid change tenant', async () => {
    const phone = `+5255${Date.now()}f`;
    const parsed = inbound(lineA, phone);
    const first = await ingestion.ingest(parsed, randomUUID());
    expect(first.tenantId).toBe(tenantA);

    const replay = inbound(lineA, phone, parsed.wamid);
    const again = await ingestion.ingest(replay, randomUUID());
    expect(again.id).toBe(first.id);
    expect(again.tenantId).toBe(tenantA);

    // Same wamid presented through another tenant's line must fail closed.
    await expect(ingestion.ingest(inbound(lineB, phone, parsed.wamid), randomUUID())).rejects.toThrow();
    const persisted = await prisma.inboxEvent.findUniqueOrThrow({ where: { wamid: parsed.wamid } });
    expect(persisted.tenantId).toBe(tenantA);
  });

  it('resolves an inbound line unambiguously from the provider phone number id', async () => {
    const resolved = await repo.resolveInboundLine(lineA.phoneNumberId);
    expect(resolved?.id).toBe(lineA.id);
    expect(resolved?.tenantId).toBe(tenantA);
    expect(await repo.resolveInboundLine(`missing-${randomUUID()}`)).toBeNull();
  });
});
