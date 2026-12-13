import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { BulkActionQueue } from '../../services/bulk/bulk-action-queue.service';
import { TenantBulkActionService } from '../../services/bulk/tenant-bulk-action.service';
import { ConversationBulkRepository } from '../../repositories/conversation-bulk.repository';
import { infrastructureBulkScope, verifiedTenantBulkScope } from '../../repositories/bulk-scope';
import { normalizedRecipientIdentity } from '../../services/campaigns/campaign-eligibility.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService, type TenantContext } from '../../services/tenants/tenant-context.service';
import { TenantOutboundMessagingGate } from '../../services/tenants/tenant-messaging-availability';
import { TenantOutboundMessagingService } from '../../services/tenants/tenant-outbound-messaging.service';
import { OutboxAdmissionService } from '../../services/events/outbox-admission.service';
import type { PrismaService } from '../../services/prisma.service';
import { createTenantBulkRouter } from '../../routes/tenant-bulk.routes';
import { signAccessToken } from '../../utils/token.util';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7F.1-2.7F.3 — tenant-aware bulk ownership, per-item authorization and
 * domain-service integration on disposable PostgreSQL.
 *
 * The outbound service is the real TenantOutboundMessagingService; only the
 * provider dispatch is faked, so the test proves that a bulk send produces the
 * same durable message + Outbox intent as an individual send and never calls
 * the provider directly from the bulk worker.
 */
const admin = new PrismaClient();
const database = `tenant_bulk_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);

const WORKSPACE = 'tenant.workspace.read';
const READ = 'tenant.messaging.read';
const SEND = 'tenant.messaging.send';
const MANAGE = 'tenant.conversations.manage';
const TICKETS_MANAGE = 'tenant.tickets.manage';
const TICKETS_READ = 'tenant.tickets.read';

let db: PrismaClient;
let prisma: PrismaService;
let contexts: TenantContextService;
let capabilities: TenantCapabilityService;
let queue: BulkActionQueue;

const tenants: Record<string, string> = {};
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
const lines: Record<string, string> = {};
const conversations: Record<string, string> = {};

function p(): PrismaService {
  return db as unknown as PrismaService;
}

async function makeTenant(key: string, status: TenantStatus = TenantStatus.active): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: `Bulk ${key}`,
      slug: `bulk-${key}-${suffix}`,
      contactEmail: `bulk-${key}-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeUser(key: string): Promise<string> {
  const user = await db.user.create({
    data: {
      email: `bulk-${key}-${suffix}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  users[key] = user.id;
  return user.id;
}

async function grant(
  tenantId: string,
  userId: string,
  slugs: string[],
  status: TenantMembershipStatus = TenantMembershipStatus.active,
): Promise<string> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status, joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set([WORKSPACE, ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  memberships[`${tenantId}:${userId}`] = membership.id;
  return membership.id;
}

async function makeLine(key: string, tenantId: string): Promise<string> {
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
    },
  });
  lines[key] = line.id;
  return line.id;
}

async function makeConversation(key: string, tenantId: string, lineId: string): Promise<string> {
  const citizen = await db.citizen.create({
    data: { tenantId, phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}` },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId, communicationLineId: lineId },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId, communicationLineId: lineId },
  });
  conversations[key] = conversation.id;
  return conversation.id;
}

async function makeTicket(tenantId: string, conversationId: string): Promise<string> {
  const conversation = await db.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  const ticket = await db.ticket.create({
    data: {
      tenantId,
      conversationId,
      citizenId: conversation.citizenId,
      folio: `T-${randomUUID().slice(0, 8)}`,
      status: 'OPEN',
    },
  });
  await db.conversation.update({
    where: { id: conversationId },
    data: { activeTicketId: ticket.id },
  });
  return ticket.id;
}

const dispatch = jest.fn(async () => undefined);

function makeService(gateEnabled = true): TenantBulkActionService {
  const gate = new TenantOutboundMessagingGate(gateEnabled);
  return new TenantBulkActionService(
    p(),
    queue,
    {
      gate,
      service: new TenantOutboundMessagingService(
        p(),
        { dispatchEvent: dispatch },
        gate,
        new OutboxAdmissionService(p(), { limit: 100 }),
      ),
    },
    capabilities,
  );
}

async function contextFor(userKey: string, tenantKey = 'A'): Promise<TenantContext> {
  return contexts.resolveForUser(users[userKey], tenants[tenantKey]);
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  prisma = p();
  contexts = new TenantContextService(prisma, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  capabilities = new TenantCapabilityService(prisma, { messaging_outbound: () => true });
  queue = new BulkActionQueue(prisma);

  await makeTenant('A');
  await makeTenant('B');
  await makeTenant('S', TenantStatus.suspended);
  await makeUser('ownerA');
  await makeUser('dual');
  await makeUser('revoked');
  await grant(tenants.A, users.ownerA, [READ, SEND, MANAGE, TICKETS_MANAGE, TICKETS_READ]);
  await grant(tenants.A, users.dual, [READ, SEND, MANAGE, TICKETS_MANAGE, TICKETS_READ]);
  await grant(tenants.B, users.dual, [READ, SEND, MANAGE, TICKETS_MANAGE, TICKETS_READ]);
  await grant(tenants.A, users.revoked, [READ, SEND, MANAGE]);
  await makeLine('A', tenants.A);
  await makeLine('B', tenants.B);
  await makeConversation('A1', tenants.A, lines.A);
  await makeConversation('A2', tenants.A, lines.A);
  await makeConversation('B1', tenants.B, lines.B);

  await db.tenantCapability.createMany({
    data: (['messaging_read', 'messaging_outbound', 'tickets'] as const).flatMap((capability) =>
      ['A', 'B'].map((key) => ({
        tenantId: tenants[key],
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: users.ownerA,
      })),
    ),
  });
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('tenant-aware bulk actions', () => {
  it('persists an owned job, replays idempotently and scopes the key per tenant', async () => {
    const context = await contextFor('dual', 'A');
    const key = randomUUID();
    const payload = { action: 'close_tickets' as const, conversation_ids: [conversations.A1] };
    const first = await makeService().enqueue(context, key, payload);
    const replay = await makeService().enqueue(context, key, payload);
    expect(replay.job_id).toBe(first.job_id);
    await expect(
      makeService().enqueue(context, key, {
        action: 'close_tickets',
        conversation_ids: [conversations.A2],
      }),
    ).rejects.toThrow('otra acción');

    // The same actor and the same client key in another company is a different
    // job: the idempotency partition includes the tenant.
    const other = await makeService().enqueue(await contextFor('dual', 'B'), key, {
      action: 'close_tickets',
      conversation_ids: [conversations.B1],
    });
    expect(other.job_id).not.toBe(first.job_id);
    const jobA = await db.conversationBulkJob.findUniqueOrThrow({ where: { id: first.job_id } });
    const jobB = await db.conversationBulkJob.findUniqueOrThrow({ where: { id: other.job_id } });
    expect(jobA.tenantId).toBe(tenants.A);
    expect(jobB.tenantId).toBe(tenants.B);
    expect(jobA.membershipId).toBe(memberships[`${tenants.A}:${users.dual}`]);
    expect(jobB.membershipId).toBe(memberships[`${tenants.B}:${users.dual}`]);
  });

  it('rejects a foreign conversation and keeps the listing scoped', async () => {
    const context = await contextFor('ownerA', 'A');
    await expect(
      makeService().enqueue(context, randomUUID(), {
        action: 'close_tickets',
        conversation_ids: [conversations.B1],
      }),
    ).rejects.toThrow('fuera de su alcance');

    const created = await makeService().enqueue(context, randomUUID(), {
      action: 'close_tickets',
      conversation_ids: [conversations.A2],
    });
    const listed = await makeService().list(context, { limit: 50 });
    expect(listed.items.some((job) => job.id === created.job_id)).toBe(true);
    // A foreign tenant id in the listing filter never widens the scope.
    const otherList = await makeService().list(await contextFor('dual', 'B'), { limit: 50 });
    expect(otherList.items.some((job) => job.id === created.job_id)).toBe(false);
    await expect(makeService().get(context, randomUUID())).rejects.toThrow('no encontrado');
  });

  it('executes send_message through the existing Outbox exactly once', async () => {
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A1],
      message: 'Hola desde bulk',
    });
    await makeService().tick(10);
    const messages = await db.message.findMany({
      where: { conversationId: conversations.A1, body: 'Hola desde bulk' },
    });
    expect(messages).toHaveLength(1);
    expect(messages[0].tenantId).toBe(tenants.A);
    const events = await db.outboxEvent.findMany({
      where: { messageId: messages[0].id },
    });
    expect(events).toHaveLength(1);
    expect(events[0].tenantId).toBe(tenants.A);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const item = await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } });
    expect(item.status).toBe('succeeded');
    expect(item.result).toMatchObject({ outboxEventId: events[0].id });

    // Nothing is pending any more: a second tick does not duplicate the effect.
    await makeService().tick(10);
    expect(await db.message.count({ where: { conversationId: conversations.A1 } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { messageId: messages[0].id } })).toBe(1);
  });

  it('blocks the effect when the global outbound gate is disabled', async () => {
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A2],
      message: 'Gate cerrado',
    });
    await makeService(false).tick(10);
    expect(await db.message.count({ where: { body: 'Gate cerrado' } })).toBe(0);
    const item = await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } });
    expect(item.status).toBe('blocked');
  });

  it('blocks when the membership or the tenant loses authorization', async () => {
    const context = await contextFor('revoked', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A2],
      message: 'Revocado',
    });
    await db.tenantMembership.update({
      where: { id: memberships[`${tenants.A}:${users.revoked}`] },
      data: { status: TenantMembershipStatus.suspended },
    });
    await makeService().tick(10);
    expect(await db.message.count({ where: { body: 'Revocado' } })).toBe(0);
    expect(
      (await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } })).status,
    ).toBe('blocked');

    // Reactivating the membership does not resurrect the terminal item.
    await db.tenantMembership.update({
      where: { id: memberships[`${tenants.A}:${users.revoked}`] },
      data: { status: TenantMembershipStatus.active },
    });
    await makeService().tick(10);
    expect(await db.message.count({ where: { body: 'Revocado' } })).toBe(0);
  });

  it('rejects bot operations for tenants and never executes them', async () => {
    const context = await contextFor('ownerA', 'A');
    await expect(
      makeService().enqueue(context, randomUUID(), {
        action: 'activate_bot',
        conversation_ids: [conversations.A1],
      }),
    ).rejects.toThrow('not available');
    expect(await db.conversationBulkJob.count({ where: { payload: { path: ['action'], equals: 'activate_bot' } } })).toBe(0);
  });

  it('closes tickets through the ticket FSM and never touches a foreign ticket', async () => {
    const ticketA = await makeTicket(tenants.A, conversations.A1);
    const ticketB = await makeTicket(tenants.B, conversations.B1);
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'close_tickets',
      conversation_ids: [conversations.A1],
    });
    await makeService().tick(10);
    const closed = await db.ticket.findUniqueOrThrow({ where: { id: ticketA } });
    expect(closed.status).toBe('CLOSED');
    expect(closed.closedAt).not.toBeNull();
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: conversations.A1 },
    });
    expect(conversation.activeTicketId).toBeNull();
    const foreign = await db.ticket.findUniqueOrThrow({ where: { id: ticketB } });
    expect(foreign.status).toBe('OPEN');
    const item = await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } });
    expect(item.status).toBe('succeeded');
    expect(item.result).toMatchObject({ closed: true, ticketId: ticketA });
  });

  it('expires an abandoned lease as uncertain without replaying the effect', async () => {
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A2],
      message: 'Lease perdido',
    });
    await db.conversationBulkItem.updateMany({
      where: { jobId: job.job_id },
      data: { status: 'running', claimedAt: new Date(Date.now() - 600_000) },
    });
    await makeService().tick(10);
    expect(await db.message.count({ where: { body: 'Lease perdido' } })).toBe(0);
    expect(
      (await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } })).status,
    ).toBe('uncertain');
  });

  it('never claims a historical item from the tenant consumer', async () => {
    const citizen = await db.citizen.create({ data: { phone: `+52155${randomUUID().slice(0, 8)}` } });
    const conversation = await db.conversation.create({ data: { citizenId: citizen.id } });
    const historical = await queue.enqueue(
      users.ownerA,
      randomUUID(),
      { action: 'close_tickets', conversation_ids: [conversation.id] },
      { kind: 'historical' },
    );
    await makeService().tick(10);
    expect(
      (await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: historical.job_id } })).status,
    ).toBe('pending');
  });

  it('rejects an actor that does not match the persisted membership through SQL', async () => {
    const other = await makeUser('other');
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'close_tickets',
      conversation_ids: [conversations.A2],
    });
    await expect(
      db.conversationBulkJob.update({
        where: { id: job.job_id },
        data: { actorId: other },
      }),
    ).rejects.toThrow(/immutable/);
    // A direct insert with a mismatching membership is rejected by the owner trigger.
    await expect(
      db.conversationBulkJob.create({
        data: {
          actorId: other,
          tenantId: tenants.A,
          membershipId: memberships[`${tenants.A}:${users.ownerA}`],
          requestKey: randomUUID(),
          payloadHash: 'x',
          payload: { action: 'close_tickets', conversation_ids: [] },
        },
      }),
    ).rejects.toThrow(/membership|owner/i);
  });
});

describe('tenant bulk recovery and attempt fencing (2.7G)', () => {
  /** Leftovers from earlier cases are quarantine-able: this block is last. */
  async function quarantinePendingTenantItems(): Promise<void> {
    await db.conversationBulkItem.updateMany({
      where: { status: 'pending', job: { tenantId: { not: null } } },
      data: { status: 'blocked', error: 'quarantined by 2.7G fixture' },
    });
  }

  it('blocks a bulk send when the destination has a commercial exclusion', async () => {
    await quarantinePendingTenantItems();
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: conversations.A2 },
    });
    const citizen = await db.citizen.findUniqueOrThrow({ where: { id: conversation.citizenId } });
    const exclusion = await db.campaignExclusion.create({
      data: {
        tenantId: tenants.A,
        channel: 'whatsapp',
        recipientIdentity: normalizedRecipientIdentity(citizen.phone!),
        source: 'test',
        reason: 'opt-out',
      },
    });
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A2],
      message: 'Excluido',
    });
    await makeService().tick(10);
    expect(await db.message.count({ where: { body: 'Excluido' } })).toBe(0);
    expect(
      (await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } })).status,
    ).toBe('blocked');
    await db.campaignExclusion.delete({ where: { id: exclusion.id } });
  });

  it('recovers close_tickets by target identity and never closes a replacement ticket', async () => {
    await quarantinePendingTenantItems();
    const ticketA = await makeTicket(tenants.A, conversations.A1);
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'close_tickets',
      conversation_ids: [conversations.A1],
    });
    const item = await db.conversationBulkItem.findFirstOrThrow({ where: { jobId: job.job_id } });

    // Original attempt: claim, persist the target intent, produce the effect,
    // then lose the lease before persisting the result.
    await db.conversationBulkItem.update({
      where: { id: item.id },
      data: {
        status: 'running',
        claimedAt: new Date(),
        attemptToken: 'attempt-1',
        attempts: 1,
        result: { intent: { operation: 'close_tickets', ticketId: ticketA } },
      },
    });
    await db.ticket.update({
      where: { id: ticketA },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    await db.conversation.update({
      where: { id: conversations.A1 },
      data: { activeTicketId: null },
    });
    const ticketB = await makeTicket(tenants.A, conversations.A1);

    // The lease expires: the item is quarantined, never replayed automatically.
    await db.conversationBulkItem.update({
      where: { id: item.id },
      data: { claimedAt: new Date(Date.now() - 600_000) },
    });
    await makeService().tick(10);
    expect(
      (await db.conversationBulkItem.findUniqueOrThrow({ where: { id: item.id } })).status,
    ).toBe('uncertain');

    // Documented manual recovery re-queues the item. It must use the persisted
    // intent: ticket B is a different target and stays open.
    await db.conversationBulkItem.update({
      where: { id: item.id },
      data: { status: 'pending', claimedAt: null, attemptToken: null },
    });
    await makeService().tick(10);

    const recovered = await db.conversationBulkItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(recovered.status).toBe('succeeded');
    expect(recovered.result).toMatchObject({ recovered: true, ticketId: ticketA });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: ticketB } })).status).toBe('OPEN');
    expect(
      (await db.conversation.findUniqueOrThrow({ where: { id: conversations.A1 } })).activeTicketId,
    ).toBe(ticketB);
  });

  it('fences terminal writes by attempt identity instead of the claimedAt timestamp', async () => {
    await quarantinePendingTenantItems();
    const context = await contextFor('ownerA', 'A');
    const job = await makeService().enqueue(context, randomUUID(), {
      action: 'send_message',
      conversation_ids: [conversations.A2],
      message: 'Fencing',
    });
    const infrastructure = new ConversationBulkRepository(
      p(),
      infrastructureBulkScope('bulk.claim'),
    );
    const execute = new ConversationBulkRepository(
      p(),
      verifiedTenantBulkScope(tenants.A, 'bulk.execute', 'execute'),
    );
    const [first] = await infrastructure.claimTenantItems(1);
    expect(first.id).toBeTruthy();
    expect(first.attemptToken).toBeTruthy();

    // A deferral returns the item to pending and clears the attempt identity.
    expect(
      await execute.deferItem({ itemId: first.id, attemptToken: first.attemptToken, error: 'busy' }),
    ).toBe(true);
    const [second] = await infrastructure.claimTenantItems(1);
    expect(second.id).toBe(first.id);
    expect(second.attemptToken).not.toBe(first.attemptToken);

    // Late writer from the previous attempt: even if the timestamp matched, the
    // attempt identity does not.
    expect(
      await execute.finishItem({
        itemId: first.id,
        attemptToken: first.attemptToken,
        status: 'succeeded',
      }),
    ).toBe(false);
    expect(
      (await db.conversationBulkItem.findUniqueOrThrow({ where: { id: first.id } })).status,
    ).toBe('running');
    expect(
      await execute.finishItem({
        itemId: second.id,
        attemptToken: second.attemptToken,
        status: 'succeeded',
      }),
    ).toBe(true);
    await makeService().tick(10);
    expect(await db.message.count({ where: { body: 'Fencing' } })).toBe(0);
    void job;
  });
});

describe('tenant bulk HTTP boundary', () => {
  let app: import('express').Express;
  let token: string;
  let tokenB: string;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/v1/tenant/bulk', createTenantBulkRouter({ contexts, service: makeService() }));
    token = signAccessToken({ id: users.ownerA, email: 'owner@example.test', fullName: 'Owner', roles: [] });
    tokenB = signAccessToken({ id: users.dual, email: 'dual@example.test', fullName: 'Dual', roles: [] });
  });

  const auth = (tenantId: string, bearer: string) => ({
    Authorization: `Bearer ${bearer}`,
    'X-Tenant-ID': tenantId,
  });

  it('creates a job and replays the same idempotency key', async () => {
    const key = randomUUID();
    const payload = { action: 'close_tickets', conversation_ids: [conversations.A2] };
    const first = await request(app)
      .post('/api/v1/tenant/bulk')
      .set(auth(tenants.A, token))
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(202);
    const replay = await request(app)
      .post('/api/v1/tenant/bulk')
      .set(auth(tenants.A, token))
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(202);
    expect(replay.body.job_id).toBe(first.body.job_id);

    const detail = await request(app)
      .get(`/api/v1/tenant/bulk/${first.body.job_id}`)
      .set(auth(tenants.A, token))
      .expect(200);
    expect(detail.body.actorId).toBe(users.ownerA);
    expect(detail.body.tenantId).toBe(tenants.A);
  });

  it('rejects a missing tenant context, mass assignment and a foreign job', async () => {
    await request(app)
      .post('/api/v1/tenant/bulk')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ action: 'close_tickets', conversation_ids: [conversations.A2] })
      .expect(400);

    await request(app)
      .post('/api/v1/tenant/bulk')
      .set(auth(tenants.A, token))
      .set('Idempotency-Key', randomUUID())
      .send({
        action: 'close_tickets',
        conversation_ids: [conversations.A2],
        tenantId: tenants.B,
        actorId: users.dual,
      })
      .expect(400);

    const foreign = await makeService().enqueue(await contextFor('dual', 'B'), randomUUID(), {
      action: 'close_tickets',
      conversation_ids: [conversations.B1],
    });
    await request(app)
      .get(`/api/v1/tenant/bulk/${foreign.job_id}`)
      .set(auth(tenants.A, tokenB))
      .expect(404);
    const list = await request(app)
      .get('/api/v1/tenant/bulk')
      .set(auth(tenants.A, tokenB))
      .expect(200);
    expect(list.body.items.some((job: { id: string }) => job.id === foreign.job_id)).toBe(false);
  });

  it('denies an owner without the operation permission', async () => {
    const reader = await makeUser('httpReader');
    await grant(tenants.A, reader, [READ]);
    const readerToken = signAccessToken({ id: reader, email: 'reader@example.test', fullName: 'Reader', roles: [] });
    await request(app)
      .post('/api/v1/tenant/bulk')
      .set(auth(tenants.A, readerToken))
      .set('Idempotency-Key', randomUUID())
      .send({ action: 'close_tickets', conversation_ids: [conversations.A2] })
      .expect(403);
  });
});
