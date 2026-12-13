/**
 * Independent Node process used by the multiprocess rate-limit tests.
 *
 * It builds its own Prisma connection and limiter instance from arguments, so
 * two children share nothing but the disposable PostgreSQL database.
 */
import { PrismaClient } from '@prisma/client';
import { DistributedRateLimiter } from '../../../services/rate-limit/distributed-rate-limiter.service';
import type { RateLimitPolicyId } from '../../../services/rate-limit/rate-limit-policy';

interface ConsumerOptions {
  policyId: string;
  tenant: string;
  line: string;
  capacity: number;
  refillPerSecond: number;
  iterations: number;
  clockOffsetMs?: number;
}

const options = JSON.parse(process.argv[2] ?? '{}') as ConsumerOptions;

if (options.clockOffsetMs) {
  const realNow = Date.now.bind(Date);
  Date.now = () => realNow() + (options.clockOffsetMs ?? 0);
}

const prisma = new PrismaClient();
const policyId = options.policyId as RateLimitPolicyId;
const limiter = new DistributedRateLimiter(prisma, [
  {
    id: policyId,
    capacityTokens: options.capacity,
    refillPerSecond: options.refillPerSecond,
    costPerAcquisition: 1,
    requiredDimensions: ['tenant', 'line'],
    optionalDimensions: [],
  },
]);

async function main(): Promise<void> {
  const latencies: number[] = [];
  let admitted = 0;
  let denied = 0;
  for (let i = 0; i < options.iterations; i += 1) {
    const start = process.hrtime.bigint();
    const result = await limiter.acquire({
      policy: policyId,
      dimensions: { tenant: options.tenant, line: options.line },
    });
    latencies.push(Number(process.hrtime.bigint() - start) / 1_000_000);
    if (result.admitted) admitted += 1;
    else denied += 1;
  }
  process.stdout.write(
    `${JSON.stringify({ pid: process.pid, admitted, denied, latencies })}\n`,
  );
  await prisma.$disconnect();
}

main().catch(async (error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  await prisma.$disconnect();
  process.exit(1);
});
