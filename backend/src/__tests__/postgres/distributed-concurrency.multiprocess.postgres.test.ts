import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createTenantOutboxFixture } from './fixtures/tenant-outbox';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7D.5 — genuinely distributed evidence for concurrency and fairness.
 *
 * Every worker is an independent Node process with its own Prisma connection.
 * Numbers printed are a bounded local experiment, not a production capacity
 * claim.
 */
const admin = new PrismaClient();
const database = `nexo_concurrency_mp_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let databaseUrl: string;
const backendRoot = path.resolve(__dirname, '../../..');
const concurrencyFixture = path.join(__dirname, 'fixtures/concurrency-consumer.ts');
const fairnessFixture = path.join(__dirname, 'fixtures/fairness-selector.ts');

interface ConsumerResult {
  pid: number;
  admitted: number;
  denied: number;
  maxObserved: number;
  latencies: number[];
}

interface FairnessResult {
  pid: number;
  counts: Record<string, number>;
  roundsWithFewerThanBatch: number;
  latencies: number[];
}

function runChild<T>(fixture: string, options: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', fixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: {
          ...process.env,
          NEXO_POSTGRES_DISPOSABLE: '0',
          DATABASE_URL: databaseUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`child exited ${code}: ${stderr}`));
        return;
      }
      const line = stdout
        .trim()
        .split('\n')
        .filter((entry) => entry.startsWith('{'))
        .pop();
      if (!line) {
        reject(new Error(`child produced no result: ${stdout} ${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as T);
    });
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

jest.setTimeout(180_000);

it('four independent processes never exceed the shared tenant slots', async () => {
  const tenant = randomUUID();
  const shared = {
    tenant,
    capacity: 2,
    iterations: 4,
    holdMs: 30,
    leaseSeconds: 30,
  };
  const results = await Promise.all(
    Array.from({ length: 4 }, () => runChild<ConsumerResult>(concurrencyFixture, shared)),
  );
  const latencies = results.flatMap((result) => result.latencies);
  console.log(
    JSON.stringify(
      {
        experiment: 'semaphore-multiprocess',
        hardware: `${os.cpus().length} vCPU / ${Math.round(os.totalmem() / 1024 / 1024)} MiB`,
        platform: `${os.platform()} ${os.release()}`,
        capacity: shared.capacity,
        processes: results.length,
        attempts: results.reduce((sum, r) => sum + r.admitted + r.denied, 0),
        admitted: results.reduce((sum, r) => sum + r.admitted, 0),
        denied: results.reduce((sum, r) => sum + r.denied, 0),
        maxObserved: Math.max(...results.map((r) => r.maxObserved)),
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        p99: percentile(latencies, 99),
      },
      null,
      2,
    ),
  );

  // Hard guarantee: the persisted active lease count is never above capacity.
  expect(results.every((result) => result.maxObserved <= shared.capacity)).toBe(true);
  // Liveness: the shared slots were actually used by at least one worker.
  expect(Math.max(...results.map((result) => result.maxObserved))).toBeGreaterThanOrEqual(1);
  expect(results.reduce((sum, r) => sum + r.admitted, 0)).toBeGreaterThanOrEqual(1);
  expect(results.reduce((sum, r) => sum + r.admitted + r.denied, 0)).toBe(16);
});

it('recovers a crashed holder slot only after its lease expires', async () => {
  const tenant = randomUUID();
  // Deterministic barrier: the crashed holder keeps a long lease, so the
  // immediate contender is denied regardless of how long child startup takes.
  // Expiry is then forced with the authoritative PostgreSQL clock instead of
  // sleeping for an arbitrary duration.
  const crashed = await runChild<ConsumerResult>(concurrencyFixture, {
    tenant,
    capacity: 1,
    iterations: 1,
    holdMs: 0,
    leaseSeconds: 60,
    crashAfterAcquire: true,
  });
  expect(crashed.admitted).toBe(1);

  const heldLease = await db.concurrencyLease.count({
    where: {
      resourceType: 'tenant',
      resourceKey: tenant,
      expiresAt: { gt: new Date() },
    },
  });
  expect(heldLease).toBe(1);

  const immediate = await runChild<ConsumerResult>(concurrencyFixture, {
    tenant,
    capacity: 1,
    iterations: 1,
    holdMs: 0,
    leaseSeconds: 60,
  });
  expect(immediate.denied).toBe(1);

  const expired = await db.$executeRaw`
    UPDATE concurrency_leases
    SET acquired_at = clock_timestamp() - interval '2 seconds',
        renewed_at = clock_timestamp() - interval '2 seconds',
        expires_at = clock_timestamp() - interval '1 second'
    WHERE resource_type = 'tenant' AND resource_key = ${tenant}
  `;
  expect(expired).toBe(1);

  const recovered = await runChild<ConsumerResult>(concurrencyFixture, {
    tenant,
    capacity: 1,
    iterations: 1,
    holdMs: 0,
    leaseSeconds: 10,
  });
  expect(recovered.admitted).toBe(1);
  expect(recovered.maxObserved).toBe(1);
  // The expired lease was reclaimed, not accumulated next to the new one.
  const stale = await db.concurrencyLease.count({
    where: { resourceType: 'tenant', resourceKey: tenant },
  });
  expect(stale).toBe(0);
});

it('measures fair admission distribution across four selector processes', async () => {
  const tenants = [randomUUID(), randomUUID(), randomUUID()];
  for (const tenant of tenants) {
    const fixture = await createTenantOutboxFixture(db, tenant);
    for (let index = 0; index < 40; index += 1) {
      await db.outboxEvent.create({
        data: {
          tenantId: tenant,
          messageId: fixture.messageId,
          conversationId: fixture.conversationId,
          communicationLineId: fixture.lineId,
          phone: '521100000000',
          payload: { waPayload: { type: 'text' } },
          idempotencyKey: `mp-fair-${randomUUID()}`,
        },
      });
    }
  }

  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      runChild<FairnessResult>(fairnessFixture, { rounds: 15, batchSize: 3 }),
    ),
  );
  const totals: Record<string, number> = {};
  for (const tenant of tenants) totals[tenant] = 0;
  for (const result of results) {
    for (const [tenant, count] of Object.entries(result.counts)) {
      totals[tenant] = (totals[tenant] ?? 0) + count;
    }
  }
  const grandTotal = Object.values(totals).reduce((sum, count) => sum + count, 0);
  const latencies = results.flatMap((result) => result.latencies);
  console.log(
    JSON.stringify(
      {
        experiment: 'fairness-multiprocess',
        hardware: `${os.cpus().length} vCPU / ${Math.round(os.totalmem() / 1024 / 1024)} MiB`,
        platform: `${os.platform()} ${os.release()}`,
        processes: results.length,
        rounds: results.length * 15,
        selections: grandTotal,
        perTenant: totals,
        minShare: Math.min(...Object.values(totals)) / grandTotal,
        roundsWithFewerThanBatch: results.reduce(
          (sum, result) => sum + result.roundsWithFewerThanBatch,
          0,
        ),
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        p99: percentile(latencies, 99),
      },
      null,
      2,
    ),
  );

  // Predeclared outcome: no tenant is absent and no tenant takes more than
  // half of the admissions. Total selections depend on try-lock contention
  // between the four processes (observed 57–69 for 60 rounds), so the liveness
  // bound is at least half a selection per round, not a fixed throughput.
  // This demonstrates absence of starvation in THIS scenario; it is not a
  // universal fairness guarantee.
  expect(grandTotal).toBeGreaterThanOrEqual(30);
  for (const tenant of tenants) {
    expect(totals[tenant]).toBeGreaterThan(0);
    expect(totals[tenant]! / grandTotal).toBeGreaterThanOrEqual(0.2);
    expect(totals[tenant]! / grandTotal).toBeLessThanOrEqual(0.5);
  }
});
