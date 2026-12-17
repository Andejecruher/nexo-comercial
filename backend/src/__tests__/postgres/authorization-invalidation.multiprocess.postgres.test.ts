import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { enqueueAuthorizationInvalidation } from '../../services/authorization/authorization-invalidation.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7E §34/§37 (distributed evidence, PostgreSQL fan-out + latency).
 *
 * Two independent Node processes, each with its own Prisma connection and its
 * own invalidation poller, must both observe the same committed invalidation.
 * This proves the fan-out does not depend on a single shared subscription.
 *
 * Latencies are a bounded local sample (poll interval 100 ms), not a
 * production SLA. The Pub/Sub emulator variant is conditional: without
 * PUBSUB_EMULATOR_HOST it is skipped, never replaced by a mock-only claim.
 */
const admin = new PrismaClient();
const database = `nexo_invalidation_latency_${randomUUID().replaceAll('-', '')}`;
let db: PrismaClient;
let databaseUrl: string;
const backendRoot = path.resolve(__dirname, '../../..');
const fixture = path.join(__dirname, 'fixtures/authorization-invalidation-consumer.ts');

type Observation = { observed: string; subject: string; latencyMs: number };

type Consumer = {
  child: ChildProcess;
  ready: Promise<void>;
  observations: Observation[];
  waitForCount: (count: number) => Promise<Observation[]>;
  kill: () => void;
};

function startConsumer(): Consumer {
  const child = spawn(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', fixture],
    {
      cwd: backendRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl, NEXO_POSTGRES_DISPOSABLE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stdout = '';
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const observations: Observation[] = [];

  child.stdout!.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    const lines = stdout.split('\n');
    stdout = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === 'READY') {
        resolveReady();
        continue;
      }
      if (line.startsWith('{')) observations.push(JSON.parse(line) as Observation);
    }
  });
  child.stderr!.on('data', () => {
    // Draining avoids a blocked pipe; failures surface as timeouts.
  });
  child.on('exit', () => {
    // Expected after the test kills the fixture.
  });

  async function waitForCount(count: number): Promise<Observation[]> {
    const deadline = Date.now() + 20_000;
    while (observations.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${count} observations`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return observations.slice(0, count);
  }

  return {
    child,
    ready,
    observations,
    waitForCount,
    kill: () => child.kill('SIGKILL'),
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

beforeAll(async () => {
  // Measure only events produced in this suite, not old rows from other producers.
  databaseUrl = (await migrateIsolatedDatabase(admin, database)).toString();
  db = new PrismaClient({ datasourceUrl: databaseUrl });
});

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

it('two independent processes receive the same invalidation from PostgreSQL', async () => {
  const first = startConsumer();
  const second = startConsumer();
  try {
    await Promise.all([first.ready, second.ready]);

    const event = await enqueueAuthorizationInvalidation(db, {
      subject: 'membership',
      subjectId: randomUUID(),
      tenantId: randomUUID(),
      reason: 'membership.changed',
    });

    const [observedFirst] = await first.waitForCount(1);
    const [observedSecond] = await second.waitForCount(1);

    expect(observedFirst!.observed).toBe(event.id);
    expect(observedSecond!.observed).toBe(event.id);
    expect(observedFirst!.subject).toBe('membership');
    expect(observedSecond!.subject).toBe('membership');
  } finally {
    first.kill();
    second.kill();
  }
});

it('measures commit-to-consumer latency across two processes (local sample)', async () => {
  const first = startConsumer();
  const second = startConsumer();
  const sampleSize = 10;
  try {
    await Promise.all([first.ready, second.ready]);

    for (let index = 0; index < sampleSize; index += 1) {
      await enqueueAuthorizationInvalidation(db, {
        subject: 'capability',
        subjectId: randomUUID(),
        tenantId: randomUUID(),
        reason: 'capability.changed',
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const observedFirst = await first.waitForCount(sampleSize);
    const observedSecond = await second.waitForCount(sampleSize);
    const latencies = [...observedFirst, ...observedSecond].map((entry) => entry.latencyMs);
    const summary = {
      processes: 2,
      samples: latencies.length,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: Math.max(...latencies),
    };
    process.stdout.write(`[invalidation-latency] ${JSON.stringify(summary)}\n`);

    // The poll interval is 100 ms; allow scheduling noise but catch a broken
    // consumer that would sit for seconds.
    expect(summary.p95).toBeLessThan(5_000);
    expect(latencies.every((value) => value >= 0)).toBe(true);
  } finally {
    first.kill();
    second.kill();
  }
});
