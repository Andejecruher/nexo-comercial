/**
 * Independent Node process for the AI worker multiprocess suite (2.8D.3.1).
 *
 * Usage: node -r ts-node/register/transpile-only ai-worker-child.ts '<json>'
 * Modes: run | claim-crash | recover | barrier-run | no-heartbeat-long | late-tool
 * The last stdout line is a JSON result. Each process has its own Prisma pool.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import type { AIProvider } from '../../../ai/core/types';
import { AiExecutionAuthorization } from '../../../ai/security/ai-execution-authorization';
import { AiExecutionDispatchRepository } from '../../../services/ai/ai-execution-dispatch.repository';
import { AiExecutionWorker } from '../../../services/ai/ai-execution-worker';
import type { PrismaService } from '../../../services/prisma.service';

interface Options {
  mode: string;
  delayMs?: number;
  leaseSeconds?: number;
  heartbeatIntervalMs?: number;
  heartbeatEnabled?: boolean;
  readyFile?: string;
  goFile?: string;
  barrierTimeoutMs?: number;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const authorization = new AiExecutionAuthorization(prisma as unknown as PrismaService);
const dispatch = new AiExecutionDispatchRepository(prisma as unknown as PrismaService);

async function waitFor(file: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

function provider(): AIProvider {
  return {
    generate: async () => {
      if (options.readyFile) writeFileSync(options.readyFile, String(process.pid));
      if (options.goFile) {
        const released = await waitFor(options.goFile, options.barrierTimeoutMs ?? 30_000);
        if (!released) throw new Error('BARRIER_TIMEOUT');
      }
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      return { text: 'Child model answer', toolCalls: [], raw: {} };
    },
  };
}

async function main(): Promise<void> {
  if (options.mode === 'run' || options.mode === 'barrier-run' || options.mode === 'no-heartbeat-long') {
    const worker = new AiExecutionWorker({
      prisma: prisma as unknown as PrismaService,
      authorization,
      providerFactory: { create: provider },
      workerId: `child-${process.pid}`,
      leaseSeconds: options.leaseSeconds ?? 5,
      ...(options.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
        : {}),
      ...(options.heartbeatEnabled !== undefined
        ? { heartbeatEnabled: options.heartbeatEnabled }
        : {}),
    });
    const outcome = await worker.runOnce();
    console.log(JSON.stringify({ pid: process.pid, outcome }));
    return;
  }
  if (options.mode === 'claim-crash') {
    const claim = await dispatch.claimNext({ leaseSeconds: options.leaseSeconds ?? 5 });
    writeFileSync(options.readyFile!, JSON.stringify(claim));
    process.exit(1);
  }
  if (options.mode === 'recover') {
    const recovered = await dispatch.recoverExpired();
    const expired = await dispatch.expireDeadlines();
    console.log(JSON.stringify({ pid: process.pid, recovered, expired }));
    return;
  }
  if (options.mode === 'late-tool') {
    const claim = await dispatch.claimNext({ leaseSeconds: options.leaseSeconds ?? 5 });
    if (!claim) {
      console.log(JSON.stringify({ pid: process.pid, claim: null }));
      return;
    }
    const resumed = await authorization.resume(claim.runId, claim.attemptToken);
    if (!resumed) {
      console.log(JSON.stringify({ pid: process.pid, resumed: false }));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, (options.leaseSeconds ?? 5) * 1000 + 500));
    const renewed = await authorization.renewLease(resumed.scope, options.leaseSeconds ?? 5);
    const invoked = await authorization.invoke(resumed.scope, 1, {
      id: 'late-call',
      name: 'late-tool',
      input: {},
    });
    console.log(JSON.stringify({ pid: process.pid, renewed, invoked }));
    return;
  }
  throw new Error(`unknown mode ${options.mode}`);
}

main()
  .catch((error: unknown) => {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
