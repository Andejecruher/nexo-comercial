import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { MessageRepository } from '../../repositories/message.repository';
import { verifiedTenantMessagingScope } from '../../repositories/messaging-scope';

/**
 * Phase 2.4G ownership constraints on real PostgreSQL: a delivery receipt is
 * bound to its line/tenant and a realtime outbox event cannot be reassigned.
 */
describe('Phase 2.4G media/delivery/realtime ownership', () => {
  const prisma = new PrismaClient();
  const suffix = randomUUID().slice(0, 8);

  let tenantA: { id: string };
  let tenantB: { id: string };
  let lineA: { id: string };
  let lineB: { id: string };
  let conversationId: string;
  let messageId: string;
  const wamid = `wamid.2.4G.${suffix}`;

  beforeAll(async () => {
    tenantA = await prisma.tenant.create({
      data: {
        name: 'Tenant A',
        slug: `phase24g-a-${suffix}`,
        contactEmail: `a-${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
      },
    });
    tenantB = await prisma.tenant.create({
      data: {
        name: 'Tenant B',
        slug: `phase24g-b-${suffix}`,
        contactEmail: `b-${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
      },
    });
    lineA = await prisma.communicationLine.create({
      data: { tenantId: tenantA.id, externalIdentifier: `line-a-${suffix}`, displayName: 'A' },
    });
    lineB = await prisma.communicationLine.create({
      data: { tenantId: tenantA.id, externalIdentifier: `line-b-${suffix}`, displayName: 'B' },
    });
    const citizen = await prisma.citizen.create({
      data: { tenantId: tenantA.id, phone: `52${Date.now()}${Math.floor(Math.random() * 100)}` },
    });
    const conversation = await prisma.conversation.create({
      data: { tenantId: tenantA.id, citizenId: citizen.id, communicationLineId: lineA.id },
    });
    conversationId = conversation.id;
    const message = await prisma.message.create({
      data: {
        tenantId: tenantA.id,
        conversationId: conversation.id,
        body: 'outbound',
        direction: 'outbound',
        externalMessageId: wamid,
      },
    });
    messageId = message.id;
  });

  afterAll(async () => {
    await prisma.realtimeOutboxEvent.deleteMany({ where: { conversationId } });
    await prisma.messageStatus.deleteMany({ where: { messageId } });
    await prisma.message.deleteMany({ where: { id: messageId } });
    await prisma.conversation.deleteMany({ where: { id: conversationId } });
    await prisma.citizen.deleteMany({ where: { tenantId: tenantA.id } });
    await prisma.communicationLine.deleteMany({ where: { tenantId: tenantA.id } });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
    await prisma.$disconnect();
  });

  it('rejects a receipt from another line of the same tenant and accepts the owning line', async () => {
    const repository = new MessageRepository(
      prisma as never,
      verifiedTenantMessagingScope(tenantA.id, 'test.delivery', 'write'),
    );

    await expect(
      repository.upsertStatus({
        wamid,
        status: 'delivered',
        timestamp: new Date(),
        communicationLineId: lineB.id,
      }),
    ).resolves.toBeNull();
    expect(await prisma.messageStatus.count({ where: { messageId } })).toBe(0);

    await expect(
      repository.upsertStatus({
        wamid,
        status: 'delivered',
        timestamp: new Date(),
        communicationLineId: lineA.id,
      }),
    ).resolves.toEqual(expect.objectContaining({ created: true, messageId }));
  });

  it('rejects a receipt from a line of another tenant', async () => {
    const repository = new MessageRepository(
      prisma as never,
      verifiedTenantMessagingScope(tenantB.id, 'test.delivery', 'write'),
    );

    await expect(
      repository.upsertStatus({
        wamid,
        status: 'read',
        timestamp: new Date(),
        communicationLineId: lineB.id,
      }),
    ).resolves.toBeNull();
  });

  it('never lets a realtime outbox event be owned by another tenant', async () => {
    await expect(
      prisma.realtimeOutboxEvent.create({
        data: {
          eventType: 'conversation.updated',
          socketEventName: 'conversation.updated',
          payload: { conversationId },
          tenantId: tenantB.id,
          conversationId,
        },
      }),
    ).rejects.toThrow(/does not own conversation/);
  });

  it('persists a consistent realtime owner and rejects reassignment', async () => {
    const event = await prisma.realtimeOutboxEvent.create({
      data: {
        eventType: 'conversation.updated',
        socketEventName: 'conversation.updated',
        payload: { conversationId },
        tenantId: tenantA.id,
        conversationId,
        communicationLineId: lineA.id,
      },
    });

    await expect(
      prisma.realtimeOutboxEvent.update({
        where: { id: event.id },
        data: { tenantId: tenantB.id },
      }),
    ).rejects.toThrow(/immutable/);
  });
});
