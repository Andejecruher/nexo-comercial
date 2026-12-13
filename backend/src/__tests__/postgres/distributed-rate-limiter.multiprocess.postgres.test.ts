import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

/**
 * Phase 2.7C.5 — genuinely distributed evidence.
 *
 * Two (or four) independent Node processes, each with its own Prisma
 * connection and limiter instance, contend over the same bucket in one
 * disposable PostgreSQL database. This is not two class instances inside one
 * event loop.
 *
 * The contention numbers printed here are a bounded local experiment, not a
 * production capacity claim.
 */
const db = new PrismaClient();
const backendRoot = path.resolve(__dirname, '../../..');
const fixture = path.join(__dirname, 'fixtures/rate-limit-consumer.ts');

interface ConsumerResult {
  pid: number;
  admitted: number;
  denied: number;
  latencies: number[];
}

function runConsumer(options: {
  policyId: string;
  tenant: string;
  line: string;
  capacity: number;
  refillPerSecond: number;
  iterations: number;
  clockOffsetMs?: number;
}): Promise<ConsumerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', fixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: {
          ...process.env,
          NEXO_POSTGRES_DISPOSABLE: '0',
          DATABASE_URL: process.env.DATABASE_URL,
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
        reject(new Error(`consumer exited ${code}: ${stderr}`));
        return;
      }
      const line = stdout
        .trim()
        .split('\n')
        .filter((entry) => entry.startsWith('{'))
        .pop();
      if (!line) {
        reject(new Error(`consumer produced no result: ${stdout} ${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as ConsumerResult);
    });
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

function summarize(results: ConsumerResult[]) {
  const latencies = results.flatMap((result) => result.latencies);
  return {
    processes: results.length,
    admitted: results.reduce((sum, result) => sum + result.admitted, 0),
    denied: results.reduce((sum, result) => sum + result.denied, 0),
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: Math.max(...latencies),
  };
}

afterAll(async () => {
  await db.$disconnect();
});

jest.setTimeout(120_000);

it('two independent processes share one persisted budget', async () => {
  const policyId = `mp_${randomUUID().slice(0, 8)}`;
  const tenant = `tenant_${randomUUID()}`;
  const line = `line_${randomUUID()}`;
  const shared = {
    policyId,
    tenant,
    line,
    capacity: 5,
    refillPerSecond: 0.001,
    iterations: 10,
  };

  const results = await Promise.all([runConsumer(shared), runConsumer(shared)]);
  const summary = summarize(results);
  // La capacidad es 5 y la recarga en segundos es despreciable: el agregado
  // entre procesos no puede superar la capacidad.
  expect(summary.admitted).toBe(5);
  expect(summary.denied).toBe(15);

  // Reinicio: un proceso nuevo encuentra el presupuesto persistido agotado.
  const restarted = await runConsumer({ ...shared, iterations: 3 });
  expect(restarted.admitted).toBe(0);
  expect(restarted.denied).toBe(3);
});

it('a process with a skewed local clock cannot manufacture tokens', async () => {
  const policyId = `mp_${randomUUID().slice(0, 8)}`;
  const shared = {
    policyId,
    tenant: `tenant_${randomUUID()}`,
    line: `line_${randomUUID()}`,
    capacity: 2,
    refillPerSecond: 0.001,
    iterations: 2,
  };
  const first = await runConsumer(shared);
  expect(first.admitted).toBe(2);

  // Reloj local adelantado un día: el estado compartido sigue vacío.
  const skewed = await runConsumer({ ...shared, clockOffsetMs: 86_400_000 });
  expect(skewed.admitted).toBe(0);
  expect(skewed.denied).toBe(2);
});

it('records bounded contention and latency for 1, 2 and 4 processes', async () => {
  const measurements: Array<Record<string, unknown>> = [];
  for (const processes of [1, 2, 4]) {
    const policyId = `bench_${randomUUID().slice(0, 8)}`;
    const shared = {
      policyId,
      tenant: `tenant_${randomUUID()}`,
      line: `line_${randomUUID()}`,
      capacity: 1000,
      refillPerSecond: 1,
      iterations: 50,
    };
    const startedAt = Date.now();
    const results = await Promise.all(
      Array.from({ length: processes }, () => runConsumer(shared)),
    );
    measurements.push({
      ...summarize(results),
      durationMs: Date.now() - startedAt,
      requests: processes * shared.iterations,
    });
  }

  // Evidencia acotada: se imprime para registrarla en la documentación, no se
  // extrapola a capacidad de producción.
  console.log(
    JSON.stringify(
      {
        experiment: 'rate-limit-contention',
        hardware: `${os.cpus().length} vCPU / ${Math.round(os.totalmem() / 1024 / 1024)} MiB`,
        platform: `${os.platform()} ${os.release()}`,
        measurements,
      },
      null,
      2,
    ),
  );

  for (const measurement of measurements) {
    expect(measurement.denied).toBe(0);
    expect(measurement.admitted).toBe(measurement.requests);
    expect(Number(measurement.p99)).toBeGreaterThanOrEqual(0);
  }

  // Más procesos no reinician el presupuesto: el bucket persistido es único.
  const hot = measurements[measurements.length - 1]!;
  expect(hot.admitted).toBe(200);
});
