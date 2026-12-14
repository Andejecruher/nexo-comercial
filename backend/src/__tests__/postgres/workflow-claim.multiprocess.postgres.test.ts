import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { env } from '../../config/env.config';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { tenantWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import { WorkflowExecutionService } from '../../services/workflows/workflow-execution.service';
import {
  validateWorkflowGraph,
  workflowDigest,
} from '../../services/workflows/workflow-graph.validator';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.2D/F - genuinely multiprocess execution evidence.
 *
 * Every participant is an independent Node process with its own Prisma
 * connection. Claims, crashes, recovery, fencing and cancellation are observed
 * across processes, never as two objects inside one process.
 */

const admin = new PrismaClient();
const database = `nexo_workflow_mp_${randomUUID().replace(/-/g, '')}`;
const backendRoot = path.resolve(__dirname, '../../..');
const childFixture = path.join(__dirname, 'helpers/workflow-claim-child.ts');
const temp = mkdtempSync(path.join(os.tmpdir(), 'nexo-workflow-mp-'));
const START = TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG;
const READ = TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG;
const CANCEL = TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG;
const INPUT_SCHEMA = {
  type: 'object',
  properties: { amount: { type: 'number' } },
  required: ['amount'],
  additionalProperties: false,
};

let db: PrismaClient;
let databaseUrl: string;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
let originalGate: boolean;
const tenants: Record<string, string> = {};
const users: Record<string, string> = {};

interface ChildResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runChildRaw(options: Record<string, unknown>): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', childFixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: { ...process.env, NEXO_POSTGRES_DISPOSABLE: '0', DATABASE_URL: databaseUrl },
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
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function parseLast<T>(stdout: string): T {
  const line = stdout
    .trim()
    .split('\n')
    .filter((entry) => entry.startsWith('{'))
    .pop();
  if (!line) throw new Error(`no JSON result in: ${stdout}`);
  return JSON.parse(line) as T;
}

async function runChild<T>(options: Record<string, unknown>): Promise<T> {
  const result = await runChildRaw(options);
  if (result.code !== 0) throw new Error(`child exited ${result.code}: ${result.stderr}`);
  return parseLast<T>(result.stdout);
}

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function makeTenant(key: string): Promise<void> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenants[key] = tenant.id;
  await db.tenantCapability.create({
    data: {
      tenantId: tenant.id,
      capability: 'workflows_execution',
      enabled: true,
      enabledAt: new Date(),
      enabledBy: users.starterA,
    },
  });
}

async function createWorkflow(tenantId: string, creatorUserId: string): Promise<{ definitionId: string }> {
  const graph = {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'done',
        type: 'finish',
        dependsOn: ['entry'],
        config: { outputPath: 'input' },
      },
    ],
  };
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error('invalid fixture');
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema: INPUT_SCHEMA,
    references: validation.references,
  });
  const definition = await db.workflowDefinition.create({
    data: {
      tenantId,
      name: `Workflow ${randomUUID().slice(0, 8)}`,
      slug: `wf-${randomUUID()}`,
      createdByUserId: creatorUserId,
    },
  });
  const version = await db.workflowVersion.create({
    data: {
      tenantId,
      definitionId: definition.id,
      version: 1,
      status: 'published',
      graph: validation.graph as never,
      inputSchema: INPUT_SCHEMA as never,
      outputSchema: INPUT_SCHEMA as never,
      references: validation.references as never,
      digest,
      createdByUserId: creatorUserId,
      publishedAt: new Date(),
      publishedByUserId: creatorUserId,
    },
  });
  await db.workflowDefinition.update({
    where: { id: definition.id },
    data: { publishedVersionId: version.id },
  });
  return { definitionId: definition.id };
}

async function admit(tenantKey: 'A' | 'B'): Promise<string> {
  const service = new WorkflowExecutionService(db as PrismaService, {
    consumerAvailable: () => true,
  });
  const actorUserId = tenantKey === 'A' ? users.starterA : users.starterB;
  const scope = tenantWorkflowExecutionScope(
    {
      kind: 'tenant',
      tenantId: tenants[tenantKey],
      userId: actorUserId,
      permissions: [START, READ, CANCEL],
      capabilities: { workflowsExecution: true },
    } as never,
    'start',
  );
  const workflow = await createWorkflow(tenants[tenantKey], actorUserId);
  const outcome = await service.start(scope, {
    definitionId: workflow.definitionId,
    input: { amount: 10 },
    idempotencyKey: `mp-${randomUUID()}`,
  });
  return outcome.execution.id;
}

async function cleanup(executionId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE workflow_step_attempts SET status = 'abandoned', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status = 'running'`;
  await db.$executeRaw`
    UPDATE workflow_step_executions SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status IN ('pending', 'ready', 'running')`;
  await db.$executeRaw`
    UPDATE workflow_executions SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE id = ${executionId}::uuid AND status IN ('pending', 'running')`;
}

beforeAll(async () => {
  originalGate = env.TENANT_WORKFLOW_EXECUTION_ENABLED;
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  repo = new WorkflowExecutionRepository(db as PrismaService);
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'parent',
    leaseSeconds: 60,
    executionEnabled: () => true,
    logger: () => undefined,
  });

  const starterA = await db.user.create({
    data: { email: `a-${randomUUID()}@example.test`, hashedPassword: 'x', isActive: true },
  });
  const starterB = await db.user.create({
    data: { email: `b-${randomUUID()}@example.test`, hashedPassword: 'x', isActive: true },
  });
  users.starterA = starterA.id;
  users.starterB = starterB.id;
  await makeTenant('A');
  await makeTenant('B');
  await grant(tenants.A, starterA.id, [START, READ, CANCEL]);
  await grant(tenants.B, starterB.id, [START, READ, CANCEL]);
}, 300_000);

afterAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  if (admin) await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
  rmSync(temp, { recursive: true, force: true });
});

describe('multiprocess claims and recovery', () => {
  it('lets exactly one of two processes claim the same ready step', async () => {
    const executionId = await admit('A');
    const [first, second] = await Promise.all([
      runChild<{ claim: { stepLogicalId: string } | null }>({ mode: 'claim', leaseSeconds: 60 }),
      runChild<{ claim: { stepLogicalId: string } | null }>({ mode: 'claim', leaseSeconds: 60 }),
    ]);
    const claims = [first.claim, second.claim].filter((entry) => entry !== null);
    expect(claims).toHaveLength(1);
    const running = await db.workflowStepAttempt.count({
      where: { executionId, status: 'running' },
    });
    expect(running).toBe(1);
    await cleanup(executionId);
  });

  it('recovers a crash before the checkpoint without duplicating or resetting the attempt', async () => {
    const executionId = await admit('A');
    const readyFile = path.join(temp, `crash-${randomUUID()}.json`);
    const crashed = await runChildRaw({
      mode: 'crash-before-checkpoint',
      leaseSeconds: 1,
      readyFile,
    });
    expect(crashed.code).not.toBe(0);
    expect(existsSync(readyFile)).toBe(true);
    const firstClaim = JSON.parse(readFileSync(readyFile, 'utf8')) as { attemptId: string };

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const recovery = await runChild<{ recovered: number }>({ mode: 'recover' });
    expect(recovery.recovered).toBeGreaterThanOrEqual(1);

    const second = await runChild<{ claim: { attemptNumber: number; attemptToken: string } | null }>({
      mode: 'claim',
      leaseSeconds: 60,
    });
    expect(second.claim?.attemptNumber).toBe(2);
    const confirmed = await runChild<{ result: { kind: string } }>({
      mode: 'confirm',
      claim: second.claim,
    });
    expect(confirmed.result.kind).toBe('confirmed');

    const attempts = await db.workflowStepAttempt.findMany({
      where: { executionId },
      orderBy: { attemptNumber: 'asc' },
    });
    expect(attempts.map((attempt) => attempt.status)).toEqual(['expired', 'succeeded']);
    expect(attempts[0]!.id).toBe(firstClaim.attemptId);

    await runner.runUntilIdle(20);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
  });

  it('keeps a checkpoint confirmed by a crashed process and fences its late replay', async () => {
    const executionId = await admit('A');
    const done = await runChild<{
      claim: unknown;
      result: { kind: string };
    }>({ mode: 'crash-after-checkpoint', leaseSeconds: 60 });
    expect(done.result.kind).toBe('confirmed');

    const entry = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'entry' },
    });
    expect(entry.status).toBe('succeeded');
    expect(
      await db.workflowStepAttempt.count({
        where: { stepExecutionId: entry.id, status: 'succeeded' },
      }),
    ).toBe(1);

    const replay = await runChild<{ result: { kind: string } }>({
      mode: 'confirm',
      claim: done.claim,
    });
    expect(replay.result.kind).toBe('fenced');

    await runner.runUntilIdle(20);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
  });

  it('fences a late writer from another process after lease recovery', async () => {
    const executionId = await admit('A');
    const first = await runChild<{ claim: unknown }>({ mode: 'claim', leaseSeconds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await runChild({ mode: 'recover' });
    const second = await runChild<{ claim: unknown }>({ mode: 'claim', leaseSeconds: 60 });
    const stale = await runChild<{ result: { kind: string; reason?: string } }>({
      mode: 'confirm',
      claim: first.claim,
    });
    expect(stale.result.kind).toBe('fenced');
    const fresh = await runChild<{ result: { kind: string } }>({
      mode: 'confirm',
      claim: second.claim,
    });
    expect(fresh.result.kind).toBe('confirmed');
    await cleanup(executionId);
  });

  it('fences a process holding a claim when the execution is cancelled concurrently', async () => {
    const executionId = await admit('A');
    const readyFile = path.join(temp, `hold-${randomUUID()}.json`);
    const goFile = path.join(temp, `go-${randomUUID()}.json`);
    const holding = runChild<{ result: { kind: string; reason?: string } }>({
      mode: 'hold-and-confirm',
      leaseSeconds: 60,
      readyFile,
      goFile,
    });
    const started = Date.now();
    while (!existsSync(readyFile)) {
      if (Date.now() - started > 30_000) throw new Error('child never claimed');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const cancelScope = tenantWorkflowExecutionScope(
      {
        kind: 'tenant',
        tenantId: tenants.A,
        userId: users.starterA,
        permissions: [START, READ, CANCEL],
        capabilities: { workflowsExecution: true },
      } as never,
      'cancel',
    );
    await new WorkflowExecutionService(db as PrismaService).cancel(
      cancelScope,
      executionId,
      'concurrent_stop',
    );
    writeFileSync(goFile, 'go');
    const result = await holding;
    expect(result.result).toMatchObject({ kind: 'fenced', reason: 'execution_terminal' });
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('cancelled');
  });

  it('serves asymmetric tenant demand across two draining processes', async () => {
    for (let index = 0; index < 4; index += 1) await admit('A');
    await admit('B');
    const [first, second] = await Promise.all([
      runChild<{ confirmed: number; tenants: string[] }>({ mode: 'drain', iterations: 60, leaseSeconds: 60 }),
      runChild<{ confirmed: number; tenants: string[] }>({ mode: 'drain', iterations: 60, leaseSeconds: 60 }),
    ]);
    await runner.runUntilIdle(100);
    const served = new Set([...first.tenants, ...second.tenants]);
    expect(served.has(tenants.A)).toBe(true);
    expect(served.has(tenants.B)).toBe(true);
    expect(first.confirmed + second.confirmed).toBeGreaterThan(0);

    const open = await db.workflowExecution.count({
      where: { tenantId: { in: [tenants.A, tenants.B] }, status: { in: ['pending', 'running'] } },
    });
    expect(open).toBe(0);
    const duplicated = await db.workflowStepAttempt.groupBy({
      by: ['stepExecutionId'],
      where: { status: 'succeeded' },
      _count: { _all: true },
      having: { stepExecutionId: { _count: { gt: 1 } } },
    });
    expect(duplicated).toHaveLength(0);
  });
});
