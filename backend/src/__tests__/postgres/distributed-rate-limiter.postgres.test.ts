import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  DistributedRateLimiter,
  RateLimitCoordinationError,
} from '../../services/rate-limit/distributed-rate-limiter.service';
import { RateLimitMaintenanceService } from '../../services/rate-limit/rate-limit-maintenance.service';
import {
  RATE_LIMIT_DIMENSION,
  type RateLimitPolicyId,
  type TokenBucketPolicy,
} from '../../services/rate-limit/rate-limit-policy';

/**
 * Phase 2.7C.5 — distributed rate limiter against real PostgreSQL.
 *
 * Uses the disposable migrated database from the postgres harness. Every test
 * creates its own policy id and random bucket keys, so suites sharing the
 * database never collide. Concurrency uses independent Prisma connections, not
 * two instances of a class in the same connection.
 */
const db = new PrismaClient();
const dbB = new PrismaClient();

let policySeq = 0;
function newPolicyId(): RateLimitPolicyId {
  policySeq += 1;
  return `test_${process.pid}_${policySeq}_${randomUUID().slice(0, 8)}` as RateLimitPolicyId;
}

function policy(
  id: PolicyId,
  overrides: Partial<TokenBucketPolicy> = {},
): TokenBucketPolicy {
  return {
    id,
    capacityTokens: 2,
    refillPerSecond: 0.001,
    costPerAcquisition: 1,
    requiredDimensions: [RATE_LIMIT_DIMENSION.tenant, RATE_LIMIT_DIMENSION.line],
    optionalDimensions: [RATE_LIMIT_DIMENSION.destination],
    ...overrides,
  };
}

type PolicyId = RateLimitPolicyId;

function key(label: string): string {
  return `${label}_${randomUUID()}`;
}

async function bucketTokens(
  client: PrismaClient,
  policyId: string,
  dimension: string,
  bucketKey: string,
): Promise<number | null> {
  const rows = await client.$queryRaw<{ tokens: number }[]>`
    SELECT tokens FROM rate_limit_buckets
    WHERE policy = ${policyId} AND dimension = ${dimension} AND bucket_key = ${bucketKey}
  `;
  return rows[0]?.tokens ?? null;
}

async function ageBucket(
  client: PrismaClient,
  policyId: string,
  dimension: string,
  bucketKey: string,
  seconds: number,
): Promise<void> {
  await client.$executeRaw`
    UPDATE rate_limit_buckets
    SET updated_at = clock_timestamp() - make_interval(secs => ${seconds})
    WHERE policy = ${policyId} AND dimension = ${dimension} AND bucket_key = ${bucketKey}
  `;
}

afterAll(async () => {
  await Promise.all([db.$disconnect(), dbB.$disconnect()]);
});

describe('DistributedRateLimiter (PostgreSQL)', () => {
  it('admits and consumes budget', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 2 })]);

    const first = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    expect(first.admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).toBe(1000);
    expect(await bucketTokens(db, id, 'tenant', tenant)).toBe(1000);

    const second = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    expect(second.admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
  });

  it('a denied acquisition does not consume any dimension', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [
      policy(id, {
        capacityTokens: 1,
        dimensionLimits: {
          tenant: { capacityTokens: 10, refillPerSecond: 0.001 },
        },
      }),
    ]);

    expect((await limiter.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(
      true,
    );
    const tenantBefore = await bucketTokens(db, id, 'tenant', tenant);
    const denied = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    expect(denied.admitted).toBe(false);
    if (!denied.admitted) {
      expect(denied.reason).toBe('budget_exhausted');
      expect(denied.limitingDimension).toBe('line');
      expect(denied.retryAfterSeconds).toBeGreaterThan(0);
    }
    // La dimensión que sí tenía capacidad no se consumió parcialmente.
    expect(await bucketTokens(db, id, 'tenant', tenant)).toBe(tenantBefore);
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
  });

  it('two independent connections never consume the same token', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiterA = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);
    const limiterB = new DistributedRateLimiter(dbB, [policy(id, { capacityTokens: 1 })]);

    const results = await Promise.all([
      limiterA.acquire({ policy: id, dimensions: { tenant, line } }),
      limiterB.acquire({ policy: id, dimensions: { tenant, line } }),
    ]);
    expect(results.filter((result) => result.admitted)).toHaveLength(1);
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
  });

  it('never stores a negative balance under contention', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 2 })]);

    await Promise.all(
      Array.from({ length: 8 }, () =>
        limiter.acquire({ policy: id, dimensions: { tenant, line } }),
      ),
    );
    const tokens = await bucketTokens(db, id, 'line', line);
    expect(tokens).not.toBeNull();
    expect(tokens!).toBeGreaterThanOrEqual(0);
    expect(tokens!).toBeLessThanOrEqual(2000);
  });

  it('refill is capped at capacity even after a long idle period', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [
      policy(id, { capacityTokens: 3, refillPerSecond: 100 }),
    ]);
    await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    await ageBucket(db, id, 'line', line, 3600);

    await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    const tokens = await bucketTokens(db, id, 'line', line);
    // Recargó hasta capacidad (3000) y consumió 1: exactamente 2000, nunca más.
    expect(tokens).toBe(2000);
  });

  it('the application clock does not determine coordination', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);

    expect((await limiter.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(
      true,
    );

    // Un worker con el reloj adelantado un día no obtiene recarga: el estado
    // compartido se evalúa con clock_timestamp() de PostgreSQL.
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
    try {
      const denied = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
      expect(denied.admitted).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('a restarted consumer keeps the persisted budget', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const first = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);
    expect((await first.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(
      true,
    );

    const restartedClient = new PrismaClient();
    try {
      const restarted = new DistributedRateLimiter(restartedClient, [
        policy(id, { capacityTokens: 1 }),
      ]);
      expect(
        (await restarted.acquire({ policy: id, dimensions: { tenant, line } })).admitted,
      ).toBe(false);
    } finally {
      await restartedClient.$disconnect();
    }
  });

  it('two tenants have independent budgets', async () => {
    const id = newPolicyId();
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);
    const lineA = key('line');
    const lineB = key('line');

    const [a, b] = await Promise.all([
      limiter.acquire({ policy: id, dimensions: { tenant: key('tenant'), line: lineA } }),
      limiter.acquire({ policy: id, dimensions: { tenant: key('tenant'), line: lineB } }),
    ]);
    expect(a.admitted).toBe(true);
    expect(b.admitted).toBe(true);
  });

  it('a user with two tenants does not mix their budgets', async () => {
    const id = newPolicyId();
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);
    const tenantA = key('tenant');
    const tenantB = key('tenant');
    const lineA = key('line');
    const lineB = key('line');

    expect((await limiter.acquire({ policy: id, dimensions: { tenant: tenantA, line: lineA } })).admitted).toBe(true);
    expect((await limiter.acquire({ policy: id, dimensions: { tenant: tenantB, line: lineB } })).admitted).toBe(true);
    expect((await limiter.acquire({ policy: id, dimensions: { tenant: tenantA, line: lineA } })).admitted).toBe(false);
    expect((await limiter.acquire({ policy: id, dimensions: { tenant: tenantB, line: lineB } })).admitted).toBe(false);
  });

  it('two lines of the same tenant respect the tenant dimension', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const limiter = new DistributedRateLimiter(db, [
      policy(id, {
        capacityTokens: 10,
        dimensionLimits: {
          tenant: { capacityTokens: 1, refillPerSecond: 0.001 },
        },
      }),
    ]);

    expect(
      (await limiter.acquire({ policy: id, dimensions: { tenant, line: key('line') } })).admitted,
    ).toBe(true);
    const second = await limiter.acquire({
      policy: id,
      dimensions: { tenant, line: key('line') },
    });
    expect(second.admitted).toBe(false);
    if (!second.admitted) expect(second.limitingDimension).toBe('tenant');
  });

  it('two lines of different tenants keep isolation', async () => {
    const id = newPolicyId();
    const limiter = new DistributedRateLimiter(db, [
      policy(id, {
        capacityTokens: 1,
        dimensionLimits: {
          tenant: { capacityTokens: 1, refillPerSecond: 0.001 },
        },
      }),
    ]);
    const [a, b] = await Promise.all([
      limiter.acquire({ policy: id, dimensions: { tenant: key('tenant'), line: key('line') } }),
      limiter.acquire({ policy: id, dimensions: { tenant: key('tenant'), line: key('line') } }),
    ]);
    expect([a.admitted, b.admitted]).toEqual([true, true]);
  });

  it('messaging and campaign origins share the same line budget', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const limiter = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);

    const message = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    const campaign = await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    expect(message.admitted).toBe(true);
    expect(campaign.admitted).toBe(false);
  });

  it('multidimensional acquisition is atomic and deadlock-free under inverted demand', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const lineA = key('line');
    const lineB = key('line');
    const limiter = new DistributedRateLimiter(db, [
      policy(id, {
        capacityTokens: 5,
        dimensionLimits: { tenant: { capacityTokens: 2, refillPerSecond: 0.001 } },
      }),
    ]);

    // Ambas transacciones comparten la dimensión tenant; el orden interno de
    // locks es determinista y ninguna debe agotar el timeout.
    const results = await Promise.all([
      limiter.acquire({ policy: id, dimensions: { tenant, line: lineA } }),
      limiter.acquire({ policy: id, dimensions: { tenant, line: lineB } }),
      limiter.acquire({ policy: id, dimensions: { tenant, line: lineA } }),
    ]);
    expect(results.filter((result) => result.admitted)).toHaveLength(2);
    expect(await bucketTokens(db, id, 'tenant', tenant)).toBe(0);
  });

  it('a configuration change clamps state without creating tokens', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const v1 = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 5 })]);
    expect((await v1.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).toBe(4000);

    // Baja la capacidad a 2: el estado se acota, no se reinicia.
    const v2 = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 2 })]);
    expect((await v2.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).toBe(1000);

    // Baja a 1: clamp a 1 y consume; nunca negativo.
    const v3 = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 1 })]);
    expect((await v3.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
    expect((await v3.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(false);
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
  });

  it('a stale larger configuration never increases capacity or resets the budget', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const small = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 2 })]);
    const large = new DistributedRateLimiter(db, [policy(id, { capacityTokens: 10 })]);

    // The strict configuration establishes the shared capacity.
    expect((await small.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(true);
    const [initial] = await db.$queryRaw<{ capacity_milli: number; tokens: number }[]>`
      SELECT capacity_milli, tokens FROM rate_limit_buckets
      WHERE policy = ${id} AND dimension = 'line' AND bucket_key = ${line}
    `;
    expect(initial!.capacity_milli).toBe(2000);

    // A stale process with a larger configuration cannot raise it.
    expect((await large.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(true);
    const [afterLarge] = await db.$queryRaw<{ capacity_milli: number; tokens: number }[]>`
      SELECT capacity_milli, tokens FROM rate_limit_buckets
      WHERE policy = ${id} AND dimension = 'line' AND bucket_key = ${line}
    `;
    expect(afterLarge!.capacity_milli).toBe(2000);
    expect(afterLarge!.tokens).toBeLessThanOrEqual(2000);

    // The budget is not reinitialized: with a negligible refill the next
    // acquisition from the larger configuration is denied.
    expect((await large.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(false);

    // Reverse order: a large process creates the row first, the strict one
    // lowers it, and the large one cannot raise it afterwards.
    const id2 = newPolicyId();
    const tenant2 = key('tenant');
    const line2 = key('line');
    const large2 = new DistributedRateLimiter(db, [policy(id2, { capacityTokens: 10 })]);
    const small2 = new DistributedRateLimiter(db, [policy(id2, { capacityTokens: 2 })]);
    await large2.acquire({ policy: id2, dimensions: { tenant: tenant2, line: line2 } });
    await small2.acquire({ policy: id2, dimensions: { tenant: tenant2, line: line2 } });
    await large2.acquire({ policy: id2, dimensions: { tenant: tenant2, line: line2 } });
    const [final] = await db.$queryRaw<{ capacity_milli: number; tokens: number }[]>`
      SELECT capacity_milli, tokens FROM rate_limit_buckets
      WHERE policy = ${id2} AND dimension = 'line' AND bucket_key = ${line2}
    `;
    expect(final!.capacity_milli).toBe(2000);
    expect(final!.tokens).toBeLessThanOrEqual(2000);
  });

  it('cleanup never resets an active budget', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const configured = policy(id, { capacityTokens: 1, refillPerSecond: 0.001 });
    const limiter = new DistributedRateLimiter(db, [configured]);
    expect((await limiter.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(
      true,
    );

    const maintenance = new RateLimitMaintenanceService(db, [configured], {
      counterRetentionHours: 24,
      bucketRetentionHours: 24,
      batchSize: 100,
    });
    await maintenance.pruneBuckets();
    expect(await bucketTokens(db, id, 'line', line)).toBe(0);
    expect((await limiter.acquire({ policy: id, dimensions: { tenant, line } })).admitted).toBe(
      false,
    );
  });

  it('cleanup may remove only fully refilled idle buckets', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const configured = policy(id, { capacityTokens: 2, refillPerSecond: 100 });
    const limiter = new DistributedRateLimiter(db, [configured]);
    await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    await ageBucket(db, id, 'line', line, 25 * 3600);

    const maintenance = new RateLimitMaintenanceService(db, [configured], {
      counterRetentionHours: 24,
      bucketRetentionHours: 24,
      batchSize: 100,
    });
    await maintenance.pruneBuckets();
    expect(await bucketTokens(db, id, 'line', line)).toBeNull();
  });

  it('a concurrent cleanup cannot delete a bucket an acquisition just touched', async () => {
    const id = newPolicyId();
    const tenant = key('tenant');
    const line = key('line');
    const configured = policy(id, { capacityTokens: 100, refillPerSecond: 100 });
    const limiter = new DistributedRateLimiter(db, [configured]);
    await limiter.acquire({ policy: id, dimensions: { tenant, line } });
    await ageBucket(db, id, 'line', line, 25 * 3600);

    const maintenance = new RateLimitMaintenanceService(db, [configured], {
      counterRetentionHours: 24,
      bucketRetentionHours: 24,
      batchSize: 100,
    });
    // La adquisición concurrente actualiza updated_at; el DELETE condicional
    // por (tokens, updated_at) observados ya no coincide.
    const [acquisition] = await Promise.all([
      limiter.acquire({ policy: id, dimensions: { tenant, line } }),
      maintenance.pruneBuckets(),
    ]);
    expect(acquisition.admitted).toBe(true);
    expect(await bucketTokens(db, id, 'line', line)).not.toBeNull();
  });

  it('acquiring for one tenant never creates another tenant buckets', async () => {
    const id = newPolicyId();
    const tenantA = key('tenant');
    const tenantB = key('tenant');
    const limiter = new DistributedRateLimiter(db, [policy(id)]);
    await limiter.acquire({ policy: id, dimensions: { tenant: tenantA, line: key('line') } });

    expect(await bucketTokens(db, id, 'tenant', tenantB)).toBeNull();
  });

  it('propagates coordination failure instead of falling back locally', async () => {
    const id = newPolicyId();
    const brokenClient = {
      $transaction: async () => {
        throw new Error('database unavailable');
      },
    } as unknown as PrismaClient;
    const limiter = new DistributedRateLimiter(brokenClient, [policy(id)]);
    await expect(
      limiter.acquire({ policy: id, dimensions: { tenant: key('tenant'), line: key('line') } }),
    ).rejects.toBeInstanceOf(RateLimitCoordinationError);
  });
});
