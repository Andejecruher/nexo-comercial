import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { MessageRepository } from '../../repositories/message.repository';
import {
  historicalPlatformMessagingScope,
  infrastructureMessagingScope,
  verifiedTenantMessagingScope,
} from '../../repositories/messaging-scope';

/**
 * Phase 2.4C — messaging child integrity and mandatory repository scopes.
 *
 * Runs against the real development PostgreSQL (migration 67 applied). Every
 * rejection below is produced by PostgreSQL itself or by the runtime scope
 * guard; nothing is mocked.
 */
describe('2.4C messaging child integrity — real PostgreSQL', () => {
  const prisma = new PrismaClient();
  const db = prisma as never;
  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let userA: string;
  let userB: string;
  let suspendedA: string;
  let citizenA: string;
  let citizenB: string;
  let conversationA: string;
  let conversationB: string;
  let messageA: string;
  let messageA2: string;
  let messageB: string;
  const attachmentIds: string[] = [];
  const tenantIds: string[] = [];
  const userIds: string[] = [];

  async function makeTenant(label: string): Promise<string> {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Child integrity ${label} ${suffix}`,
        slug: `child-integrity-${label}-${suffix}`,
        contactEmail: `child-integrity-${label}-${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
    tenantIds.push(tenant.id);
    return tenant.id;
  }

  async function makeUser(label: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        email: `child-integrity-${label}-${suffix}-${randomUUID()}@example.test`,
        hashedPassword: 'test-only-hash',
        fullName: label,
        isActive: true,
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function makeConversation(tenantId: string, citizenId: string): Promise<string> {
    const conversation = await prisma.conversation.create({
      data: { citizenId, tenantId },
    });
    await prisma.conversationMeta.create({
      data: { conversationId: conversation.id, tenantId },
    });
    return conversation.id;
  }

  async function makeMessage(conversationId: string, tenantId: string): Promise<string> {
    const message = await prisma.message.create({
      data: {
        conversationId,
        tenantId,
        direction: 'outbound',
        body: 'child-integrity',
        externalMessageId: `wamid.${randomUUID()}`,
      },
    });
    return message.id;
  }

  beforeAll(async () => {
    tenantA = await makeTenant('a');
    tenantB = await makeTenant('b');
    userA = await makeUser('member-a');
    userB = await makeUser('member-b');
    suspendedA = await makeUser('suspended-a');

    await prisma.tenantMembership.create({
      data: { tenantId: tenantA, userId: userA, status: TenantMembershipStatus.active },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenantB, userId: userB, status: TenantMembershipStatus.active },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenantA, userId: suspendedA, status: TenantMembershipStatus.suspended },
    });

    citizenA = (await prisma.citizen.create({
      data: { phone: `+54911${randomUUID().slice(0, 8)}`, tenantId: tenantA },
    })).id;
    citizenB = (await prisma.citizen.create({
      data: { phone: `+54911${randomUUID().slice(0, 8)}`, tenantId: tenantB },
    })).id;

    conversationA = await makeConversation(tenantA, citizenA);
    conversationB = await makeConversation(tenantB, citizenB);
    messageA = await makeMessage(conversationA, tenantA);
    messageA2 = await makeMessage(conversationA, tenantA);
    messageB = await makeMessage(conversationB, tenantB);
  });

  afterAll(async () => {
    const conversationIds = [conversationA, conversationB];
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
    await prisma.messageStatus.deleteMany({
      where: { message: { conversationId: { in: conversationIds } } },
    });
    await prisma.conversationRead.deleteMany({
      where: { conversationId: { in: conversationIds } },
    });
    await prisma.assignment.deleteMany({ where: { conversationId: { in: conversationIds } } });
    await prisma.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
    await prisma.conversationMeta.deleteMany({
      where: { conversationId: { in: conversationIds } },
    });
    await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.citizen.deleteMany({ where: { id: { in: [citizenA, citizenB] } } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.$disconnect();
  });

  it('rejects re-pointing a message status to another message', async () => {
    const status = await prisma.messageStatus.create({
      data: {
        messageId: messageA,
        wamid: `wamid.${randomUUID()}`,
        status: 'sent',
        timestamp: new Date(),
      },
    });
    await expect(
      prisma.messageStatus.update({
        where: { id: status.id },
        data: { messageId: messageA2 },
      }),
    ).rejects.toThrow(/message_status parent cannot change/);
  });

  it('rejects an attachment that bridges two tenants', async () => {
    await expect(
      prisma.attachment.create({
        data: {
          storageKey: `conversations/test/${randomUUID()}.bin`,
          mimeType: 'application/octet-stream',
          fileSizeBytes: 10,
          messageId: messageA,
          citizenId: citizenB,
        },
      }),
    ).rejects.toThrow(/cross-tenant attachment ownership/);
  });

  it('accepts an attachment whose message and citizen share the tenant', async () => {
    const attachment = await prisma.attachment.create({
      data: {
        storageKey: `conversations/test/${randomUUID()}.bin`,
        mimeType: 'application/octet-stream',
        fileSizeBytes: 10,
        messageId: messageA,
        citizenId: citizenA,
        tenantId: tenantA,
      },
    });
    attachmentIds.push(attachment.id);
    expect(attachment.messageId).toBe(messageA);
    expect(attachment.tenantId).toBe(tenantA);
  });

  it('rejects a tenant-owned attachment bound to another tenant message', async () => {
    await expect(
      prisma.attachment.create({
        data: {
          storageKey: `conversations/test/${randomUUID()}.bin`,
          mimeType: 'application/octet-stream',
          fileSizeBytes: 10,
          messageId: messageB,
          tenantId: tenantA,
        },
      }),
    ).rejects.toThrow(/attachment tenant does not own message/);
  });

  it('rejects reassigning or clearing an attachment owner', async () => {
    const unbound = await prisma.attachment.create({
      data: {
        storageKey: `conversations/test/${randomUUID()}.bin`,
        mimeType: 'application/octet-stream',
        fileSizeBytes: 10,
        tenantId: tenantA,
      },
    });
    attachmentIds.push(unbound.id);

    await expect(
      prisma.attachment.update({ where: { id: unbound.id }, data: { tenantId: tenantB } }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.attachment.update({ where: { id: unbound.id }, data: { tenantId: null } }),
    ).rejects.toThrow(/immutable/);
  });

  it('rejects binding an unowned-history attachment to a tenant message', async () => {
    const historical = await prisma.attachment.create({
      data: {
        storageKey: `conversations/test/${randomUUID()}.bin`,
        mimeType: 'application/octet-stream',
        fileSizeBytes: 10,
      },
    });
    attachmentIds.push(historical.id);

    await expect(
      prisma.attachment.update({ where: { id: historical.id }, data: { messageId: messageA } }),
    ).rejects.toThrow(/attachment tenant does not own message/);
  });

  it('rejects a tenant-owned attachment bound to another tenant citizen', async () => {
    await expect(
      prisma.attachment.create({
        data: {
          storageKey: `conversations/test/${randomUUID()}.bin`,
          mimeType: 'application/octet-stream',
          fileSizeBytes: 10,
          citizenId: citizenB,
          tenantId: tenantA,
        },
      }),
    ).rejects.toThrow(/attachment tenant does not own citizen/);
  });

  it('rejects a read cursor from a user without membership of the owner tenant', async () => {
    await expect(
      prisma.conversationRead.create({
        data: { conversationId: conversationA, userId: userB, lastReadAt: new Date() },
      }),
    ).rejects.toThrow(/conversation read requires an active member/);
  });

  it('rejects a read cursor from a suspended member and accepts an active one', async () => {
    await expect(
      prisma.conversationRead.create({
        data: { conversationId: conversationA, userId: suspendedA, lastReadAt: new Date() },
      }),
    ).rejects.toThrow(/conversation read requires an active member/);

    const cursor = await prisma.conversationRead.create({
      data: { conversationId: conversationA, userId: userA, lastReadAt: new Date() },
    });
    expect(cursor.conversationId).toBe(conversationA);
  });

  it('rejects a new assignment for a suspended member of the owner tenant', async () => {
    await expect(
      prisma.assignment.create({
        data: { conversationId: conversationA, tenantId: tenantA, userId: suspendedA },
      }),
    ).rejects.toThrow(/assignment requires an active member/);
  });

  it('rejects reassigning a conversation to another tenant', async () => {
    // The citizen-consistency trigger (migration 66) fires first here and
    // already rejects the move; the point is the row cannot change partition.
    await expect(
      prisma.conversation.update({
        where: { id: conversationA },
        data: { tenantId: tenantB },
      }),
    ).rejects.toThrow(/cross-tenant citizen reference|tenant ownership is immutable/);
  });

  it('rejects reassigning an owned row whose tenant was set (owner immutability)', async () => {
    // inbox_events with no line has no other tenant trigger, so this isolates
    // the immutability rule itself: NULL → value is allowed, value → other is not.
    const event = await prisma.inboxEvent.create({
      data: { wamid: `wamid.${randomUUID()}`, phone: '+5491100000000', payload: {} },
    });
    await prisma.inboxEvent.update({
      where: { id: event.id },
      data: { tenantId: tenantA },
    });
    await expect(
      prisma.inboxEvent.update({ where: { id: event.id }, data: { tenantId: tenantB } }),
    ).rejects.toThrow(/tenant ownership is immutable/);
    await prisma.inboxEvent.delete({ where: { id: event.id } });
  });

  it('still rejects clearing the tenant owner', async () => {
    const event = await prisma.inboxEvent.create({
      data: {
        wamid: `wamid.${randomUUID()}`,
        phone: '+5491100000000',
        payload: {},
        tenantId: tenantA,
      },
    });
    await expect(
      prisma.inboxEvent.update({ where: { id: event.id }, data: { tenantId: null } }),
    ).rejects.toThrow(/tenant ownership is immutable/);
    await prisma.inboxEvent.delete({ where: { id: event.id } });
  });
});

describe('2.4C mandatory messaging scopes — runtime enforcement', () => {
  const prisma = new PrismaClient();
  const db = prisma as never;

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('rejects a repository constructed without any scope', () => {
    expect(() => new ConversationRepository(db, undefined as never)).toThrow(
      /Messaging tenant scope is required/,
    );
    expect(() => new MessageRepository(db, null as never)).toThrow(
      /Messaging tenant scope is required/,
    );
  });

  it('rejects a forged, unbranded scope object', () => {
    const forged = { kind: 'platform-historical', operation: 'forged', access: 'write' };
    expect(() => new ConversationRepository(db, forged as never)).toThrow(
      /Messaging tenant scope is required/,
    );
  });

  it('rejects a forged scope even when it impersonates a tenant context', async () => {
    const forged = {
      kind: 'tenant',
      access: 'write',
      context: { kind: 'tenant', tenantId: randomUUID(), permissions: [] },
    };
    expect(() => new MessageRepository(db, forged as never)).toThrow(
      /Messaging tenant scope is required/,
    );
  });

  it('infrastructure scope resolves routing but cannot read or write records', async () => {
    const scope = infrastructureMessagingScope('test.infra');
    const conversations = new ConversationRepository(db, scope);
    const messages = new MessageRepository(db, scope);

    await expect(conversations.listWithContext({ limit: 1 })).rejects.toMatchObject({
      statusCode: 403,
      code: 'MESSAGING_SCOPE_DENIED',
    });
    await expect(messages.listByConversation({ conversationId: randomUUID(), limit: 1 }))
      .rejects.toMatchObject({ statusCode: 403, code: 'MESSAGING_SCOPE_DENIED' });
    await expect(messages.create({ conversationId: randomUUID(), body: 'x', direction: 'inbound' }))
      .rejects.toMatchObject({ statusCode: 403, code: 'MESSAGING_SCOPE_DENIED' });
  });

  it('a read capability cannot write, even inside a verified tenant scope', async () => {
    const scope = verifiedTenantMessagingScope(randomUUID(), 'test.read-only', 'read');
    const conversations = new ConversationRepository(db, scope);
    await expect(conversations.setAttendanceMode(randomUUID(), 'human', false))
      .rejects.toMatchObject({ statusCode: 403, code: 'MESSAGING_SCOPE_DENIED' });
  });

  it('a historical scope never reads tenant-owned rows', async () => {
    const scope = historicalPlatformMessagingScope('test.historical-read', 'read');
    const conversations = new ConversationRepository(db, scope);
    const result = await conversations.listWithContext({ limit: 5 });
    const tenants = await prisma.conversation.findMany({
      where: { id: { in: result.items.map((item) => item.id) } },
      select: { tenantId: true },
    });
    expect(tenants.every((row) => row.tenantId === null)).toBe(true);
  });
});
