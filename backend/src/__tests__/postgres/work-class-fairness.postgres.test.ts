import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ConversationBulkRepository } from '../../repositories/conversation-bulk.repository';
import { infrastructureBulkScope } from '../../repositories/bulk-scope';
import { selectFairTenantWork } from '../../services/concurrency/fair-work-selector';
import { TenantWorkScheduler } from '../../services/concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../../services/concurrency/work-class';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.5C / 2.8D.5.1 - cross-workload fairness over the durable tenant
 * cursor.
 *
 * Two real consumers are exercised against real PostgreSQL and the real
 * `tenant_work_scheduler` cursor:
 *
 *   - outbox: `selectFairTenantWork` (the selector used by the outbox worker);
 *   - bulk:   `ConversationBulkRepository.claimTenantItems`.
 *
 * The workflow claim (`WorkflowExecutionRepository.claimNext`) and the AI
 * dispatch claim (`AiExecutionDispatchRepository.claimNext`) order and advance
 * the same cursor by code inspection; they are not instantiated here because
 * their fixtures require a full execution aggregate, already covered by
 * `workflow-claim.multiprocess` and `ai-durable-dispatch`. Their partition is
 * asserted directly through the scheduler rows.
 *
 * Historical characterisation (2.8D.5C, kept as record, not as an assertion):
 * with ONE shared cursor row per tenant, criteria 2 and 4 failed: two classes
 * settled into disjoint tenant subsets (one tenant received 0 services of one
 * class while receiving all services of the other). That defect is documented
 * in WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md and is the reason for the
 * `(tenant_id, work_class)` partition.
 *
 * Current criteria (2.8D.5.1):
 *   1. Every tenant is served by BOTH classes in the mixed run.
 *   2. No tenant holds less than 20% or more than 50% of a class's services.
 *   3. The longest gap without service for any tenant/class is at most 4 rounds.
 *   4. Per tenant and class, the mixed count differs from the independent count
 *      by at most 1 service (the shared-cursor interference is gone).
 *
 * A finite run demonstrates absence of starvation in this scenario; it is not a
 * formal proof and it is not a production SLA.
 */
describe('cross-workload fairness on the partitioned tenant cursor', () => {
  const database = `work_class_fairness_${randomUUID().replace(/-/g, '')}`;
  const suffix = randomUUID().slice(0, 8);
  let admin: PrismaClient;
  let db: PrismaClient;
  let scheduler: TenantWorkScheduler;
  let bulk: ConversationBulkRepository;

  let tenants: string[] = [];

  type Service = { tenantId: string; workClass: 'outbox' | 'bulk'; round: number };

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    scheduler = new TenantWorkScheduler(db);
    bulk = new ConversationBulkRepository(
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

  beforeEach(async () => {
    // Dedicated database: clear every scheduling/work row so each scenario
    // starts from an empty queue and an empty cursor. The explicit empty
    // predicate documents that this database belongs only to this suite.
    await db.conversationBulkItem.deleteMany({ where: {} });
    await db.conversationBulkJob.deleteMany({ where: {} });
    await db.outboxEvent.deleteMany({ where: {} });
    await db.tenantWorkScheduler.deleteMany({ where: {} });
    tenants = [];
  });

  async function seedTenant(
    index: number,
    options: { outbox?: number; bulk?: number } = {},
  ): Promise<string> {
    const unique = randomUUID().slice(0, 8);
    const tenant = await db.tenant.create({
      data: {
        name: `Work class ${index}`,
        slug: `work-class-${index}-${suffix}-${unique}`,
        contactEmail: `work-class-${index}-${suffix}-${unique}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
    const user = await db.user.create({
      data: {
        email: `work-class-${index}-${suffix}-${unique}@example.test`,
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
        externalIdentifier: `work-class-line-${index}-${suffix}-${unique}`,
        displayName: 'work-class',
        channel: 'whatsapp',
        isActive: true,
        whatsappPhoneNumberId: `work-class-pnid-${index}-${suffix}-${unique}`,
        whatsappAccessToken: `work-class-token-${index}-${suffix}-${unique}`,
        whatsappAppSecret: `work-class-secret-${index}-${suffix}-${unique}`,
      },
    });
    const citizen = await db.citizen.create({
      data: { tenantId: tenant.id, phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}` },
    });
    const conversation = await db.conversation.create({
      data: { citizenId: citizen.id, tenantId: tenant.id, communicationLineId: line.id },
    });
    await db.conversationMeta.create({
      data: { conversationId: conversation.id, tenantId: tenant.id, communicationLineId: line.id },
    });
    const message = await db.message.create({
      data: {
        tenantId: tenant.id,
        conversationId: conversation.id,
        body: 'work class fixture',
        direction: 'outbound',
        meta: { lineId: line.id },
      },
    });
    const outbox = options.outbox ?? 60;
    for (let event = 0; event < outbox; event += 1) {
      await db.outboxEvent.create({
        data: {
          tenantId: tenant.id,
          messageId: message.id,
          conversationId: conversation.id,
          communicationLineId: line.id,
          phone: '521100000000',
          payload: { waPayload: { type: 'text' } },
          idempotencyKey: `work-class-${randomUUID()}`,
        },
      });
    }
    const conversations = await db.conversation.createManyAndReturn({
      data: Array.from({ length: options.bulk ?? 60 }, () => ({
        citizenId: citizen.id,
        tenantId: tenant.id,
        communicationLineId: line.id,
        status: 'closed' as const,
        isCanonical: false,
      })),
      select: { id: true },
    });
    await db.conversationBulkJob.create({
      data: {
        actorId: user.id,
        tenantId: tenant.id,
        membershipId: membership.id,
        requestKey: randomUUID(),
        payloadHash: 'x',
        payload: {
          action: 'close_tickets',
          conversation_ids: conversations.map((row) => row.id),
        },
        items: { create: conversations.map((row) => ({ conversationId: row.id })) },
      },
    });
    tenants.push(tenant.id);
    return tenant.id;
  }

  async function resetCursor(): Promise<void> {
    await db.tenantWorkScheduler.deleteMany({ where: { tenantId: { in: tenants } } });
  }

  async function outboxRound(batch: number, cursor = scheduler): Promise<string[]> {
    const selected = await selectFairTenantWork(db, cursor, {
      batchSize: batch,
      outboxLeaseMs: 5 * 60_000,
      maxRetries: 5,
    });
    return [...new Set(selected.map((row) => row.tenantId))];
  }

  async function bulkRound(batch: number): Promise<string[]> {
    const claimed = await bulk.claimTenantItems(batch);
    if (claimed.length === 0) return [];
    const rows = await db.conversationBulkItem.findMany({
      where: { id: { in: claimed.map((row) => row.id) } },
      select: { job: { select: { tenantId: true } } },
    });
    return [...new Set(rows.map((row) => row.job.tenantId).filter((id): id is string => id !== null))];
  }

  function summarise(services: Service[], workClass: 'outbox' | 'bulk') {
    const counts: Record<string, number> = {};
    for (const tenant of tenants) counts[tenant] = 0;
    for (const service of services) {
      if (service.workClass === workClass) counts[service.tenantId] += 1;
    }
    return counts;
  }

  function longestGap(services: Service[], workClass: 'outbox' | 'bulk', rounds: number): number {
    let worst = 0;
    for (const tenant of tenants) {
      const served = services
        .filter((s) => s.workClass === workClass && s.tenantId === tenant)
        .map((s) => s.round);
      if (served.length === 0) return rounds;
      let previous = 0;
      for (const round of served) {
        worst = Math.max(worst, round - previous - 1);
        previous = round;
      }
      worst = Math.max(worst, rounds - previous);
    }
    return worst;
  }

  it('removes the shared-cursor skew: each class gets independent rotation', async () => {
    for (let index = 0; index < 3; index += 1) await seedTenant(index);

    const rounds = 10;
    const batch = 2;

    // Run 1: each class alone, cursor reset between runs.
    const independent: Service[] = [];
    await resetCursor();
    for (let round = 1; round <= rounds; round += 1) {
      for (const tenantId of await outboxRound(batch)) {
        independent.push({ tenantId, workClass: 'outbox', round });
      }
    }
    await resetCursor();
    for (let round = 1; round <= rounds; round += 1) {
      for (const tenantId of await bulkRound(batch)) {
        independent.push({ tenantId, workClass: 'bulk', round });
      }
    }

    // Run 2: both classes share the database but not the cursor, alternating
    // who goes first.
    await resetCursor();
    const shared: Service[] = [];
    for (let round = 1; round <= rounds; round += 1) {
      const order: Array<'outbox' | 'bulk'> = round % 2 === 0 ? ['outbox', 'bulk'] : ['bulk', 'outbox'];
      for (const workClass of order) {
        const served = workClass === 'outbox' ? await outboxRound(batch) : await bulkRound(batch);
        for (const tenantId of served) shared.push({ tenantId, workClass, round });
      }
    }

    const report = {
      experiment: 'work-class-fairness-partitioned',
      tenants: tenants.length,
      rounds,
      batch,
      independent: {
        outbox: summarise(independent, 'outbox'),
        bulk: summarise(independent, 'bulk'),
      },
      shared: {
        outbox: summarise(shared, 'outbox'),
        bulk: summarise(shared, 'bulk'),
      },
    };
    console.log(JSON.stringify(report));

    // Criterion 1: no tenant is starved by a class.
    for (const workClass of ['outbox', 'bulk'] as const) {
      for (const tenant of tenants) {
        expect(report.shared[workClass][tenant]).toBeGreaterThan(0);
      }
    }

    // Criterion 2: share bounds per class.
    for (const workClass of ['outbox', 'bulk'] as const) {
      const total = Object.values(report.shared[workClass]).reduce((sum, value) => sum + value, 0);
      expect(total).toBeGreaterThan(0);
      for (const tenant of tenants) {
        expect(report.shared[workClass][tenant] / total).toBeGreaterThanOrEqual(0.2);
        expect(report.shared[workClass][tenant] / total).toBeLessThanOrEqual(0.5);
      }
    }

    // Criterion 3: bounded service gap.
    for (const workClass of ['outbox', 'bulk'] as const) {
      expect(longestGap(shared, workClass, rounds)).toBeLessThanOrEqual(4);
    }

    // Criterion 4: sharing the database no longer changes a class's rotation.
    for (const workClass of ['outbox', 'bulk'] as const) {
      for (const tenant of tenants) {
        expect(
          Math.abs(report.shared[workClass][tenant] - report.independent[workClass][tenant]),
        ).toBeLessThanOrEqual(1);
      }
    }
  }, 180_000);

  it('keeps cursors and deferrals independent per work class', async () => {
    const [a, b] = [await seedTenant(0), await seedTenant(1)];

    await scheduler.markServed([a], WORK_CLASS.outbox);
    await scheduler.markServed([a], WORK_CLASS.workflow);
    await scheduler.markServed([b], WORK_CLASS.bulk);

    const rows = await db.tenantWorkScheduler.findMany({
      where: { tenantId: { in: [a, b] } },
      orderBy: [{ tenantId: 'asc' }, { workClass: 'asc' }],
    });
    expect(rows.map((row) => `${row.tenantId}:${row.workClass}`).sort()).toEqual(
      [`${a}:outbox`, `${a}:workflow`, `${b}:bulk`].sort(),
    );

    const outboxBefore = await db.tenantWorkScheduler.findUniqueOrThrow({
      where: { tenantId_workClass: { tenantId: a, workClass: WORK_CLASS.outbox } },
    });
    await scheduler.markServed([a], WORK_CLASS.ai);
    const outboxAfter = await db.tenantWorkScheduler.findUniqueOrThrow({
      where: { tenantId_workClass: { tenantId: a, workClass: WORK_CLASS.outbox } },
    });
    expect(outboxAfter.lastServedAt?.toISOString()).toBe(outboxBefore.lastServedAt?.toISOString());

    // A deferral belongs to one class only.
    await scheduler.deferTenant(a, 60, 'RATE_LIMIT_DEFERRED', WORK_CLASS.outbox);
    const deferred = await db.tenantWorkScheduler.findMany({
      where: { tenantId: a, deferredUntil: { not: null } },
      select: { workClass: true },
    });
    expect(deferred.map((row) => row.workClass)).toEqual([WORK_CLASS.outbox]);

    // The outbox skips the deferred tenant while bulk still serves it.
    let bulkServedA = false;
    for (let round = 0; round < 6; round += 1) {
      expect(await outboxRound(2)).not.toContain(a);
      if ((await bulkRound(2)).includes(a)) bulkServedA = true;
    }
    expect(bulkServedA).toBe(true);
  }, 120_000);

  it('excludes a suspended tenant from every class selection and restores it', async () => {
    const [a, b, c] = [await seedTenant(0), await seedTenant(1), await seedTenant(2)];
    await db.tenant.update({ where: { id: c }, data: { status: 'suspended' } });

    for (let round = 0; round < 4; round += 1) {
      expect(await outboxRound(3)).not.toContain(c);
      expect(await bulkRound(3)).not.toContain(c);
    }

    await db.tenant.update({ where: { id: c }, data: { status: 'active' } });
    await resetCursor();
    const resumed = new Set<string>();
    for (let round = 0; round < 3; round += 1) {
      for (const tenant of await outboxRound(3)) resumed.add(tenant);
    }
    expect(resumed).toEqual(new Set([a, b, c]));
  }, 120_000);

  it('keeps rotation after a worker restart', async () => {
    for (let index = 0; index < 3; index += 1) await seedTenant(index);
    for (let round = 0; round < 3; round += 1) await outboxRound(2);

    // A new worker process has no in-memory state: it reads the durable cursor.
    const restarted = new TenantWorkScheduler(db);
    const before = await db.tenantWorkScheduler.findMany({
      where: { workClass: WORK_CLASS.outbox },
      orderBy: [{ lastServedAt: 'asc' }, { tenantId: 'asc' }],
      select: { tenantId: true },
    });
    const firstAfterRestart = await outboxRound(1, restarted);
    expect(firstAfterRestart).toEqual([before[0]!.tenantId]);
  }, 120_000);

  it('does not let an asymmetric backlog starve the small tenants', async () => {
    const big = await seedTenant(0, { outbox: 180 });
    const smallA = await seedTenant(1, { outbox: 5 });
    const smallB = await seedTenant(2, { outbox: 5 });

    const services: Record<string, number> = { [big]: 0, [smallA]: 0, [smallB]: 0 };
    const rounds = 12;
    for (let round = 0; round < rounds; round += 1) {
      for (const tenant of await outboxRound(2)) services[tenant] = (services[tenant] ?? 0) + 1;
    }
    const total = Object.values(services).reduce((sum, value) => sum + value, 0);
    expect(services[big]).toBeGreaterThan(0);
    expect(services[smallA]).toBeGreaterThan(0);
    expect(services[smallB]).toBeGreaterThan(0);
    expect(services[big]! / total).toBeLessThanOrEqual(0.5);
    expect(services[smallA]! / total).toBeGreaterThanOrEqual(0.2);
    expect(services[smallB]! / total).toBeGreaterThanOrEqual(0.2);
  }, 120_000);
});
