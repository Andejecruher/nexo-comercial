/**
 * Independent Node process for the 2.7D multiprocess evidence.
 *
 * Each process has its own Prisma connection and semaphore instance. It holds
 * a tenant slot for `holdMs`, samples the persisted active lease count and
 * releases. It never uses an in-memory counter as the aggregate guarantee.
 */
import { PrismaClient } from '@prisma/client';
import {
  DistributedSemaphore,
} from '../../../services/concurrency/distributed-semaphore.service';
import { CONCURRENCY_RESOURCE } from '../../../services/concurrency/concurrency-policy';

interface Options {
  tenant: string;
  capacity: number;
  iterations: number;
  holdMs: number;
  leaseSeconds: number;
  crashAfterAcquire?: boolean;
}

const options = JSON.parse(process.argv[2]!) as Options;

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const semaphore = new DistributedSemaphore(prisma, {
    globalCapacity: options.capacity,
    tenantCapacity: options.capacity,
    lineCapacity: options.capacity,
    leaseSeconds: options.leaseSeconds,
  });

  let admitted = 0;
  let denied = 0;
  let maxObserved = 0;
  const latencies: number[] = [];

  for (let iteration = 0; iteration < options.iterations; iteration += 1) {
    const startedAt = process.hrtime.bigint();
    const result = await semaphore.acquire({
      dimensions: { [CONCURRENCY_RESOURCE.tenant]: options.tenant },
      holderId: `mp-${process.pid}`,
      jobKind: 'experiment',
      leaseSeconds: options.leaseSeconds,
    });
    latencies.push(Number(process.hrtime.bigint() - startedAt) / 1_000_000);
    if (!result.admitted) {
      denied += 1;
      continue;
    }
    admitted += 1;
    const active = await prisma.concurrencyLease.count({
      where: {
        resourceType: CONCURRENCY_RESOURCE.tenant,
        resourceKey: options.tenant,
        expiresAt: { gt: new Date() },
      },
    });
    maxObserved = Math.max(maxObserved, active);
    if (options.crashAfterAcquire) {
      // Simulates a worker killed while holding the slot: no release.
      console.log(JSON.stringify({ pid: process.pid, admitted, denied, maxObserved, latencies }));
      await prisma.$disconnect();
      process.exit(0);
    }
    await new Promise((resolve) => setTimeout(resolve, options.holdMs));
    await semaphore.releaseAll(result.leases);
  }

  console.log(JSON.stringify({ pid: process.pid, admitted, denied, maxObserved, latencies }));
  await prisma.$disconnect();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
