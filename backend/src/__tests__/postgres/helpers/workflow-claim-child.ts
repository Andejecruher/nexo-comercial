/**
 * Child process for the workflow execution multiprocess suite (2.8D.2D/F).
 *
 * It is a real, independent Node.js process with its own Prisma connection:
 * two instances of this script are two processes, not two objects in one.
 *
 * Usage: node -r ts-node/register/transpile-only workflow-claim-child.ts '<json>'
 *  - { mode: 'claim', leaseSeconds }
 *  - { mode: 'confirm', claim }
 *  - { mode: 'crash-before-checkpoint', leaseSeconds, readyFile }
 *  - { mode: 'crash-after-checkpoint', leaseSeconds }
 *  - { mode: 'recover' }
 *  - { mode: 'hold-and-confirm', leaseSeconds, readyFile, goFile }
 *  - { mode: 'drain', iterations, leaseSeconds }
 * The last stdout line is a JSON result.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { WorkflowExecutionRepository } from '../../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../../services/workflows/workflow-execution.runner';
import { validateWorkflowGraph } from '../../../services/workflows/workflow-graph.validator';
import { executeDeterministicStep } from '../../../services/workflows/workflow-step.executors';
import type { PrismaService } from '../../../services/prisma.service';

interface Options {
  mode: string;
  leaseSeconds?: number;
  claim?: unknown;
  readyFile?: string;
  goFile?: string;
  iterations?: number;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const repo = new WorkflowExecutionRepository(prisma as unknown as PrismaService);

async function waitFor(file: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function claim(leaseSeconds = 60) {
  const claimed = await repo.claimNext({
    workerId: `child-${process.pid}`,
    leaseSeconds,
    runningStepsPerTenant: 5,
  });
  return claimed;
}

async function confirm(claimed: NonNullable<Awaited<ReturnType<typeof claim>>>) {
  const context = await repo.loadClaimContext(claimed);
  if (!context) return { kind: 'missing_context' };
  const graph = validateWorkflowGraph(context.version.graph);
  if (!graph.ok) return { kind: 'invalid_graph' };
  const step = graph.graph.steps.find((entry) => entry.id === context.step.stepId);
  if (!step) return { kind: 'step_missing' };
  const outcome = executeDeterministicStep(
    { id: step.id, type: step.type as never, dependsOn: step.dependsOn, config: step.config },
    {
      executionInput: context.execution.input as Record<string, unknown>,
      stepOutputs: context.stepOutputs,
      dependsOn: step.dependsOn,
      outputSchema: context.version.outputSchema,
    },
  );
  if (outcome.kind === 'failed') {
    return repo.confirmFailure(claimed, { code: outcome.code, message: outcome.message });
  }
  return repo.confirmSuccess(
    claimed,
    {
      output: outcome.output,
      ...(outcome.kind === 'succeeded' && outcome.decision ? { decision: outcome.decision } : {}),
      ...(outcome.kind === 'finish' ? { finishResult: outcome.result } : {}),
    },
    true,
  );
}

async function main(): Promise<void> {
  if (options.mode === 'claim') {
    const claimed = await claim(options.leaseSeconds);
    console.log(JSON.stringify({ pid: process.pid, claim: claimed }));
    return;
  }
  if (options.mode === 'confirm') {
    const result = await confirm(options.claim as never);
    console.log(JSON.stringify({ pid: process.pid, result }));
    return;
  }
  if (options.mode === 'crash-before-checkpoint') {
    const claimed = await claim(options.leaseSeconds);
    writeFileSync(options.readyFile!, JSON.stringify(claimed));
    // Simulated process crash: no checkpoint, no cleanup.
    process.exit(1);
  }
  if (options.mode === 'crash-after-checkpoint') {
    const claimed = await claim(options.leaseSeconds);
    const result = await confirm(claimed!);
    console.log(JSON.stringify({ pid: process.pid, claim: claimed, result }));
    return;
  }
  if (options.mode === 'recover') {
    const recovered = await repo.recoverExpired();
    console.log(JSON.stringify({ pid: process.pid, recovered }));
    return;
  }
  if (options.mode === 'hold-and-confirm') {
    const claimed = await claim(options.leaseSeconds);
    writeFileSync(options.readyFile!, JSON.stringify(claimed));
    await waitFor(options.goFile!);
    const result = await confirm(claimed!);
    console.log(JSON.stringify({ pid: process.pid, result }));
    return;
  }
  if (options.mode === 'drain') {
    const tenants = new Set<string>();
    let confirmed = 0;
    for (let index = 0; index < (options.iterations ?? 10); index += 1) {
      const claimed = await claim(options.leaseSeconds);
      if (!claimed) break;
      tenants.add(claimed.tenantId);
      await confirm(claimed);
      confirmed += 1;
    }
    console.log(JSON.stringify({ pid: process.pid, confirmed, tenants: [...tenants] }));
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
