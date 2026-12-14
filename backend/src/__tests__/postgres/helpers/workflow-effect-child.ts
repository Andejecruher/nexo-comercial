/**
 * Independent Node process for the domain effect multiprocess suite (2.8D.3.1).
 *
 * Usage: node -r ts-node/register/transpile-only workflow-effect-child.ts '<json>'
 * Modes: claim-crash | effect-crash | effect-confirm | hold-effect | recover
 * Each process has its own Prisma pool; barriers are files.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import type { AiExecutionAuthorization } from '../../../ai/security/ai-execution-authorization';
import type { PrismaService } from '../../../services/prisma.service';
import { WorkflowEffectRuntime } from '../../../services/workflows/workflow-effect.runtime';
import { WorkflowExecutionRepository } from '../../../services/workflows/workflow-execution.repository';
import { validateWorkflowGraph } from '../../../services/workflows/workflow-graph.validator';

interface Options {
  mode: string;
  leaseSeconds?: number;
  readyFile?: string;
  goFile?: string;
  barrierTimeoutMs?: number;
  overrideTags?: string[];
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const repo = new WorkflowExecutionRepository(prisma as unknown as PrismaService, {}, true);
const runtime = new WorkflowEffectRuntime({
  prisma: prisma as unknown as PrismaService,
  authorization: {} as AiExecutionAuthorization,
  aiConsumerAvailable: () => false,
  domainEventsEnabled: () => false,
});

async function waitFor(file: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

async function claim() {
  return repo.claimNext({
    workerId: `effect-child-${process.pid}`,
    leaseSeconds: options.leaseSeconds ?? 5,
    runningStepsPerTenant: 5,
  });
}

async function execute(claimed: NonNullable<Awaited<ReturnType<typeof claim>>>) {
  const context = await repo.loadClaimContext(claimed);
  if (!context) throw new Error('missing context');
  const validated = validateWorkflowGraph(context.version.graph);
  if (!validated.ok) throw new Error('invalid graph');
  const step = validated.graph.steps.find((entry) => entry.id === context.step.stepId);
  if (!step) throw new Error('step missing');
  const stepOutputs = options.overrideTags
    ? { ...context.stepOutputs, prepare: { toolInput: { tags: options.overrideTags } } }
    : context.stepOutputs;
  return runtime.execute({
    claim: claimed,
    execution: context.execution,
    graphStep: step,
    runtimeInput: {
      executionInput: context.execution.input as Record<string, unknown>,
      stepOutputs,
      dependsOn: step.dependsOn,
    },
  });
}

async function main(): Promise<void> {
  if (options.mode === 'claim-crash') {
    const claimed = await claim();
    writeFileSync(options.readyFile!, JSON.stringify(claimed));
    process.exit(1);
  }
  if (options.mode === 'effect-crash') {
    const claimed = await claim();
    if (!claimed) throw new Error('no claim');
    const outcome = await execute(claimed);
    writeFileSync(options.readyFile!, JSON.stringify({ claimed, outcome }));
    process.exit(1);
  }
  if (options.mode === 'effect-confirm') {
    const claimed = await claim();
    if (!claimed) {
      console.log(JSON.stringify({ pid: process.pid, claimed: null }));
      return;
    }
    const outcome = await execute(claimed);
    const checkpoint =
      outcome.kind === 'succeeded'
        ? await repo.confirmSuccess(claimed, { output: outcome.output }, true)
        : null;
    console.log(JSON.stringify({ pid: process.pid, outcome, checkpoint }));
    return;
  }
  if (options.mode === 'hold-effect') {
    const claimed = await claim();
    if (!claimed) throw new Error('no claim');
    const outcome = await execute(claimed);
    writeFileSync(options.readyFile!, JSON.stringify({ claimed, outcome }));
    await waitFor(options.goFile!, options.barrierTimeoutMs ?? 30_000);
    const checkpoint =
      outcome.kind === 'succeeded'
        ? await repo.confirmSuccess(claimed, { output: outcome.output }, true)
        : null;
    console.log(JSON.stringify({ pid: process.pid, checkpoint }));
    return;
  }
  if (options.mode === 'recover') {
    const recovered = await repo.recoverExpired();
    console.log(JSON.stringify({ pid: process.pid, recovered }));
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
