import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PostgresRateLimiter } from '../../services/postgres-rate-limiter.service';
import { runWithTenant, runAsSystem } from '../../database/tenant-context';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

describe('W5.2 rate_limit_counters maintenance — real PostgreSQL', () => {
  const database = `w5rl_${randomUUID().replace(/-/g, '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let limiter: PostgresRateLimiter;

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    limiter = new PostgresRateLimiter(prisma);
  }, 60000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  it('R01: active counter within window remains intact', async () => {
    await limiter.increment('test-scope', 'bucket-active', 60);
    const before = await prisma.rateLimitCounter.count({ where: { scope: 'test-scope' } });
    const deleted = await limiter.pruneAll(24, 1000);
    expect(deleted).toBe(0);
    const after = await prisma.rateLimitCounter.count({ where: { scope: 'test-scope' } });
    expect(after).toBe(before);
  });

  it('R02/R03: expired counter (>24h) is removed, boundary is deterministic', async () => {
    const cutoff = new Date(Date.now() - 25 * 3_600_000);
    await prisma.rateLimitCounter.create({
      data: { scope: 'test-scope', bucketKey: 'bucket-expired', windowStart: cutoff, count: 5 },
    });
    // Just under 24h should remain
    const recent = new Date(Date.now() - 23 * 3_600_000);
    await prisma.rateLimitCounter.create({
      data: { scope: 'test-scope', bucketKey: 'bucket-recent', windowStart: recent, count: 3 },
    });
    const deleted = await limiter.pruneAll(24, 1000);
    expect(deleted).toBeGreaterThanOrEqual(1);
    const expired = await prisma.rateLimitCounter.findUnique({
      where: { scope_bucketKey_windowStart: { scope: 'test-scope', bucketKey: 'bucket-expired', windowStart: cutoff } },
    });
    expect(expired).toBeNull();
    const recentRow = await prisma.rateLimitCounter.findUnique({
      where: { scope_bucketKey_windowStart: { scope: 'test-scope', bucketKey: 'bucket-recent', windowStart: recent } },
    });
    expect(recentRow).not.toBeNull();
  });

  it('R04: multiple scopes with different windows are handled independently', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000);
    await prisma.rateLimitCounter.create({ data: { scope: 'scope-a', bucketKey: 'b1', windowStart: old, count: 1 } });
    await prisma.rateLimitCounter.create({ data: { scope: 'scope-b', bucketKey: 'b2', windowStart: old, count: 1 } });
    const deleted = await limiter.pruneAll(24, 1000);
    expect(deleted).toBeGreaterThanOrEqual(2);
  });

  it('R06: two concurrent prune runs are idempotent', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000);
    await prisma.rateLimitCounter.create({ data: { scope: 'concurrent', bucketKey: 'b1', windowStart: old, count: 1 } });
    const [a, b] = await Promise.all([
      limiter.pruneAll(24, 1000),
      limiter.pruneAll(24, 1000),
    ]);
    // Total deleted across both should be 1 (idempotent)
    expect(a + b).toBe(1);
  });

  it('R15: re-running prune on empty set returns 0', async () => {
    const deleted = await limiter.pruneAll(24, 1000);
    expect(deleted).toBe(0);
  });

  it('R16: prune uses system context (no tenant required)', async () => {
    // pruneAll does not require runWithTenant; it runs directly
    const deleted = await limiter.pruneAll(24, 1000);
    expect(typeof deleted).toBe('number');
  });

  it('R07: backlog larger than per-invocation limit is processed in bounded batches', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000);
    const scope = 'backlog-scope';
    const rows = Array.from({ length: 1500 }, (_, i) => ({
      scope,
      bucketKey: `bk-${i}`,
      windowStart: old,
      count: 1,
    }));
    await prisma.rateLimitCounter.createMany({ data: rows });
    const first = await limiter.pruneAll(24, 1000);
    expect(first).toBeLessThanOrEqual(1000);
    expect(first).toBeGreaterThan(0);
    const remaining = await prisma.rateLimitCounter.count({ where: { scope } });
    expect(remaining).toBeGreaterThanOrEqual(500);
    const second = await limiter.pruneAll(24, 1000);
    expect(second).toBeGreaterThan(0);
    const finalRemaining = await prisma.rateLimitCounter.count({ where: { scope } });
    expect(finalRemaining).toBe(0);
  });

  it('R05: concurrent quota consumption survives prune of expired rows', async () => {
    const scope = 'quota-concurrent';
    await limiter.increment(scope, 'active-bucket', 60);
    const old = new Date(Date.now() - 25 * 3_600_000);
    await prisma.rateLimitCounter.create({
      data: { scope, bucketKey: 'expired-bucket', windowStart: old, count: 3 },
    });
    const [pruned] = await Promise.all([
      limiter.pruneAll(24, 1000),
      limiter.increment(scope, 'active-bucket', 60),
    ]);
    expect(pruned).toBeGreaterThanOrEqual(1);
    const active = await prisma.rateLimitCounter.findFirst({
      where: { scope, bucketKey: 'active-bucket' },
    });
    expect(active).not.toBeNull();
    expect(active!.count).toBeGreaterThanOrEqual(2);
  });
});