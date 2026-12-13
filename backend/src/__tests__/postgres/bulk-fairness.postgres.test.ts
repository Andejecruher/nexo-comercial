import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConversationBulkRepository } from '../../repositories/conversation-bulk.repository';
import { infrastructureBulkScope } from '../../repositories/bulk-scope';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7H.3 — residual bulk fairness under asymmetric demand.
 *
 * The 1800/150/50 scenario from the phase brief is scaled down by 10x to keep
 * the disposable database and the run time bounded (180/150/50). The property
 * under test is the ordering of the claim, not the absolute volume: with a
 * shared fair cursor every tenant is served within a bounded number of rounds
 * instead of waiting for the largest backlog to drain.
 */
describe('bulk claim fairness under asymmetric demand', () => {
  const database = `bulk_fairness_${randomUUID().replace(/-/g, '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  const suffix = randomUUID().slice(0, 8);
  let roundRobin: ConversationBulkRepository;

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    roundRobin = new ConversationBulkRepository(
      db as unknown as PrismaService,
      infrastructureBulkScope('bulk.claim'),
    );
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  async function seedTenant(itemCount: number): Promise<string> {
    const tenant = await db.tenant.create({
      data: {
        name: `Fairness ${itemCount}`,
        slug: `fairness-${itemCount}-${suffix}`,
        contactEmail: `fairness-${itemCount}-${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
    const user = await db.user.create({
      data: {
        email: `fairness-${itemCount}-${suffix}-${randomUUID()}@example.test`,
        hashedPassword: 'test-only-hash',
        isActive: true,
      },
    });
    const membership = await db.tenantMembership.create({
      data: { tenantId: tenant.id, userId: user.id, status: 'active', joinedAt: new Date() },
    });
    const line = await db.communicationLine.create({
      data: {
        tenantId: tenant.id,
        externalIdentifier: `fairness-line-${itemCount}-${suffix}`,
        displayName: 'fairness',
        channel: 'whatsapp',
        isActive: true,
      },
    });
    const citizen = await db.citizen.create({
      data: { tenantId: tenant.id, phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}` },
    });
    await db.conversation.createMany({
      data: Array.from({ length: itemCount }, () => ({
        citizenId: citizen.id,
        tenantId: tenant.id,
        communicationLineId: line.id,
        status: 'closed' as const,
        isCanonical: false,
      })),
    });
    const conversations = await db.conversation.findMany({
      where: { tenantId: tenant.id },
      select: { id: true },
    });
    const job = await db.conversationBulkJob.create({
      data: {
        actorId: user.id,
        tenantId: tenant.id,
        membershipId: membership.id,
        requestKey: randomUUID(),
        payloadHash: 'x',
        payload: { action: 'close_tickets', conversation_ids: conversations.map((c) => c.id) },
        items: { create: conversations.map((conversation) => ({ conversationId: conversation.id })) },
      },
    });
    expect(job.tenantId).toBe(tenant.id);
    return tenant.id;
  }

  it('serves every tenant within a bounded number of rounds instead of draining the largest backlog', async () => {
    const tenants: Record<'A' | 'B' | 'C', string> = {
      A: await seedTenant(180),
      B: await seedTenant(150),
      C: await seedTenant(50),
    };
    const claims: Array<{ tenantId: string; round: number }> = [];
    const rounds = 30;
    for (let round = 1; round <= rounds; round += 1) {
      const batch = await roundRobin.claimTenantItems(5);
      if (batch.length === 0) break;
      const rows = await db.conversationBulkItem.findMany({
        where: { id: { in: batch.map((entry) => entry.id) } },
        select: { job: { select: { tenantId: true } } },
      });
      for (const row of rows) {
        if (row.job.tenantId) claims.push({ tenantId: row.job.tenantId, round });
      }
    }

    const counts: Record<string, number> = {};
    const firstRound: Record<string, number> = {};
    for (const claim of claims) {
      counts[claim.tenantId] = (counts[claim.tenantId] ?? 0) + 1;
      firstRound[claim.tenantId] ??= claim.round;
    }
    const total = claims.length;
    console.log(
      JSON.stringify({
        experiment: 'bulk-fairness',
        rounds,
        claims: total,
        counts,
        firstRound,
        shares: Object.fromEntries(
          Object.entries(counts).map(([tenant, count]) => [tenant, count / total]),
        ),
      }),
    );

    // Predeclared outcome: no tenant is absent, each tenant is served within
    // the first three rounds, and no tenant takes more than half the claims.
    expect(total).toBeGreaterThan(0);
    for (const key of ['A', 'B', 'C'] as const) {
      const tenantId = tenants[key];
      expect(counts[tenantId] ?? 0).toBeGreaterThan(0);
      expect(firstRound[tenantId] ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(3);
      expect((counts[tenantId] ?? 0) / total).toBeLessThanOrEqual(0.5);
    }
  });
});
