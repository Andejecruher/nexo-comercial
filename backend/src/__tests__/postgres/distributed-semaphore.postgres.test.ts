import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  DistributedSemaphore,
  outboundConcurrencyDimensions,
} from '../../services/concurrency/distributed-semaphore.service';
import {
  CONCURRENCY_RESOURCE,
  ConcurrencyConfigurationError,
  validateConcurrencyPolicy,
} from '../../services/concurrency/concurrency-policy';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7D.2 — distributed semaphore over real PostgreSQL.
 *
 * Two independent Prisma clients represent two worker processes. Every test
 * asserts persisted state, never an in-memory counter.
 */
const admin = new PrismaClient();
const database = `nexo_semaphore_${randomUUID().replace(/-/g, '')}`;
const tenantA = randomUUID();
const tenantB = randomUUID();
const lineA1 = randomUUID();
const lineA2 = randomUUID();

let db: PrismaClient;
let db2: PrismaClient;
let semaphore: DistributedSemaphore;
let semaphore2: DistributedSemaphore;

/** Forces expiry while keeping the physical check (expires_at > acquired_at). */
async function expireLease(id: string): Promise<void> {
  await db.concurrencyLease.update({
    where: { id },
    data: {
      acquiredAt: new Date(Date.now() - 10_000),
      renewedAt: new Date(Date.now() - 10_000),
      expiresAt: new Date(Date.now() - 5_000),
    },
  });
}

function policy(overrides: Partial<Parameters<typeof validateConcurrencyPolicy>[0]> = {}) {
  return {
    globalCapacity: 2,
    tenantCapacity: 1,
    lineCapacity: 1,
    leaseSeconds: 60,
    ...overrides,
  };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  db2 = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  semaphore = new DistributedSemaphore(db, policy());
  semaphore2 = new DistributedSemaphore(db2, policy());
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await db2?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('distributed semaphore', () => {
  it('two independent workers never exceed the shared global limit', async () => {
    const key = randomUUID();
    const singleA = new DistributedSemaphore(db, policy({ globalCapacity: 1 }));
    const singleB = new DistributedSemaphore(db2, policy({ globalCapacity: 1 }));
    const first = await singleA.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.global]: key },
      holderId: 'worker-1',
      jobKind: 'messaging',
    });
    expect(first.admitted).toBe(true);

    const second = await singleB.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.global]: key },
      holderId: 'worker-2',
      jobKind: 'messaging',
      leaseSeconds: 10,
    });
    expect(second.admitted).toBe(false);
    if (second.admitted) throw new Error('unreachable');
    expect(second.limitingResource.resourceType).toBe(CONCURRENCY_RESOURCE.global);

    if (!first.admitted) throw new Error('unreachable');
    expect(await singleA.releaseAll(first.leases)).toBe(1);

    const afterRelease = await singleB.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.global]: key },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(afterRelease.admitted).toBe(true);
    if (afterRelease.admitted) await singleB.releaseAll(afterRelease.leases);
  });

  it('a tenant cannot exceed its own slots while another tenant proceeds', async () => {
    const held = await semaphore.acquire({
      dimensions: {
        [CONCURRENCY_RESOURCE.global]: randomUUID(),
        [CONCURRENCY_RESOURCE.tenant]: tenantA,
      },
      holderId: 'worker-1',
      jobKind: 'messaging',
    });
    expect(held.admitted).toBe(true);

    const sameTenant = await semaphore2.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: tenantA },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(sameTenant.admitted).toBe(false);

    const otherTenant = await semaphore2.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: tenantB },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(otherTenant.admitted).toBe(true);

    if (held.admitted) await semaphore.releaseAll(held.leases);
    if (otherTenant.admitted) await semaphore2.releaseAll(otherTenant.leases);
  });

  it('two lines of the same tenant share the tenant budget but have independent line slots', async () => {
    const first = await semaphore.acquire({
      dimensions: {
        [CONCURRENCY_RESOURCE.tenant]: tenantA,
        [CONCURRENCY_RESOURCE.line]: lineA1,
      },
      holderId: 'worker-1',
      jobKind: 'messaging',
    });
    expect(first.admitted).toBe(true);

    // Tenant cap is 1: a second line of the same tenant is denied by the
    // tenant dimension, not by the line dimension.
    const second = await semaphore2.acquire({
      dimensions: {
        [CONCURRENCY_RESOURCE.tenant]: tenantA,
        [CONCURRENCY_RESOURCE.line]: lineA2,
      },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(second.admitted).toBe(false);
    if (!second.admitted) expect(second.limitingResource.resourceType).toBe('tenant');

    if (first.admitted) await semaphore.releaseAll(first.leases);

    const line2 = await semaphore2.acquire({
      dimensions: {
        [CONCURRENCY_RESOURCE.tenant]: tenantA,
        [CONCURRENCY_RESOURCE.line]: lineA2,
      },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(line2.admitted).toBe(true);
    if (line2.admitted) await semaphore2.releaseAll(line2.leases);
  });

  it('multidimensional acquisition leaves no partial lease when one dimension is denied', async () => {
    const blocker = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.line]: lineA1 },
      holderId: 'worker-blocker',
      jobKind: 'messaging',
    });
    expect(blocker.admitted).toBe(true);

    const deniedGlobal = randomUUID();
    const deniedTenant = randomUUID();
    const denied = await semaphore2.acquire({
      dimensions: {
        [CONCURRENCY_RESOURCE.global]: deniedGlobal,
        [CONCURRENCY_RESOURCE.tenant]: deniedTenant,
        [CONCURRENCY_RESOURCE.line]: lineA1,
      },
      holderId: 'worker-2',
      jobKind: 'messaging',
    });
    expect(denied.admitted).toBe(false);
    // The denied acquisition rolled back every dimension: no orphan
    // global/tenant leases from the failed multidimensional acquisition.
    const leases = await db.concurrencyLease.count({
      where: { resourceKey: { in: [deniedGlobal, deniedTenant] } },
    });
    expect(leases).toBe(0);

    if (blocker.admitted) await semaphore.releaseAll(blocker.leases);
  });

  it('a duplicate holder does not obtain extra slots', async () => {
    const key = randomUUID();
    const first = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'same-holder',
      jobKind: 'messaging',
    });
    expect(first.admitted).toBe(true);
    const second = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'same-holder',
      jobKind: 'messaging',
    });
    expect(second.admitted).toBe(false);
    if (first.admitted) await semaphore.releaseAll(first.leases);
  });

  it('a late or foreign release never deletes another worker lease', async () => {
    const owner = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: randomUUID() },
      holderId: 'owner',
      jobKind: 'messaging',
    });
    if (!owner.admitted) throw new Error('unreachable');
    const lease = owner.leases[0]!;

    const wrongToken = await semaphore.release({ ...lease, token: randomUUID() });
    const wrongHolder = await semaphore.release({ ...lease, holderId: 'intruder' });
    expect(wrongToken).toBe(false);
    expect(wrongHolder).toBe(false);

    const stillThere = await db.concurrencyLease.count({ where: { id: lease.id } });
    expect(stillThere).toBe(1);

    expect(await semaphore.release(lease)).toBe(true);
    // Repeated release is a no-op, not an error.
    expect(await semaphore.release(lease)).toBe(false);
  });

  it('rejects renewal with a foreign token or after expiry', async () => {
    const acquired = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: randomUUID() },
      holderId: 'owner',
      jobKind: 'messaging',
      leaseSeconds: 60,
    });
    if (!acquired.admitted) throw new Error('unreachable');
    const lease = acquired.leases[0]!;

    expect(
      (await semaphore.renew({ ...lease, token: randomUUID() })).renewed,
    ).toBe(false);
    expect((await semaphore.renew(lease)).renewed).toBe(true);

    await expireLease(lease.id);
    expect((await semaphore.renew(lease)).renewed).toBe(false);

    await semaphore.releaseAll([lease]);
  });

  it('a restarted process observes existing leases instead of resetting coordination', async () => {
    const key = randomUUID();
    const singlePolicy = policy({ globalCapacity: 1 });
    const before = new DistributedSemaphore(db, singlePolicy);
    const first = await before.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.global]: key },
      holderId: 'before-restart',
      jobKind: 'messaging',
    });
    expect(first.admitted).toBe(true);

    // New process, new Prisma client, same database: capacity is not reset.
    const restarted = new DistributedSemaphore(db2, singlePolicy);
    const afterRestart = await restarted.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.global]: key },
      holderId: 'after-restart',
      jobKind: 'messaging',
    });
    expect(afterRestart.admitted).toBe(false);

    if (first.admitted) await before.releaseAll(first.leases);
  });

  it('reclaims an expired lease without touching a valid one', async () => {
    const key = randomUUID();
    const expired = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'crashed',
      jobKind: 'messaging',
    });
    const valid = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: randomUUID() },
      holderId: 'alive',
      jobKind: 'messaging',
    });
    if (!expired.admitted || !valid.admitted) throw new Error('unreachable');

    await expireLease(expired.leases[0]!.id);

    const recovered = await semaphore2.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'new-owner',
      jobKind: 'messaging',
    });
    expect(recovered.admitted).toBe(true);
    // The valid lease of another resource was preserved.
    expect(await db.concurrencyLease.count({ where: { id: valid.leases[0]!.id } })).toBe(1);
    expect(await db.concurrencyLease.count({ where: { id: expired.leases[0]!.id } })).toBe(0);

    if (recovered.admitted) await semaphore2.releaseAll(recovered.leases);
    await semaphore.releaseAll(valid.leases);
  });

  it('applies a capacity decrease immediately and defers an increase while leases are active', async () => {
    const key = randomUUID();
    const lower = new DistributedSemaphore(db, policy({ tenantCapacity: 1 }));
    const higher = new DistributedSemaphore(
      db2,
      policy({ globalCapacity: 3, tenantCapacity: 3 }),
    );

    const first = await lower.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'w1',
      jobKind: 'messaging',
    });
    expect(first.admitted).toBe(true);

    // Increase requested while one lease is active: effective capacity stays 1.
    const duringDeploy = await higher.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'w2',
      jobKind: 'messaging',
    });
    expect(duringDeploy.admitted).toBe(false);
    const stored = await db.concurrencyResource.findUniqueOrThrow({
      where: {
        resourceType_resourceKey: {
          resourceType: CONCURRENCY_RESOURCE.tenant,
          resourceKey: key,
        },
      },
    });
    expect(stored.capacity).toBe(1);

    if (first.admitted) await lower.releaseAll(first.leases);

    // After drain the higher capacity is applied without resetting state.
    const afterDrain = await higher.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'w2',
      jobKind: 'messaging',
    });
    expect(afterDrain.admitted).toBe(true);
    if (afterDrain.admitted) await higher.releaseAll(afterDrain.leases);
  });

  it('prune only removes expired leases', async () => {
    const key = randomUUID();
    const valid = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: key },
      holderId: 'alive',
      jobKind: 'messaging',
    });
    const expired = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: randomUUID() },
      holderId: 'crashed',
      jobKind: 'messaging',
    });
    if (!valid.admitted || !expired.admitted) throw new Error('unreachable');
    await expireLease(expired.leases[0]!.id);

    await semaphore.pruneExpired();
    expect(await db.concurrencyLease.count({ where: { id: valid.leases[0]!.id } })).toBe(1);
    expect(await db.concurrencyLease.count({ where: { id: expired.leases[0]!.id } })).toBe(0);
    await semaphore.releaseAll(valid.leases);
  });

  it('rejects invalid policy and invalid dimensions explicitly', async () => {
    expect(validateConcurrencyPolicy(policy({ tenantCapacity: 99 }))).not.toEqual([]);
    expect(() => new DistributedSemaphore(db, policy({ lineCapacity: 0 }))).toThrow(
      ConcurrencyConfigurationError,
    );
    await expect(
      semaphore.acquire({
        dimensions: { [CONCURRENCY_RESOURCE.tenant]: 'bad key with spaces' },
        holderId: 'w1',
        jobKind: 'messaging',
      }),
    ).rejects.toThrow(ConcurrencyConfigurationError);
    await expect(
      semaphore.acquire({ dimensions: {}, holderId: 'w1', jobKind: 'messaging' }),
    ).rejects.toThrow(ConcurrencyConfigurationError);
  });

  it('derives the outbound dimensions from persisted resources only', () => {
    const dimensions = outboundConcurrencyDimensions({
      tenantId: tenantA,
      lineId: lineA1,
    });
    expect(dimensions).toEqual({
      global: 'outbound',
      tenant: tenantA,
      line: lineA1,
    });
  });
});
