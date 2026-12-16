import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { migrateIsolatedDatabase, dropIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import { QuotationRepository } from '../../services/quotations/quotation.repository';
import { TenantWorkScheduler } from '../../services/concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../../services/concurrency/work-class';

/**
 * Phase 2.8F.2 · E6-F04 reproduction and quotation fairness.
 *
 * Before: `claimNext` selected `ORDER BY created_at` over every tenant, so one
 * tenant's backlog delayed every other tenant (global FIFO).
 * After:  the claim uses the existing durable `(tenant, work_class)` cursor
 * partitioned by `quotation`, with a per-tenant in-flight bound derived from
 * the authoritative request rows. No new scheduler, token bucket or semaphore.
 *
 * The legacy query is preserved below as evidence of the old behavior; it is
 * executed against the same real rows, not described from memory.
 */

const admin = new PrismaClient();
const database = `nexo_quotation_fair_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let scheduler: TenantWorkScheduler;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const future = (): Date => new Date(Date.now() + 3_600_000);
const createdTenants: string[] = [];

interface TenantFixture {
  tenantId: string;
  userId: string;
}

async function makeTenant(key: string): Promise<TenantFixture> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
    select: { id: true },
  });
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
    select: { id: true },
  });
  createdTenants.push(tenant.id);
  return { tenantId: tenant.id, userId: user.id };
}

/**
 * A case must be created as draft and can only reach `quoting` through the
 * closed state machine, so the fixture walks the real transitions instead of
 * bypassing the trigger.
 */
async function makeQuotingCase(fixture: TenantFixture): Promise<string> {
  const quotationCase = await db.quotationCase.create({
    data: {
      tenantId: fixture.tenantId,
      createdByUserId: fixture.userId,
      correlationId: randomUUID(),
      quotationType: 'vehicle',
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
      schemaDigest: sha256('schema'),
      requestHash: sha256(`case-${randomUUID()}`),
    },
    select: { id: true },
  });
  for (const status of ['collecting_information', 'ready_for_quotation', 'quoting']) {
    await db.$executeRaw`
      UPDATE quotation_cases
      SET status = ${status}::quotation_case_status,
          version = version + 1,
          updated_at = clock_timestamp()
      WHERE id = ${quotationCase.id}::uuid
    `;
  }
  return quotationCase.id;
}

async function addRequests(
  fixture: TenantFixture,
  count: number,
  baseCreatedAt: Date,
): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const caseId = await makeQuotingCase(fixture);
    const request = await db.quotationRequest.create({
      data: {
        tenantId: fixture.tenantId,
        caseId,
        requestedByUserId: fixture.userId,
        correlationId: randomUUID(),
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
        schemaDigest: sha256('schema'),
        inputSnapshot: { synthetic: true, index },
        inputHash: sha256(`input-${randomUUID()}`),
        requestHash: sha256(`request-${randomUUID()}`),
        idempotencyKey: sha256(`idem-${randomUUID()}`),
        adapterId: 'fake-multicotizador',
        adapterVersion: '1',
        status: 'pending',
        deadlineAt: future(),
        createdAt: new Date(baseCreatedAt.getTime() + index),
      },
      select: { id: true },
    });
    ids.push(request.id);
  }
  return ids;
}

function repository(options: { maxInFlightPerTenant?: number; maxTenantsPerRound?: number } = {}) {
  return new QuotationRepository(db as unknown as PrismaService, {
    maxInFlightPerTenant: options.maxInFlightPerTenant ?? 100,
    maxTenantsPerRound: options.maxTenantsPerRound ?? 8,
  });
}

/** The exact pre-2.8F.2 selection, kept as reproducible evidence. */
async function legacyFifoSelection(): Promise<string | null> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT c.id FROM quotation_requests c
    JOIN tenants t ON t.id = c.tenant_id AND t.status = 'active'
    WHERE c.status = 'pending' AND c.deadline_at > clock_timestamp()
    ORDER BY c.created_at ASC, c.id ASC
    LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  scheduler = new TenantWorkScheduler(db);
}, 240_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

beforeEach(async () => {
  // Each case owns its scenario: no pending/running work or cursor survives
  // from a previous case, so a claim can only come from this case's fixture.
  await db.quotationRequest.updateMany({
    where: { status: { in: ['pending', 'running'] } },
    data: {
      status: 'cancelled',
      attemptToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: new Date(),
    },
  });
  await db.tenantWorkScheduler.deleteMany({
    where: { tenantId: { in: createdTenants } },
  });
});

describe('E6-F04 reproduction', () => {
  it('shows the legacy global FIFO starving the tenant with the smaller backlog', async () => {
    const tenantA = await makeTenant('e6f04-a');
    const tenantB = await makeTenant('e6f04-b');
    const base = new Date('2026-01-01T00:00:00Z');
    const backlogA = await addRequests(tenantA, 10, base);
    const singleB = await addRequests(tenantB, 1, new Date(base.getTime() + 100_000));
    expect(await legacyFifoSelection()).toBe(backlogA[0]);
    expect(await legacyFifoSelection()).not.toBe(singleB[0]);
    // Clean up pending work so later cases start from a known state.
    await db.quotationRequest.updateMany({
      where: { tenantId: { in: [tenantA.tenantId, tenantB.tenantId] } },
      data: { status: 'cancelled' },
    });
  });

  it('serves a never-served tenant first instead of the oldest global row', async () => {
    const tenantA = await makeTenant('e6f04-order-a');
    const tenantB = await makeTenant('e6f04-order-b');
    const base = new Date('2026-01-02T00:00:00Z');
    await addRequests(tenantA, 10, base);
    const singleB = await addRequests(tenantB, 1, new Date(base.getTime() + 100_000));
    // A was already served: the durable cursor makes B (NULLS FIRST) first.
    await scheduler.markServed([tenantA.tenantId], WORK_CLASS.quotation);
    const claim = await repository().claimNext({ workerId: 'fair-1', leaseSeconds: 30 });
    expect(claim?.requestId).toBe(singleB[0]);
    expect(claim?.tenantId).toBe(tenantB.tenantId);
    await db.quotationRequest.updateMany({
      where: { tenantId: { in: [tenantA.tenantId, tenantB.tenantId] } },
      data: { status: 'cancelled' },
    });
  });
});

describe('quotation fairness and backpressure', () => {
  it('balances claims between tenants with asymmetric backlogs', async () => {
    const tenantA = await makeTenant('fair-a');
    const tenantB = await makeTenant('fair-b');
    const base = new Date('2026-01-03T00:00:00Z');
    await addRequests(tenantA, 20, base);
    await addRequests(tenantB, 10, new Date(base.getTime() + 500));
    const repo = repository();
    const counts = new Map<string, number>();
    for (let round = 0; round < 10; round += 1) {
      const claim = await repo.claimNext({ workerId: `fair-${round}`, leaseSeconds: 30 });
      expect(claim).not.toBeNull();
      counts.set(claim!.tenantId, (counts.get(claim!.tenantId) ?? 0) + 1);
    }
    const a = counts.get(tenantA.tenantId) ?? 0;
    const b = counts.get(tenantB.tenantId) ?? 0;
    expect(a + b).toBe(10);
    // The plan's predeclared criterion: max - min <= 1 while both are eligible.
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    await db.quotationRequest.updateMany({
      where: { tenantId: { in: [tenantA.tenantId, tenantB.tenantId] } },
      data: { status: 'cancelled' },
    });
  });

  it('bounds in-flight work per tenant from the authoritative rows', async () => {
    const tenant = await makeTenant('fair-cap');
    await addRequests(tenant, 5, new Date('2026-01-04T00:00:00Z'));
    const repo = repository({ maxInFlightPerTenant: 1 });
    const first = await repo.claimNext({ workerId: 'cap-1', leaseSeconds: 30 });
    expect(first).not.toBeNull();
    expect(await repo.claimNext({ workerId: 'cap-2', leaseSeconds: 30 })).toBeNull();
    // Finishing the first attempt frees the tenant's single slot.
    await db.quotationRequest.update({
      where: { id: first!.requestId },
      data: {
        status: 'cancelled',
        attemptToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: new Date(),
      },
    });
    const next = await repo.claimNext({ workerId: 'cap-3', leaseSeconds: 30 });
    expect(next).not.toBeNull();
    expect(next!.requestId).not.toBe(first!.requestId);
  });

  it('skips a deferred tenant in the quotation class only', async () => {
    const tenant = await makeTenant('fair-deferred');
    await addRequests(tenant, 3, new Date('2026-01-05T00:00:00Z'));
    await scheduler.markServed([tenant.tenantId], WORK_CLASS.outbox);
    await scheduler.deferTenant(tenant.tenantId, 60, 'test_backoff', WORK_CLASS.quotation);
    expect(await repository().claimNext({ workerId: 'defer-1', leaseSeconds: 30 })).toBeNull();
    const rows = await db.tenantWorkScheduler.findMany({
      where: { tenantId: tenant.tenantId },
      select: { workClass: true, deferredUntil: true },
      orderBy: { workClass: 'asc' },
    });
    const outbox = rows.find((row) => row.workClass === 'outbox');
    const quotation = rows.find((row) => row.workClass === 'quotation');
    expect(outbox?.deferredUntil).toBeNull();
    expect(quotation?.deferredUntil).not.toBeNull();
  });

  it('does not claim work for a suspended tenant', async () => {
    const tenant = await makeTenant('fair-suspended');
    await addRequests(tenant, 2, new Date('2026-01-06T00:00:00Z'));
    await db.tenant.update({ where: { id: tenant.tenantId }, data: { status: 'suspended' } });
    expect(await repository().claimNext({ workerId: 'susp-1', leaseSeconds: 30 })).toBeNull();
  });

  it('never duplicates one request across concurrent claimers', async () => {
    const tenant = await makeTenant('fair-race');
    const [requestId] = await addRequests(tenant, 1, new Date('2026-01-07T00:00:00Z'));
    const repo = repository();
    const [left, right] = await Promise.all([
      repo.claimNext({ workerId: 'race-1', leaseSeconds: 30 }),
      repo.claimNext({ workerId: 'race-2', leaseSeconds: 30 }),
    ]);
    const claimed = [left, right].filter((entry) => entry !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.requestId).toBe(requestId);
    const stored = await db.quotationRequest.findUniqueOrThrow({
      where: { id: requestId! },
      select: { attempts: true, status: true },
    });
    expect(stored).toEqual({ attempts: 1, status: 'running' });
  });

  it('keeps the outbox cursor untouched when quotation serves a tenant', async () => {
    const tenant = await makeTenant('fair-isolation');
    await addRequests(tenant, 1, new Date('2026-01-08T00:00:00Z'));
    await scheduler.markServed([tenant.tenantId], WORK_CLASS.outbox);
    const before = await db.tenantWorkScheduler.findFirstOrThrow({
      where: { tenantId: tenant.tenantId, workClass: 'outbox' },
      select: { lastServedAt: true },
    });
    await repository().claimNext({ workerId: 'iso-1', leaseSeconds: 30 });
    const after = await db.tenantWorkScheduler.findFirstOrThrow({
      where: { tenantId: tenant.tenantId, workClass: 'outbox' },
      select: { lastServedAt: true },
    });
    const quotation = await db.tenantWorkScheduler.findFirst({
      where: { tenantId: tenant.tenantId, workClass: 'quotation' },
      select: { lastServedAt: true },
    });
    expect(after.lastServedAt).toEqual(before.lastServedAt);
    expect(quotation?.lastServedAt).not.toBeNull();
  });
});
