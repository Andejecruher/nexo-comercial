import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { createTenantMessagingRouter } from '../../routes/tenant-messaging.routes';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantOutboundMessagingGate } from '../../services/tenants/tenant-messaging-availability';
import {
  TenantOutboundMessagingService,
  tenantScopedIdempotencyKey,
} from '../../services/tenants/tenant-outbound-messaging.service';
import { TenantContextService, type TenantContext } from '../../services/tenants/tenant-context.service';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';
import { MetaApiError } from '../../utils/meta-error-parser';
import {
  DistributedRateLimiter,
  outboundMessagePolicy,
} from '../../services/rate-limit/distributed-rate-limiter.service';
import { DistributedSemaphore } from '../../services/concurrency/distributed-semaphore.service';
import { OutboxAdmissionService } from '../../services/events/outbox-admission.service';
import { destinationBucketKey } from '../../services/rate-limit/rate-limit-keys';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4F — tenant outbound messaging, outbox ownership and worker context.
 *
 * Runs against a fresh, disposable PostgreSQL database migrated from scratch.
 * The WhatsApp provider is a fake that records the line context of every call,
 * so credential selection is asserted without any real send.
 */
const admin = new PrismaClient();
const database = `nexo_outbound_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);

const READ = 'tenant.messaging.read';
const MANAGE = 'tenant.conversations.manage';
const SEND = 'tenant.messaging.send';

let db: PrismaClient;
let contexts: TenantContextService;
let capabilities: TenantCapabilityService;

interface Actor {
  id: string;
  email: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};
const lines: Record<string, string> = {};
const conversations: Record<string, string> = {};

async function makeTenant(key: string, status: TenantStatus): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: `Outbound ${key}`,
      slug: `outbound-${key}-${suffix}`,
      contactEmail: `outbound-${key}-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeUser(key: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `outbound-${key}-${suffix}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, email: user.email };
  actors[key] = actor;
  return actor;
}

async function grant(
  tenantId: string,
  userId: string,
  slugs: string[],
  status: TenantMembershipStatus = TenantMembershipStatus.active,
): Promise<{ membershipId: string; roleId: string }> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status, joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  return { membershipId: membership.id, roleId: role.id };
}

async function makeLine(
  key: string,
  tenantId: string | null,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${key}-${suffix}`,
      displayName: key,
      channel: 'whatsapp',
      isActive: true,
      whatsappPhoneNumberId: `pnid-${key}-${suffix}`,
      whatsappAccessToken: `token-${key}`,
      whatsappAppSecret: `secret-${key}`,
      ...overrides,
    },
  });
  lines[key] = line.id;
  return line.id;
}

async function makeConversation(
  key: string,
  tenantId: string | null,
  lineId: string | null,
  phone = `+52155${randomUUID().slice(0, 8)}`,
): Promise<string> {
  const citizen = await db.citizen.create({ data: { phone, tenantId } });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId, communicationLineId: lineId },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId, communicationLineId: lineId },
  });
  conversations[key] = conversation.id;
  return conversation.id;
}

async function contextFor(actorKey: string, tenantKey = 'A'): Promise<Extract<TenantContext, { kind: 'tenant' }>> {
  const context = await contexts.resolveForUser(actors[actorKey].id, tenants[tenantKey]);
  if (context.kind !== 'tenant') throw new Error('expected active tenant context');
  return context;
}

type ProviderCall = { lineId?: string; allowDefault?: boolean; to?: string };
type FakeProvider = {
  send: (
    payload: { to?: string },
    lineContext?: { lineId?: string; allowDefault?: boolean },
  ) => Promise<unknown>;
};

function makeProvider(): { calls: ProviderCall[]; provider: FakeProvider } {
  const calls: ProviderCall[] = [];
  const send = jest.fn(
    async (payload: { to?: string }, lineContext?: { lineId?: string; allowDefault?: boolean }) => {
      calls.push({
        lineId: lineContext?.lineId,
        allowDefault: lineContext?.allowDefault,
        to: payload.to,
      });
      return { messages: [{ id: `wamid-${randomUUID()}` }] };
    },
  );
  return { calls, provider: { send } };
}

function makeProcessor(
  provider: FakeProvider,
  enabled = true,
  distributedRateLimiter?: DistributedRateLimiter,
  extras: { semaphore?: DistributedSemaphore; holderId?: string } = {},
): OutboxProcessorService {
  return new OutboxProcessorService(db as unknown as PrismaService, provider as never, undefined, {
    tenantOutboundEnabled: () => enabled,
    tenantCapabilities: capabilities,
    ...(distributedRateLimiter ? { distributedRateLimiter } : {}),
    ...(extras.semaphore ? { distributedSemaphore: extras.semaphore } : {}),
    ...(extras.holderId ? { workerHolderId: extras.holderId } : {}),
  });
}

function makeService(
  gateEnabled = true,
  dispatch: () => Promise<void> = async () => undefined,
  outboxAdmission?: OutboxAdmissionService,
): TenantOutboundMessagingService {
  return new TenantOutboundMessagingService(
    db as unknown as PrismaService,
    { dispatchEvent: dispatch },
    new TenantOutboundMessagingGate(gateEnabled),
    outboxAdmission,
  );
}

function makeSemaphore(
  overrides: Partial<{ globalCapacity: number; tenantCapacity: number; lineCapacity: number; leaseSeconds: number }> = {},
): DistributedSemaphore {
  return new DistributedSemaphore(db, {
    globalCapacity: 2,
    tenantCapacity: 1,
    lineCapacity: 1,
    leaseSeconds: 60,
    ...overrides,
  });
}

async function send(
  service: TenantOutboundMessagingService,
  actorKey: string,
  conversationId: string,
  body: string,
  key: string,
  tenantKey = 'A',
): Promise<{ messageId: string; outboxEventId: string; isReplay: boolean }> {
  return service.send({
    context: await contextFor(actorKey, tenantKey),
    conversationId,
    body,
    idempotencyKey: key,
  });
}

async function phoneOf(conversationId: string): Promise<string> {
  const conversation = await db.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    include: { citizen: { select: { phone: true } } },
  });
  if (!conversation.citizen.phone) throw new Error('fixture conversation has no phone');
  return conversation.citizen.phone;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  contexts = new TenantContextService(db as unknown as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  capabilities = new TenantCapabilityService(db as unknown as PrismaService, {
    // The global send gate is asserted separately; this suite tests the
    // per-tenant capability row and worker ownership.
    messaging_outbound: () => true,
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);

  await makeUser('senderA');
  await grant(tenants.A, actors.senderA.id, [READ, MANAGE, SEND]);
  await makeUser('senderB');
  await grant(tenants.B, actors.senderB.id, [READ, MANAGE, SEND]);
  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);

  await db.tenantCapability.createMany({
    data: (['messaging_read', 'messaging_outbound'] as const).flatMap((capability) =>
      [tenants.A, tenants.B].map((tenantId) => ({
        tenantId,
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: actors.senderA.id,
      })),
    ),
  });
  await makeUser('suspendedMember');
  await grant(tenants.A, actors.suspendedMember.id, [READ, MANAGE, SEND], TenantMembershipStatus.suspended);
  await makeUser('senderC');
  await grant(tenants.C, actors.senderC.id, [READ, MANAGE, SEND]);

  await makeLine('A', tenants.A);
  await makeLine('B', tenants.B);
  await makeLine('inactiveA', tenants.A, { isActive: false });
  await makeLine('noCredentialsA', tenants.A, {
    whatsappAccessToken: null,
    whatsappAppSecret: null,
  });
  // Explicit historical platform line: must never be borrowed by a tenant event.
  await makeLine('historicalDefault', null, { isDefault: true });

  await makeConversation('convA', tenants.A, lines.A);
  await makeConversation('convB', tenants.B, lines.B);
  await makeConversation('convInactive', tenants.A, lines.inactiveA);
  await makeConversation('convNoCred', tenants.A, lines.noCredentialsA);
}, 180_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('2.4F outbound authorization', () => {
  it('01. an authorized sender persists message and outbox atomically with full ownership', async () => {
    const service = makeService();
    const result = await send(service, 'senderA', conversations.convA, 'hola tenant A', 'auth-key-01');
    expect(result.isReplay).toBe(false);

    const message = await db.message.findUniqueOrThrow({ where: { id: result.messageId } });
    expect(message.tenantId).toBe(tenants.A);
    expect(message.conversationId).toBe(conversations.convA);
    expect(message.sendByUserId).toBe(actors.senderA.id);

    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: result.outboxEventId } });
    expect(event.tenantId).toBe(tenants.A);
    expect(event.messageId).toBe(result.messageId);
    expect(event.conversationId).toBe(conversations.convA);
    expect(event.communicationLineId).toBe(lines.A);
    expect(event.actorUserId).toBe(actors.senderA.id);
    expect(event.idempotencyKey).toBe(tenantScopedIdempotencyKey(tenants.A, 'auth-key-01'));
    expect(JSON.stringify(event.payload)).not.toContain('token-A');
    expect(JSON.stringify(event.payload)).not.toContain('secret-A');
  });

  it('02. a read-only member cannot send', async () => {
    const before = await db.message.count();
    await expect(
      send(makeService(), 'readerA', conversations.convA, 'nope', 'auth-key-02'),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await db.message.count()).toBe(before);
  });

  it('03. a suspended membership cannot build an active context', async () => {
    await expect(contextFor('suspendedMember')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('04. a suspended tenant cannot build an active context', async () => {
    await expect(contextFor('senderC', 'C')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('05. a conversation of another tenant is a 404 and writes nothing', async () => {
    const before = await db.message.count();
    await expect(
      send(makeService(), 'senderA', conversations.convB, 'cross', 'auth-key-05'),
    ).rejects.toMatchObject({ statusCode: 404, code: 'CONVERSATION_NOT_FOUND' });
    expect(await db.message.count()).toBe(before);
  });

  it('06. an inactive line blocks the send', async () => {
    await expect(
      send(makeService(), 'senderA', conversations.convInactive, 'inactive', 'auth-key-06'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'COMMUNICATION_LINE_INACTIVE' });
  });

  it('07. missing line credentials block the send instead of falling back', async () => {
    await expect(
      send(makeService(), 'senderA', conversations.convNoCred, 'no creds', 'auth-key-07'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'COMMUNICATION_LINE_NOT_CONFIGURED' });
  });

  it('08. a disabled module gate rejects even with the send permission', async () => {
    const before = await db.message.count();
    await expect(
      send(makeService(false), 'senderA', conversations.convA, 'disabled', 'auth-key-08'),
    ).rejects.toMatchObject({ statusCode: 403, code: 'TENANT_MESSAGING_SEND_NOT_ENABLED' });
    expect(await db.message.count()).toBe(before);
  });
});

describe('2.4F idempotency and atomicity', () => {
  it('09. the same key and content replays the original intent', async () => {
    const service = makeService();
    const first = await send(service, 'senderA', conversations.convA, 'replay me', 'idem-key-09');
    const second = await send(service, 'senderA', conversations.convA, 'replay me', 'idem-key-09');
    expect(second.isReplay).toBe(true);
    expect(second.messageId).toBe(first.messageId);
    expect(second.outboxEventId).toBe(first.outboxEventId);
    expect(
      await db.outboxEvent.count({
        where: { idempotencyKey: tenantScopedIdempotencyKey(tenants.A, 'idem-key-09') },
      }),
    ).toBe(1);
  });

  it('10. the same key with different content is rejected', async () => {
    const service = makeService();
    await send(service, 'senderA', conversations.convA, 'original', 'idem-key-10');
    await expect(
      send(service, 'senderA', conversations.convA, 'different', 'idem-key-10'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('11. the same client key in two tenants never collides', async () => {
    const service = makeService();
    const a = await send(service, 'senderA', conversations.convA, 'from A', 'shared-key', 'A');
    const b = await send(service, 'senderB', conversations.convB, 'from B', 'shared-key', 'B');
    expect(a.messageId).not.toBe(b.messageId);
    const tenantsOfEvents = await db.outboxEvent.findMany({
      where: { id: { in: [a.outboxEventId, b.outboxEventId] } },
      select: { tenantId: true },
    });
    expect(new Set(tenantsOfEvents.map((row) => row.tenantId))).toEqual(
      new Set([tenants.A, tenants.B]),
    );
  });

  it('12. concurrent identical requests create exactly one intent', async () => {
    const service = makeService();
    const results = await Promise.all([
      send(service, 'senderA', conversations.convA, 'concurrent', 'idem-key-12'),
      send(service, 'senderA', conversations.convA, 'concurrent', 'idem-key-12'),
    ]);
    expect(new Set(results.map((r) => r.messageId)).size).toBe(1);
    expect(
      await db.message.count({
        where: { idempotencyKey: tenantScopedIdempotencyKey(tenants.A, 'idem-key-12') },
      }),
    ).toBe(1);
    expect(
      await db.outboxEvent.count({
        where: { idempotencyKey: tenantScopedIdempotencyKey(tenants.A, 'idem-key-12') },
      }),
    ).toBe(1);
  });

  it('13. an outbox insert failure rolls the message back (no orphan)', async () => {
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_block_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.phone = 'blocked-atomic' THEN
          RAISE EXCEPTION 'blocked for atomicity test';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER test_block_outbox BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION test_block_outbox();
    `);
    try {
      const citizen = await db.citizen.create({
        data: { phone: 'blocked-atomic', tenantId: tenants.A },
      });
      const conversation = await db.conversation.create({
        data: { citizenId: citizen.id, tenantId: tenants.A, communicationLineId: lines.A },
      });
      await db.conversationMeta.create({
        data: { conversationId: conversation.id, tenantId: tenants.A, communicationLineId: lines.A },
      });
      const before = await db.message.count();
      await expect(
        send(makeService(), 'senderA', conversation.id, 'atomic', 'idem-13'),
      ).rejects.toThrow();
      expect(await db.message.count()).toBe(before);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_block_outbox ON outbox_events');
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_block_outbox()');
    }
  });

  it('14. PostgreSQL allows one tenant key per tenant and rejects a duplicate', async () => {
    const intent = await send(makeService(), 'senderA', conversations.convA, 'unique me', 'idem-key-14');
    const first = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    await expect(
      db.outboxEvent.create({
        data: {
          tenantId: tenants.A,
          conversationId: first.conversationId,
          messageId: first.messageId,
          communicationLineId: first.communicationLineId,
          idempotencyKey: first.idempotencyKey,
          phone: first.phone,
          payload: first.payload as object,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('2.4F PostgreSQL ownership constraints', () => {
  it('15. an outbox event cannot reference another tenant message/conversation/line', async () => {
    const foreignMessage = await db.message.create({
      data: { conversationId: conversations.convB, tenantId: tenants.B, direction: 'outbound', body: 'b' },
    });
    const key = `cross-${randomUUID()}`;
    await expect(
      db.outboxEvent.create({
        data: {
          tenantId: tenants.A,
          conversationId: conversations.convB,
          messageId: foreignMessage.id,
          communicationLineId: lines.B,
          idempotencyKey: key,
          phone: '5215500000000',
          payload: { waPayload: { messaging_product: 'whatsapp', type: 'text', to: '5215500000000', text: { body: 'x' } } },
        },
      }),
    ).rejects.toThrow();
  });

  it('16. a tenant event without message, conversation or line is rejected', async () => {
    await expect(
      db.outboxEvent.create({
        data: {
          tenantId: tenants.A,
          conversationId: conversations.convA,
          communicationLineId: lines.A,
          idempotencyKey: `incomplete-${randomUUID()}`,
          phone: '5215500000000',
          payload: {},
        },
      }),
    ).rejects.toThrow();
  });

  it('17. the outbox owner cannot be cleared or reassigned', async () => {
    const event = await db.outboxEvent.findFirstOrThrow({ where: { tenantId: tenants.A } });
    await expect(
      db.outboxEvent.update({ where: { id: event.id }, data: { tenantId: null } }),
    ).rejects.toThrow();
    await expect(
      db.outboxEvent.update({ where: { id: event.id }, data: { tenantId: tenants.B } }),
    ).rejects.toThrow();
  });

  it('18. the outbox ownership links are immutable', async () => {
    const event = await db.outboxEvent.findFirstOrThrow({ where: { tenantId: tenants.A } });
    const otherMessage = await db.message.create({
      data: {
        conversationId: conversations.convA,
        tenantId: tenants.A,
        direction: 'outbound',
        body: 'other message',
      },
    });
    await expect(
      db.outboxEvent.update({ where: { id: event.id }, data: { messageId: otherMessage.id } }),
    ).rejects.toThrow();
  });

  it('19. deleting a parent with a pending outbox event is restricted', async () => {
    const event = await db.outboxEvent.findFirstOrThrow({ where: { tenantId: tenants.A } });
    await expect(
      db.message.delete({ where: { id: event.messageId! } }),
    ).rejects.toThrow();
    await expect(
      db.communicationLine.delete({ where: { id: event.communicationLineId! } }),
    ).rejects.toThrow();
  });
});

describe('2.4F tenant worker context', () => {
  it('20. the worker sends with the persisted line and never with the default', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'worker send', 'worker-20');
    const { calls, provider } = makeProvider();
    await expect(makeProcessor(provider).processEventById(intent.outboxEventId)).resolves.toBe(
      'processed',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.lineId).toBe(lines.A);
    expect(calls[0]?.allowDefault).toBe(false);

    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(event.status).toBe('sent');
    const message = await db.message.findUniqueOrThrow({ where: { id: intent.messageId } });
    expect(message.externalMessageId).toBe(event.wamid);
  });

  it('21. a tampered payload cannot change tenant, line or recipient', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'tamper', 'worker-21');
    await db.outboxEvent.update({
      where: { id: intent.outboxEventId },
      data: {
        payload: {
          waPayload: {
            messaging_product: 'whatsapp',
            type: 'text',
            to: '5215599999999',
            text: { body: 'redirected' },
          },
          lineContext: { lineId: lines.B },
        },
      },
    });
    const { calls, provider } = makeProvider();
    await makeProcessor(provider).processEventById(intent.outboxEventId);
    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(event.status).toBe('dead_lettered');
    expect(event.lastError).toBe('OUTBOX_RECIPIENT_MISMATCH');
    expect(event.tenantId).toBe(tenants.A);
  });

  it('21b. tampering only the payload line context cannot switch the line', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'tamper line', 'worker-21b');
    const recipient = await phoneOf(conversations.convA);
    await db.outboxEvent.update({
      where: { id: intent.outboxEventId },
      data: {
        payload: {
          waPayload: {
            messaging_product: 'whatsapp',
            type: 'text',
            to: recipient,
            text: { body: 'tamper line' },
          },
          lineContext: { lineId: lines.B },
        },
      },
    });
    const { calls, provider } = makeProvider();
    await makeProcessor(provider).processEventById(intent.outboxEventId);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.lineId).toBe(lines.A);
    expect(calls[0]?.allowDefault).toBe(false);
  });

  it('22. a line without credentials never falls back to the historical default', async () => {
    const recipient = await phoneOf(conversations.convNoCred);
    const message = await db.message.create({
      data: {
        conversationId: conversations.convNoCred,
        tenantId: tenants.A,
        direction: 'outbound',
        body: 'no credentials',
        idempotencyKey: `manual-${randomUUID()}`,
      },
    });
    const key = `manual-${randomUUID()}`;
    const event = await db.outboxEvent.create({
      data: {
        tenantId: tenants.A,
        conversationId: conversations.convNoCred,
        messageId: message.id,
        communicationLineId: lines.noCredentialsA,
        actorUserId: actors.senderA.id,
        idempotencyKey: key,
        correlationId: key,
        phone: recipient,
        payload: {
          waPayload: {
            messaging_product: 'whatsapp',
            type: 'text',
            to: recipient,
            text: { body: 'x' },
          },
          lineContext: { lineId: lines.noCredentialsA },
        },
      },
    });
    const { calls, provider } = makeProvider();
    await makeProcessor(provider).processEventById(event.id);
    expect(calls).toHaveLength(0);
    const fresh = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.status).toBe('dead_lettered');
    expect(fresh.lastError).toBe('COMMUNICATION_LINE_NOT_CONFIGURED');
  });

  it('23. revoked membership blocks a previously accepted send', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'revoke member', 'worker-23');
    const membership = await db.tenantMembership.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId: tenants.A, userId: actors.senderA.id } },
    });
    await db.tenantMembership.update({
      where: { id: membership.id },
      data: { status: TenantMembershipStatus.suspended },
    });
    try {
      const { calls, provider } = makeProvider();
      await makeProcessor(provider).processEventById(intent.outboxEventId);
      expect(calls).toHaveLength(0);
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
      expect(event.status).toBe('dead_lettered');
      expect(event.lastError).toBe('ACTOR_MEMBERSHIP_REVOKED');
    } finally {
      await db.tenantMembership.update({
        where: { id: membership.id },
        data: { status: TenantMembershipStatus.active },
      });
    }
  });

  it('24. revoked send permission blocks a previously accepted send', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'revoke perm', 'worker-24');
    const membership = await db.tenantMembership.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId: tenants.A, userId: actors.senderA.id } },
    });
    const role = await db.tenantMembershipRole.findFirstOrThrow({
      where: { membershipId: membership.id },
    });
    const permission = await db.permission.findUniqueOrThrow({ where: { slug: SEND } });
    await db.tenantRolePermission.delete({
      where: {
        tenantId_tenantRoleId_permissionId: {
          tenantId: tenants.A,
          tenantRoleId: role.tenantRoleId,
          permissionId: permission.id,
        },
      },
    });
    try {
      const { calls, provider } = makeProvider();
      await makeProcessor(provider).processEventById(intent.outboxEventId);
      expect(calls).toHaveLength(0);
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
      expect(event.lastError).toBe('MESSAGING_SEND_PERMISSION_REVOKED');
    } finally {
      await db.tenantRolePermission.create({
        data: {
          tenantId: tenants.A,
          tenantRoleId: role.tenantRoleId,
          permissionId: permission.id,
        },
      });
    }
  });

  it('25. a suspended tenant blocks a previously accepted send', async () => {
    const service = makeService();
    const intent = await send(service, 'senderB', conversations.convB, 'tenant suspend', 'worker-25', 'B');
    await db.tenant.update({ where: { id: tenants.B }, data: { status: TenantStatus.suspended } });
    try {
      const { calls, provider } = makeProvider();
      await makeProcessor(provider).processEventById(intent.outboxEventId);
      expect(calls).toHaveLength(0);
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
      expect(event.lastError).toBe('TENANT_NOT_ACTIVE');
    } finally {
      await db.tenant.update({ where: { id: tenants.B }, data: { status: TenantStatus.active } });
    }
  });

  it('26. a disabled module pauses the durable intent without sending', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'paused', 'worker-26');
    const { calls, provider } = makeProvider();
    await makeProcessor(provider, false).processEventById(intent.outboxEventId);
    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(event.status).toBe('pending');
  });

  it('27. two concurrent workers send the event only once', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'concurrent worker', 'worker-27');
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sends = 0;
    const sendMock = jest.fn(async () => {
      sends += 1;
      await gate;
      return { messages: [{ id: `wamid-${randomUUID()}` }] };
    });
    const provider = { send: sendMock };
    const first = makeProcessor(provider).processEventById(intent.outboxEventId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = makeProcessor(provider)
      .processEventById(intent.outboxEventId)
      .catch((error: unknown) => error);
    release?.();
    await first;
    await second;
    expect(sends).toBe(1);
  });

  it('28. an expired lease is recoverable', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'stale lease', 'worker-28');
    await db.outboxEvent.update({
      where: { id: intent.outboxEventId },
      data: {
        status: 'sending',
        lockedAt: new Date(Date.now() - 10 * 60_000),
        lockedBy: 'dead-worker',
      },
    });
    const { calls, provider } = makeProvider();
    await makeProcessor(provider).processEventById(intent.outboxEventId);
    expect(calls).toHaveLength(1);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(event.status).toBe('sent');
  });

  it('29. an ambiguous provider outcome is not resent automatically', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'uncertain', 'worker-29');
    const sendMock = jest.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const processor = makeProcessor({ send: sendMock });
    await processor.processEventById(intent.outboxEventId);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(event.status).toBe('dead_lettered');
    expect(event.lastError).toBe('TypeError:UNCERTAIN');
    const message = await db.message.findUniqueOrThrow({ where: { id: intent.messageId } });
    expect((message.meta as Record<string, unknown>).deliveryState).toBe('uncertain');

    await expect(processor.processEventById(intent.outboxEventId)).resolves.toBe('noop');
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('30. a retryable failure keeps ownership and later succeeds', async () => {
    const service = makeService();
    const intent = await send(service, 'senderA', conversations.convA, 'retry', 'worker-30');
    const sendMock = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new MetaApiError('provider busy', 500, undefined, true))
      .mockResolvedValueOnce({ messages: [{ id: 'wamid-retried' }] });
    const processor = makeProcessor({ send: sendMock });
    await processor.processEventById(intent.outboxEventId);
    const failed = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(failed.status).toBe('failed');
    expect(failed.retryCount).toBe(1);
    expect(failed.tenantId).toBe(tenants.A);
    expect(failed.nextRetryAt).not.toBeNull();

    await processor.processEventById(intent.outboxEventId);
    const sent = await db.outboxEvent.findUniqueOrThrow({ where: { id: intent.outboxEventId } });
    expect(sent.status).toBe('sent');
    expect(sent.wamid).toBe('wamid-retried');
    expect(sent.tenantId).toBe(tenants.A);
  });

  it('31. a historical event keeps the legacy path', async () => {
    const key = `legacy-${randomUUID()}`;
    const event = await db.outboxEvent.create({
      data: {
        phone: '5215500000000',
        idempotencyKey: key,
        payload: {
          waPayload: {
            messaging_product: 'whatsapp',
            type: 'template',
            to: '5215500000000',
            template: { name: 'welcome', language: { code: 'es' } },
          },
        },
      },
    });
    const { calls, provider } = makeProvider();
    await makeProcessor(provider).processEventById(event.id);
    expect(calls).toHaveLength(1);
    const fresh = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fresh.status).toBe('sent');
    expect(fresh.tenantId).toBeNull();
  });
});

describe('2.4F HTTP outbound boundary', () => {
  const base = '/api/v1/tenant/messaging/conversations';

  function tokenFor(actor: Actor): string {
    return `Bearer ${signAccessToken({
      id: actor.id,
      email: actor.email,
      fullName: actor.email,
      roles: [],
    })}`;
  }

  function httpApp(gateEnabled = true) {
    const service = makeService(gateEnabled);
    return createTestApp((_app, router) => {
      router.use(
        '/api/v1/tenant/messaging',
        createTenantMessagingRouter({
          contexts,
          prisma: db as unknown as PrismaService,
          capabilities,
          outbound: {
            gate: new TenantOutboundMessagingGate(gateEnabled),
            service,
          },
        }),
      );
    });
  }

  it('32. HTTP send creates the intent and ignores a foreign tenantId in the body', async () => {
    const app = httpApp();
    const res = await request(app)
      .post(`${base}/${conversations.convA}/messages`)
      .set('Authorization', tokenFor(actors.senderA))
      .set('X-Tenant-ID', tenants.A)
      .set('Idempotency-Key', 'http-outbound-32')
      .send({ body: 'http send', tenantId: tenants.B });
    expect(res.status).toBe(201);
    const message = await db.message.findUniqueOrThrow({
      where: { idempotencyKey: tenantScopedIdempotencyKey(tenants.A, 'http-outbound-32') },
    });
    expect(message.tenantId).toBe(tenants.A);
    expect(message.conversationId).toBe(conversations.convA);
  });

  it('33. HTTP send without tenant.messaging.send is denied', async () => {
    const app = httpApp();
    const res = await request(app)
      .post(`${base}/${conversations.convA}/messages`)
      .set('Authorization', tokenFor(actors.readerA))
      .set('X-Tenant-ID', tenants.A)
      .set('Idempotency-Key', 'http-outbound-33')
      .send({ body: 'nope' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('34. HTTP send to another tenant conversation is 404', async () => {
    const app = httpApp();
    const res = await request(app)
      .post(`${base}/${conversations.convB}/messages`)
      .set('Authorization', tokenFor(actors.senderA))
      .set('X-Tenant-ID', tenants.A)
      .set('Idempotency-Key', 'http-outbound-34')
      .send({ body: 'cross' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CONVERSATION_NOT_FOUND');
  });

  it('35. HTTP send stays closed when the module gate is disabled', async () => {
    const app = httpApp(false);
    const res = await request(app)
      .post(`${base}/${conversations.convA}/messages`)
      .set('Authorization', tokenFor(actors.senderA))
      .set('X-Tenant-ID', tenants.A)
      .set('Idempotency-Key', 'http-outbound-35')
      .send({ body: 'closed' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_MESSAGING_SEND_NOT_ENABLED');
  });
});

describe('2.7C shared line budget in the outbox', () => {
  it('36. an exhausted line budget defers the intent without sending or marking it uncertain', async () => {
    const intent = await send(
      makeService(),
      'senderA',
      conversations.convA,
      'deferido por presupuesto',
      `rate-defer-${randomUUID()}`,
    );
    const limiter = new DistributedRateLimiter(
      db,
      [
        outboundMessagePolicy({
          linePerSecond: 0.001,
          burst: 1,
          tenantPerSecond: 0.001,
          tenantBurst: 1,
        }),
      ],
    );
    // Consume el único token de la línea/tenant antes de procesar el intent.
    const pre = await limiter.acquire({
      policy: 'outbound_message',
      dimensions: { tenant: tenants.A, line: lines.A },
    });
    expect(pre.admitted).toBe(true);

    const { calls, provider } = makeProvider();
    await expect(
      makeProcessor(provider, true, limiter).processEventById(intent.outboxEventId),
    ).resolves.toBe('processed');

    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { id: intent.outboxEventId },
    });
    expect(event.status).toBe('failed');
    expect(event.lastError).toBe('RATE_LIMIT_DEFERRED');
    expect(event.retryCount).toBe(0);
    expect(event.sendAttemptToken).toBeNull();
    expect(event.sendAttemptedAt).toBeNull();
    expect(event.nextRetryAt).not.toBeNull();

    const message = await db.message.findUniqueOrThrow({ where: { id: intent.messageId } });
    const meta = (message.meta ?? {}) as Record<string, unknown>;
    expect(meta.deliveryState).not.toBe('uncertain');
  });

  it('37. coordination failure defers instead of sending or falling back locally', async () => {
    const intent = await send(
      makeService(),
      'senderA',
      conversations.convA,
      'sin coordinación',
      `rate-down-${randomUUID()}`,
    );
    const broken = new DistributedRateLimiter(
      {
        $transaction: async () => {
          throw new Error('database unavailable');
        },
      } as never,
      [
        outboundMessagePolicy({
          linePerSecond: 5,
          tenantPerSecond: 20,
        }),
      ],
    );
    const { calls, provider } = makeProvider();
    await expect(
      makeProcessor(provider, true, broken).processEventById(intent.outboxEventId),
    ).resolves.toBe('processed');

    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { id: intent.outboxEventId },
    });
    expect(event.lastError).toBe('RATE_LIMIT_COORDINATION_UNAVAILABLE');
    expect(event.status).toBe('failed');
    expect(event.sendAttemptToken).toBeNull();
  });
});

describe('2.7D distributed concurrency, fairness and backpressure', () => {
  /** A semaphore whose acquisition runs a hook after the slots are persisted. */
  function semaphoreWithHook(hook: () => Promise<void>): DistributedSemaphore {
    const real = makeSemaphore();
    return {
      acquire: async (request: Parameters<DistributedSemaphore['acquire']>[0]) => {
        const result = await real.acquire(request);
        if (result.admitted) await hook();
        return result;
      },
      areHeld: real.areHeld.bind(real),
      release: real.release.bind(real),
      releaseAll: real.releaseAll.bind(real),
      renew: real.renew.bind(real),
      pruneExpired: real.pruneExpired.bind(real),
      getPolicy: real.getPolicy.bind(real),
    } as DistributedSemaphore;
  }

  it('38. two workers share the tenant/line cap and a denial defers without uncertain', async () => {
    const first = await send(makeService(), 'senderA', conversations.convA, 'slot one', `slot-1-${randomUUID()}`);
    const second = await send(makeService(), 'senderA', conversations.convA, 'slot two', `slot-2-${randomUUID()}`);

    let active = 0;
    let maxActive = 0;
    const calls: string[] = [];
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let reachedProvider!: () => void;
    const atProvider = new Promise<void>((resolve) => {
      reachedProvider = resolve;
    });
    const provider = {
      send: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        calls.push('send');
        reachedProvider();
        await providerGate;
        active -= 1;
        return { messages: [{ id: `wamid-${randomUUID()}` }] };
      },
    };
    const semaphore = makeSemaphore();
    const processorA = makeProcessor(provider as never, true, undefined, {
      semaphore,
      holderId: 'worker-a',
    });
    const processorB = makeProcessor(provider as never, true, undefined, {
      semaphore,
      holderId: 'worker-b',
    });

    const firstRun = processorA.processEventById(first.outboxEventId);
    await atProvider;
    // Second worker runs while the first holds all its slots.
    await processorB.processEventById(second.outboxEventId);
    releaseProvider();
    await firstRun;
    expect(maxActive).toBe(1);

    const deferred = await db.outboxEvent.findUniqueOrThrow({
      where: { id: second.outboxEventId },
    });
    const sent = await db.outboxEvent.findUniqueOrThrow({
      where: { id: first.outboxEventId },
    });
    expect(sent.status).toBe('sent');
    expect(deferred.status).toBe('failed');
    expect(deferred.lastError).toBe('CONCURRENCY_DEFERRED');
    expect(deferred.retryCount).toBe(0);
    expect(deferred.sendAttemptToken).toBeNull();
    expect(deferred.sendAttemptedAt).toBeNull();
    expect(
      await db.concurrencyLease.count({ where: { jobId: first.outboxEventId } }),
    ).toBe(0);

    // Retry after capacity is free succeeds; no duplicate provider call.
    await processorA.processEventById(second.outboxEventId);
    expect(calls).toHaveLength(2);
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: second.outboxEventId } })).status).toBe('sent');
  });

  it('39. a worker whose lease was replaced during preparation never sends', async () => {
    const intent = await send(makeService(), 'senderA', conversations.convA, 'lease lost', `lease-lost-${randomUUID()}`);
    let sendCalls = 0;
    const provider = {
      send: async () => {
        sendCalls += 1;
        return { messages: [{ id: `wamid-${randomUUID()}` }] };
      },
    };
    const semaphore = semaphoreWithHook(async () => {
      // Second connection wins the row while the obsolete worker is between
      // preparation and the external call.
      await db.outboxEvent.update({
        where: { id: intent.outboxEventId },
        data: { sendAttemptToken: 'winner-token', lockedBy: 'winner-worker' },
      });
    });
    const processor = makeProcessor(provider as never, true, undefined, {
      semaphore,
      holderId: 'obsolete-worker',
    });

    await expect(processor.processEventById(intent.outboxEventId)).resolves.toBe('processed');
    expect(sendCalls).toBe(0);
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { id: intent.outboxEventId },
    });
    // The obsolete worker neither sent nor overwrote the winner's fence.
    expect(event.sendAttemptToken).toBe('winner-token');
    expect(event.lockedBy).toBe('winner-worker');
    expect(await db.concurrencyLease.count({ where: { jobId: intent.outboxEventId } })).toBe(0);
  });

  it('40. revocation after slot acquisition prevents the provider call', async () => {
    const intent = await send(makeService(), 'senderA', conversations.convA, 'revoked', `revoked-${randomUUID()}`);
    const { calls, provider } = makeProvider();
    const semaphore = semaphoreWithHook(async () => {
      await db.communicationLine.update({
        where: { id: lines.A },
        data: { isActive: false },
      });
    });
    const processor = makeProcessor(provider, true, undefined, {
      semaphore,
      holderId: 'revocation-worker',
    });

    await processor.processEventById(intent.outboxEventId);
    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { id: intent.outboxEventId },
    });
    expect(event.lastError).toBe('COMMUNICATION_LINE_INACTIVE');
    expect(await db.concurrencyLease.count({ where: { jobId: intent.outboxEventId } })).toBe(0);

    await db.communicationLine.update({ where: { id: lines.A }, data: { isActive: true } });
  });

  it('41. queue admission rejects a saturated tenant atomically and recovers', async () => {
    const depth = await new OutboxAdmissionService(db, { limit: 1 }).queueDepth(tenants.A);
    const admission = new OutboxAdmissionService(db, { limit: depth + 1 });
    const service = makeService(true, async () => undefined, admission);

    const accepted = await send(service, 'senderA', conversations.convA, 'admitted', `admit-${randomUUID()}`);
    const before = await db.outboxEvent.count({ where: { tenantId: tenants.A } });
    await expect(
      send(service, 'senderA', conversations.convA, 'rejected', `admit-${randomUUID()}`),
    ).rejects.toMatchObject({ statusCode: 429, code: 'OUTBOUND_QUEUE_SATURATED' });
    expect(await db.outboxEvent.count({ where: { tenantId: tenants.A } })).toBe(before);

    await db.outboxEvent.update({
      where: { id: accepted.outboxEventId },
      data: { status: 'sent' },
    });
    await expect(
      send(service, 'senderA', conversations.convA, 'after drain', `admit-${randomUUID()}`),
    ).resolves.toMatchObject({ isReplay: false });
  });

  it('42. an exhausted rate budget defers before acquiring concurrency slots', async () => {
    const intent = await send(makeService(), 'senderA', conversations.convA, 'no budget', `budget-first-${randomUUID()}`);
    const policy = outboundMessagePolicy({
      linePerSecond: 0.01,
      burst: 1,
      tenantPerSecond: 0.01,
      tenantBurst: 1,
    });
    const limiter = new DistributedRateLimiter(db, [policy]);
    const phone = await phoneOf(conversations.convA);
    // Earlier scenarios share policy/dimension keys; start this one from a
    // known full bucket instead of inheriting their tokens.
    await db.rateLimitBucket.deleteMany({
      where: {
        bucketKey: {
          in: [tenants.A, lines.A, destinationBucketKey(phone)],
        },
      },
    });
    const exhausted = await limiter.acquire({
      policy: 'outbound_message',
      dimensions: { tenant: tenants.A, line: lines.A, destination: destinationBucketKey(phone) },
    });
    expect(exhausted.admitted).toBe(true);

    const { calls, provider } = makeProvider();
    const processor = makeProcessor(provider, true, limiter, {
      semaphore: makeSemaphore(),
      holderId: 'budget-worker',
    });
    await processor.processEventById(intent.outboxEventId);

    expect(calls).toHaveLength(0);
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { id: intent.outboxEventId },
    });
    expect(event.lastError).toBe('RATE_LIMIT_DEFERRED');
    expect(event.retryCount).toBe(0);
    expect(event.sendAttemptToken).toBeNull();
    // No slot was held while waiting for the temporal budget.
    expect(await db.concurrencyLease.count({ where: { jobId: intent.outboxEventId } })).toBe(0);
  });
});
