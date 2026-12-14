/**
 * Child process for the workflow wait multiprocess suite (Phase 2.8D.4).
 *
 * A real, independent Node process with its own Prisma connection. Two
 * instances of this script are two processes, not two objects in one.
 *
 * Usage: node -r ts-node/register/transpile-only workflow-wait-child.ts '<json>'
 *  - { mode: 'match', goFile?, gateEnabled? }
 * The last stdout line is a JSON result. A killed process prints nothing.
 */
import { existsSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { WorkflowExecutionRepository } from '../../../services/workflows/workflow-execution.repository';
import type { PrismaService } from '../../../services/prisma.service';

interface Options {
  mode: string;
  goFile?: string;
  gateEnabled?: boolean;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const repo = new WorkflowExecutionRepository(prisma as unknown as PrismaService);

async function waitFor(file: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function main(): Promise<void> {
  if (options.goFile) await waitFor(options.goFile);
  if (options.mode === 'match') {
    const consumed = await repo.matchPendingEvents(20, options.gateEnabled ?? true);
    console.log(JSON.stringify({ pid: process.pid, consumed }));
    return;
  }
  throw new Error(`unknown mode ${options.mode}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
