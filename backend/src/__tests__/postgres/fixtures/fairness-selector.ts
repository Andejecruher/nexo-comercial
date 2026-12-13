/**
 * Independent Node process for the 2.7D fairness experiment.
 *
 * It only selects (the real SQL + durable cursor + advisory try-lock); it does
 * not send or mutate ownership. The parent aggregates admissions per tenant
 * across processes to measure distribution, not to claim universal fairness.
 */
import { PrismaClient } from '@prisma/client';
import { selectFairTenantWork } from '../../../services/concurrency/fair-work-selector';
import { TenantWorkScheduler } from '../../../services/concurrency/tenant-work-scheduler.service';

interface Options {
  rounds: number;
  batchSize: number;
}

const options = JSON.parse(process.argv[2]!) as Options;

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const scheduler = new TenantWorkScheduler(prisma);
  const counts: Record<string, number> = {};
  let roundsWithFewerThanBatch = 0;
  const latencies: number[] = [];

  for (let round = 0; round < options.rounds; round += 1) {
    const startedAt = process.hrtime.bigint();
    const rows = await selectFairTenantWork(prisma, scheduler, {
      batchSize: options.batchSize,
      maxTenants: options.batchSize,
      outboxLeaseMs: 5 * 60_000,
      maxRetries: 5,
    });
    latencies.push(Number(process.hrtime.bigint() - startedAt) / 1_000_000);
    if (rows.length < options.batchSize) roundsWithFewerThanBatch += 1;
    for (const row of rows) counts[row.tenantId] = (counts[row.tenantId] ?? 0) + 1;
  }

  console.log(JSON.stringify({ pid: process.pid, counts, roundsWithFewerThanBatch, latencies }));
  await prisma.$disconnect();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
