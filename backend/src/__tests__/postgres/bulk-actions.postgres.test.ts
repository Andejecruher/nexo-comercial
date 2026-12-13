import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuthorizationService } from '../../services/authorization.service';
import { BulkActionQueue } from '../../services/bulk/bulk-action-queue.service';
import { BulkActionWorker } from '../../services/bulk/bulk-action-worker.service';
import { BULK_PERMISSIONS } from '../../services/bulk/bulk-action.schema';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

// Each suite owns a fresh database; the caller database is untouched.
const database = `bulk_test_${randomUUID().replaceAll('-', '')}`;
const admin = new PrismaClient();
let prisma: PrismaClient;
let db: PrismaService;
let queue: BulkActionQueue;
const suffix = randomUUID().slice(0, 8);
let actor: string;
const transfer = jest.fn<() => Promise<never>>();
const makeWorker = () => new BulkActionWorker(db, { transfer } as never, {} as never, {} as never);
const historicalOwner = { kind: 'historical' as const };

async function makeConversation(tenantId: string | null): Promise<string> {
  const citizen = await prisma.citizen.create({
    data: {
      tenantId,
      name: `Bulk ${suffix}`,
      phone: `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`,
    },
  });
  const conversation = await prisma.conversation.create({ data: { tenantId, citizenId: citizen.id } });
  return conversation.id;
}

async function makeTenant(): Promise<string> {
  const tenant = await prisma.tenant.create({
    data: {
      name: `Bulk ${suffix}`,
      slug: `bulk-${suffix}-${randomUUID().slice(0, 4)}`,
      contactEmail: `bulk-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  return tenant.id;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  db = prisma as PrismaService;
  queue = new BulkActionQueue(db);
  actor = (
    await prisma.user.create({
      data: {
        email: `bulk-actor-${suffix}@example.test`,
        hashedPassword: 'test-only-hash',
        isActive: true,
      },
    })
  ).id;
}, 60000);
beforeEach(async () => {
  await prisma.conversationBulkItem.deleteMany({ where: { job: { actorId: actor } } });
  await prisma.conversationBulkJob.deleteMany({ where: { actorId: actor } });
  transfer.mockReset();
  transfer.mockResolvedValue(undefined as never);
  jest
    .spyOn(AuthorizationService.prototype, 'getUserPermissionSlugs')
    .mockResolvedValue(BULK_PERMISSIONS);
});
afterAll(async () => {
  jest.restoreAllMocks();
  await prisma.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('durable bulk queue with PostgreSQL', () => {
  it('persists a single job on concurrent retries and scopes results to its owner', async () => {
    const key = randomUUID();
    const conversationId = await makeConversation(null);
    const payload = { action: 'activate_bot' as const, conversation_ids: [conversationId] };
    const [a, b] = await Promise.all([
      queue.enqueue(actor, key, payload, historicalOwner),
      queue.enqueue(actor, key, payload, historicalOwner),
    ]);
    expect(a.job_id).toBe(b.job_id);
    expect(await prisma.conversationBulkItem.count({ where: { jobId: a.job_id } })).toBe(1);
    await expect(queue.status(randomUUID(), a.job_id, historicalOwner)).rejects.toThrow(
      'no encontrado',
    );
  });

  it('limits concurrent replicas to one chunk and isolates item failures', async () => {
    transfer.mockRejectedValueOnce(new Error('provider unavailable'));
    const conversationIds = await Promise.all(
      Array.from({ length: 12 }, () => makeConversation(null)),
    );
    const job = await queue.enqueue(
      actor,
      randomUUID(),
      { action: 'activate_bot', conversation_ids: conversationIds },
      historicalOwner,
    );
    await Promise.all([makeWorker().tick(), makeWorker().tick()]);
    expect(transfer).toHaveBeenCalledTimes(10);
    expect(await prisma.conversationBulkItem.count({ where: { status: 'pending' } })).toBe(2);
    expect(await prisma.conversationBulkItem.count({ where: { status: 'uncertain' } })).toBe(1);
    await prisma.conversationBulkItem.updateMany({
      where: { claimedAt: { not: null } },
      data: { claimedAt: new Date(Date.now() - 2000) },
    });
    await makeWorker().tick();
    expect((await queue.status(actor, job.job_id, historicalOwner)).done).toBe(true);
    expect(transfer).toHaveBeenCalledTimes(12);
  });

  it('marks abandoned claims uncertain without replaying their side effects', async () => {
    const conversationId = await makeConversation(null);
    await queue.enqueue(
      actor,
      randomUUID(),
      { action: 'activate_bot', conversation_ids: [conversationId] },
      historicalOwner,
    );
    await prisma.conversationBulkItem.updateMany({
      data: { status: 'running', claimedAt: new Date(Date.now() - 360_000) },
    });
    await makeWorker().tick();
    expect(transfer).not.toHaveBeenCalled();
    expect(await prisma.conversationBulkItem.count({ where: { status: 'uncertain' } })).toBe(1);
  });

  it('rejects a private conversation from a historical producer', async () => {
    const tenantId = await makeTenant();
    const privateConversation = await makeConversation(tenantId);
    await expect(
      queue.enqueue(
        actor,
        randomUUID(),
        { action: 'activate_bot', conversation_ids: [privateConversation] },
        historicalOwner,
      ),
    ).rejects.toThrow('fuera de su alcance');
  });

  it('never executes a tenant-owned bulk job from the historical worker', async () => {
    const tenantId = await makeTenant();
    const conversationId = await makeConversation(tenantId);
    const membership = await prisma.tenantMembership.create({
      data: { tenantId, userId: actor, status: 'active' },
    });
    const job = await queue.enqueue(
      actor,
      randomUUID(),
      { action: 'activate_bot', conversation_ids: [conversationId] },
      { kind: 'tenant', tenantId, membershipId: membership.id },
    );
    await makeWorker().tick();
    expect(transfer).not.toHaveBeenCalled();
    expect(
      await prisma.conversationBulkItem.count({ where: { jobId: job.job_id, status: 'pending' } }),
    ).toBe(1);
    // A historical listing cannot see the private job.
    await expect(queue.status(actor, job.job_id, historicalOwner)).rejects.toThrow(
      'no encontrado',
    );
  });

  it('rejects a cross-tenant item even through direct SQL', async () => {
    const tenantA = await makeTenant();
    const tenantB = await makeTenant();
    const conversationB = await makeConversation(tenantB);
    const membership = await prisma.tenantMembership.create({
      data: { tenantId: tenantA, userId: actor, status: 'active' },
    });
    const job = await queue.enqueue(
      actor,
      randomUUID(),
      { action: 'activate_bot', conversation_ids: [await makeConversation(tenantA)] },
      { kind: 'tenant', tenantId: tenantA, membershipId: membership.id },
    );
    await expect(
      prisma.conversationBulkItem.create({
        data: { jobId: job.job_id, conversationId: conversationB },
      }),
    ).rejects.toThrow(/cross-tenant conversation bulk item/);
  });

  it('keeps the owner immutable', async () => {
    const conversationId = await makeConversation(null);
    const job = await queue.enqueue(
      actor,
      randomUUID(),
      { action: 'activate_bot', conversation_ids: [conversationId] },
      historicalOwner,
    );
    const tenantId = await makeTenant();
    await expect(
      prisma.conversationBulkJob.update({
        where: { id: job.job_id },
        data: { tenantId },
      }),
    ).rejects.toThrow(/immutable/);
  });
});
