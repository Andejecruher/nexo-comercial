import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { env } from '../../config/env.config';
import { createTenantWorkflowsRouter } from '../../routes/tenant-workflows.routes';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { WorkflowExecutionService } from '../../services/workflows/workflow-execution.service';
import { tenantWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import { executeDeterministicStep } from '../../services/workflows/workflow-step.executors';
import {
  validateWorkflowGraph,
  workflowDigest,
} from '../../services/workflows/workflow-graph.validator';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.2 - durable workflow execution and step runtime.
 *
 * Two tenants, a dual-membership user, real PostgreSQL triggers, two
 * independent connections and real worker claims. Admission is durable, a
 * claim is exclusive, a lease fences a late writer, checkpoints are atomic and
 * branches/joins follow the documented deterministic policy.
 */

const admin = new PrismaClient();
const database = `nexo_workflow_exec_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/workflows';
const START = TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG;
const READ = TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG;
const CANCEL = TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG;
const CFG_READ = TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG;
const CFG_MANAGE = TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG;
const CFG_PUBLISH = TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG;
const WORKSPACE = 'tenant.workspace.read';

const INPUT_SCHEMA = {
  type: 'object',
  properties: { amount: { type: 'number' }, customer: { type: 'string' } },
  required: ['amount'],
  additionalProperties: false,
};
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: { tier: { type: 'string' }, joined: { type: 'boolean' } },
  required: ['tier', 'joined'],
  additionalProperties: false,
};

let db: PrismaClient;
let databaseUrl: string;
let app: Application;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
let consumerAvailable = true;
let capabilityActor: string;
let originalGate: boolean;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

function tokenFor(user: { id: string; email: string; fullName: string | null }, sessionId: string) {
  return `Bearer ${signAccessToken(
    { id: user.id, email: user.email, fullName: user.fullName, roles: [] },
    sessionId,
  )}`;
}

async function makeUser(key: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const jti = randomUUID();
  await db.refreshSession.create({
    data: {
      userId: user.id,
      deviceId: `device-${randomUUID()}`,
      jti,
      tokenHash: `hash-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  const actor = { id: user.id, token: tokenFor(user, jti) };
  actors[key] = actor;
  return actor;
}

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<string> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set([WORKSPACE, ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  return role.id;
}

async function makeTenant(key: string): Promise<string> {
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
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function enableCapability(tenantId: string): Promise<void> {
  const enabledAt = new Date();
  await db.tenantCapability.upsert({
    where: { tenantId_capability: { tenantId, capability: 'workflows_execution' } },
    create: {
      tenantId,
      capability: 'workflows_execution',
      enabled: true,
      enabledAt,
      enabledBy: capabilityActor,
    },
    update: { enabled: true, enabledAt, enabledBy: capabilityActor },
  });
}

async function disableCapability(tenantId: string): Promise<void> {
  await db.tenantCapability.deleteMany({
    where: { tenantId, capability: 'workflows_execution' },
  });
}

function quoteGraph(overrides: { finishPath?: string } = {}): Record<string, unknown> {
  return {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'prepare',
        type: 'transform_data',
        dependsOn: ['entry'],
        config: {
          operations: [
            { op: 'set', target: 'quote.currency', value: 'MXN' },
            { op: 'copy', from: 'steps.entry.amount', target: 'quote.amount' },
            { op: 'default', target: 'quote.channel', value: 'web' },
          ],
        },
      },
      {
        id: 'decision',
        type: 'condition',
        dependsOn: ['prepare'],
        config: {
          when: { gt: [{ path: 'steps.prepare.quote.amount' }, { literal: 100 }] },
          onTrue: 'priority',
          onFalse: 'standard',
        },
      },
      {
        id: 'priority',
        type: 'transform_data',
        dependsOn: ['decision'],
        config: { operations: [{ op: 'set', target: 'tier', value: 'priority' }] },
      },
      {
        id: 'standard',
        type: 'transform_data',
        dependsOn: ['decision'],
        config: { operations: [{ op: 'set', target: 'tier', value: 'standard' }] },
      },
      {
        id: 'join',
        type: 'transform_data',
        dependsOn: ['priority', 'standard'],
        config: {
          operations: [
            { op: 'copy', from: 'steps.priority.tier', target: 'result.tier' },
            { op: 'copy', from: 'steps.standard.tier', target: 'result.tier' },
            { op: 'set', target: 'result.joined', value: true },
          ],
        },
      },
      {
        id: 'done',
        type: 'finish',
        dependsOn: ['join'],
        config: { outputPath: overrides.finishPath ?? 'steps.join.result' },
      },
    ],
  };
}

interface Published {
  definitionId: string;
  versionId: string;
  digest: string;
}

async function createWorkflow(
  tenantId: string,
  creatorUserId: string,
  graph: unknown,
  options: { publish?: boolean; version?: number; inputSchema?: unknown; outputSchema?: unknown } = {},
): Promise<Published> {
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(`invalid fixture graph: ${validation.issues.join(', ')}`);
  const inputSchema = options.inputSchema ?? INPUT_SCHEMA;
  const outputSchema = options.outputSchema ?? OUTPUT_SCHEMA;
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema,
    outputSchema,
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
      version: options.version ?? 1,
      status: options.publish === false ? 'draft' : 'published',
      graph: validation.graph as never,
      inputSchema: inputSchema as never,
      outputSchema: outputSchema as never,
      references: validation.references as never,
      digest,
      createdByUserId: creatorUserId,
      ...(options.publish === false
        ? {}
        : { publishedAt: new Date(), publishedByUserId: creatorUserId }),
    },
  });
  if (options.publish !== false) {
    await db.workflowDefinition.update({
      where: { id: definition.id },
      data: { publishedVersionId: version.id },
    });
  }
  return { definitionId: definition.id, versionId: version.id, digest };
}

function call(
  method: 'get' | 'post',
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  body?: object,
) {
  const request_ = request(app)[method](path);
  if (actor) request_.set('Authorization', actor.token);
  if (tenantId) request_.set('X-Tenant-ID', tenantId);
  if (body !== undefined) request_.send(body);
  return request_;
}

async function startExecution(
  actor: Actor,
  tenantId: string,
  definitionId: string,
  input: Record<string, unknown> = { amount: 150, customer: 'ACME' },
  extra: Record<string, unknown> = {},
) {
  return call('post', `${BASE}/${definitionId}/executions`, actor, tenantId, {
    input,
    idempotencyKey: `key-${randomUUID()}`,
    ...extra,
  });
}

async function claim(leaseSeconds = 60): Promise<NonNullable<Awaited<ReturnType<WorkflowExecutionRepository['claimNext']>>>> {
  const claimed = await repo.claimNext({
    workerId: `worker-${randomUUID().slice(0, 8)}`,
    leaseSeconds,
    runningStepsPerTenant: 5,
  });
  if (!claimed) throw new Error('expected a claim');
  return claimed;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function executeClaim(
  claimed: Awaited<ReturnType<typeof claim>>,
  gate = true,
): Promise<Awaited<ReturnType<WorkflowExecutionRepository['confirmSuccess']>>> {
  const context = await repo.loadClaimContext(claimed);
  if (!context) throw new Error('missing claim context');
  const graph = validateWorkflowGraph(context.version.graph);
  if (!graph.ok) throw new Error('invalid graph');
  const step = graph.graph.steps.find((entry) => entry.id === context.step.stepId)!;
  const outcome = executeDeterministicStep(
    { id: step.id, type: step.type as never, dependsOn: step.dependsOn, config: step.config },
    {
      executionInput: context.execution.input as Record<string, unknown>,
      stepOutputs: context.stepOutputs,
      dependsOn: step.dependsOn,
      outputSchema: context.version.outputSchema,
    },
  );
  if (outcome.kind === 'failed') throw new Error(`unexpected failure ${outcome.code}`);
  return repo.confirmSuccess(
    claimed,
    {
      output: outcome.output,
      ...(outcome.kind === 'succeeded' && outcome.decision ? { decision: outcome.decision } : {}),
      ...(outcome.kind === 'finish' ? { finishResult: outcome.result } : {}),
    },
    gate,
  );
}

async function quiesce(): Promise<void> {
  await runner.runUntilIdle(200);
}

/** Test-only cleanup: releases running claims without asserting runtime behavior. */
async function cleanup(executionId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE workflow_step_attempts
    SET status = 'abandoned', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status = 'running'`;
  await db.$executeRaw`
    UPDATE workflow_step_executions
    SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status IN ('pending', 'ready', 'running')`;
  await db.$executeRaw`
    UPDATE workflow_executions
    SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE id = ${executionId}::uuid AND status IN ('pending', 'running')`;
}

beforeAll(async () => {
  originalGate = env.TENANT_WORKFLOW_EXECUTION_ENABLED;
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const contexts = new TenantContextService(
    db as PrismaService,
    { publicUrl: (key: string) => `https://assets.example.test/${key}` },
    new TenantCapabilityService(db as PrismaService),
  );
  repo = new WorkflowExecutionRepository(db as PrismaService);
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'worker-integration',
    leaseSeconds: 60,
    executionEnabled: () => true,
    runningStepsPerTenant: 5,
  });
  app = createTestApp((_app, router) => {
    const session = requireActiveSession(db as PrismaService);
    router.use((req, res, next) => {
      void session(req, res, next);
    });
    router.use(
      BASE,
      createTenantWorkflowsRouter({
        contexts,
        prisma: db as PrismaService,
        execution: { consumerAvailable: () => consumerAvailable },
      }),
    );
  });

  await makeTenant('A');
  await makeTenant('B');
  await makeTenant('C');

  const starterA = await makeUser('starterA');
  capabilityActor = starterA.id;
  await grant(tenants.A, starterA.id, [START, READ, CANCEL]);
  const readerA = await makeUser('readerA');
  await grant(tenants.A, readerA.id, [READ]);
  const cancellerA = await makeUser('cancellerA');
  await grant(tenants.A, cancellerA.id, [CANCEL]);
  const configA = await makeUser('configA');
  await grant(tenants.A, configA.id, [CFG_READ, CFG_MANAGE, CFG_PUBLISH]);
  const ownerA = await makeUser('ownerA');
  await grant(tenants.A, ownerA.id, []);
  const starterB = await makeUser('starterB');
  await grant(tenants.B, starterB.id, [START, READ, CANCEL]);
  const starterC = await makeUser('starterC');
  await grant(tenants.C, starterC.id, [START, READ, CANCEL]);
  const revokedA = await makeUser('revokedA');
  await grant(tenants.A, revokedA.id, [START, READ, CANCEL]);
  const dual = await makeUser('dual');
  await grant(tenants.A, dual.id, [START, READ, CANCEL]);
  await grant(tenants.B, dual.id, [START, READ, CANCEL]);

  for (const key of ['A', 'B', 'C']) await enableCapability(tenants[key]);
}, 240_000);

afterAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  if (admin) await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('admission, ownership and idempotency', () => {
  it('admits an owned published version durably with all logical steps', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    expect(res.status).toBe(202);
    expect(res.body.meta).toMatchObject({ replay: false, stepCount: 7 });
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(execution).toMatchObject({
      tenantId: tenants.A,
      workflowVersionId: workflow.versionId,
      versionDigest: workflow.digest,
      status: 'pending',
      principalKind: 'human_initiated',
      initiatedByUserId: actors.starterA.id,
      triggerIdentity: 'manual',
    });
    const steps = await db.workflowStepExecution.findMany({
      where: { executionId: execution.id },
      orderBy: { stepId: 'asc' },
    });
    expect(steps).toHaveLength(7);
    expect(steps.find((step) => step.stepId === 'entry')?.status).toBe('ready');
    expect(steps.filter((step) => step.status === 'pending')).toHaveLength(6);
    expect(steps.every((step) => step.tenantId === tenants.A)).toBe(true);
  });

  it('is default-off without the capability or the global gate', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    await disableCapability(tenants.A);
    const noCapability = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    expect(noCapability.status).toBe(403);
    expect(noCapability.body).toMatchObject({ code: 'TENANT_CAPABILITY_DISABLED' });
    expect(await db.workflowExecution.count({ where: { definitionId: workflow.definitionId } })).toBe(0);

    await enableCapability(tenants.A);
    env.TENANT_WORKFLOW_EXECUTION_ENABLED = false;
    const noGate = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    expect(noGate.status).toBe(403);
    expect(await db.workflowExecution.count({ where: { definitionId: workflow.definitionId } })).toBe(0);
    env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  });

  it('refuses an owner or configuration-only member without the execution permission', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const owner = await startExecution(actors.ownerA, tenants.A, workflow.definitionId);
    expect(owner.status).toBe(403);
    const configuration = await startExecution(actors.configA, tenants.A, workflow.definitionId);
    expect(configuration.status).toBe(403);
  });

  it('makes a foreign workflow or version unreachable', async () => {
    const a = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const b = await createWorkflow(tenants.B, actors.starterB.id, quoteGraph());
    const foreignWorkflow = await startExecution(actors.starterB, tenants.B, a.definitionId);
    expect(foreignWorkflow.status).toBe(404);
    const foreignVersion = await startExecution(actors.starterA, tenants.A, a.definitionId, { amount: 1 }, {
      versionId: b.versionId,
    });
    expect(foreignVersion.status).toBe(409);
  });

  it('rejects a draft version', async () => {
    const draft = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph(), { publish: false });
    const res = await startExecution(actors.starterA, tenants.A, draft.definitionId, { amount: 1 }, {
      versionId: draft.versionId,
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'WORKFLOW_VERSION_NOT_PUBLISHED' });
  });

  it('pins the admitted version: publishing a newer one does not change an active execution', async () => {
    const v1 = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, v1.definitionId);
    expect(res.status).toBe(202);
    const v2graph = quoteGraph();
    const v2 = await db.workflowVersion.create({
      data: {
        tenantId: tenants.A,
        definitionId: v1.definitionId,
        version: 2,
        status: 'published',
        graph: (validateWorkflowGraph(v2graph) as { graph: unknown }).graph as never,
        inputSchema: INPUT_SCHEMA as never,
        outputSchema: OUTPUT_SCHEMA as never,
        references: {} as never,
        digest: v1.digest,
        createdByUserId: actors.starterA.id,
        publishedAt: new Date(),
        publishedByUserId: actors.starterA.id,
      },
    });
    await db.workflowDefinition.update({
      where: { id: v1.definitionId },
      data: { publishedVersionId: v2.id },
    });
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.workflowVersionId).toBe(v1.versionId);
    expect(execution.versionDigest).toBe(v1.digest);
  });

  it('keeps execution identity immutable physically', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const id = res.body.data.id as string;
    const other = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    for (const statement of [
      db.$executeRaw`UPDATE workflow_executions SET input = '{"amount":1}'::jsonb WHERE id = ${id}::uuid`,
      db.$executeRaw`UPDATE workflow_executions SET initiated_by_user_id = ${actors.readerA.id}::uuid WHERE id = ${id}::uuid`,
      db.$executeRaw`UPDATE workflow_executions SET workflow_version_id = ${other.versionId}::uuid WHERE id = ${id}::uuid`,
      db.$executeRaw`UPDATE workflow_executions SET idempotency_key = 'other' WHERE id = ${id}::uuid`,
    ]) {
      await expect(statement).rejects.toThrow(/identity is immutable/);
    }
  });

  it('replays a compatible request and rejects an incompatible one', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const key = `key-${randomUUID()}`;
    const first = await call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA, tenants.A, {
      input: { amount: 10 },
      idempotencyKey: key,
    });
    expect(first.status).toBe(202);
    const replay = await call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA, tenants.A, {
      input: { amount: 10 },
      idempotencyKey: key,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.meta.replay).toBe(true);

    const conflict = await call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA, tenants.A, {
      input: { amount: 11 },
      idempotencyKey: key,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ code: 'WORKFLOW_IDEMPOTENCY_CONFLICT' });
    expect(await db.workflowExecution.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('does not duplicate an execution under concurrent admission', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const key = `key-${randomUUID()}`;
    const body = { input: { amount: 5 }, idempotencyKey: key };
    const [first, second] = await Promise.all([
      call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA, tenants.A, body),
      call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA, tenants.A, body),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 202]);
    expect(first.body.data.id).toBe(second.body.data.id);
    expect(await db.workflowExecution.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('blocks step types that are not executable in this checkpoint', async () => {
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'ai',
          type: 'ai_execution',
          dependsOn: ['entry'],
          config: {
            agentId: randomUUID(),
            topicId: randomUUID(),
            promptId: randomUUID(),
          },
        },
        { id: 'done', type: 'finish', dependsOn: ['ai'], config: {} },
      ],
    };
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, graph, {
      inputSchema: INPUT_SCHEMA,
      outputSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, { amount: 1 });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'WORKFLOW_STEP_TYPE_BLOCKED' });
    expect(await db.workflowExecution.count({ where: { definitionId: workflow.definitionId } })).toBe(0);
  });

  it('scopes a dual-membership user by the selected tenant', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const asB = await startExecution(actors.dual, tenants.B, workflow.definitionId);
    expect(asB.status).toBe(404);
    const asA = await startExecution(actors.dual, tenants.A, workflow.definitionId);
    expect(asA.status).toBe(202);
    expect(
      (await db.workflowExecution.findUniqueOrThrow({ where: { id: asA.body.data.id } })).tenantId,
    ).toBe(tenants.A);
  });

  it('refuses admission when no durable consumer is available', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    consumerAvailable = false;
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    consumerAvailable = true;
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'EXECUTION_CONSUMER_UNAVAILABLE' });
    expect(await db.workflowExecution.count({ where: { definitionId: workflow.definitionId } })).toBe(0);
  });
});

describe('claim, lease, fencing and checkpoints', () => {
  it('grants an exclusive claim', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const [first, second] = await Promise.all([
      repo.claimNext({ workerId: 'w1', leaseSeconds: 60, runningStepsPerTenant: 5 }),
      repo.claimNext({ workerId: 'w2', leaseSeconds: 60, runningStepsPerTenant: 5 }),
    ]);
    const claims = [first, second].filter((entry) => entry !== null);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.executionId).toBe(res.body.data.id);
    const running = await db.workflowStepAttempt.findMany({
      where: { executionId: res.body.data.id, status: 'running' },
    });
    expect(running).toHaveLength(1);
    await repo.abandonClaim(claims[0]!, 'TEST_CLEANUP');
    await cleanup(res.body.data.id as string);
  });

  it('fences a late writer whose lease was lost', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const claimed = await claim(1);
    await sleep(1100);
    expect(await repo.renewLease(claimed, 60)).toBe(false);
    const confirmed = await executeClaim(claimed);
    expect(confirmed).toMatchObject({ kind: 'fenced', reason: 'lease_expired' });

    const recovered = await repo.recoverExpired();
    expect(recovered).toBeGreaterThanOrEqual(1);
    const step = await db.workflowStepExecution.findUniqueOrThrow({
      where: { id: claimed.stepExecutionId },
    });
    expect(step.status).toBe('ready');
    const attempt = await db.workflowStepAttempt.findUniqueOrThrow({ where: { id: claimed.attemptId } });
    expect(attempt.status).toBe('expired');
    expect((await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } })).status).toBe(
      'running',
    );
  });

  it('rejects an obsolete attempt token after recovery and completes exactly once', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const first = await claim(1);
    await sleep(1100);
    await repo.recoverExpired();
    const second = await claim();
    expect(second.attemptNumber).toBe(2);
    expect(second.attemptToken).not.toBe(first.attemptToken);

    const stale = await executeClaim(first);
    expect(stale).toMatchObject({ kind: 'fenced' });

    const confirmed = await executeClaim(second);
    expect(confirmed).toMatchObject({ kind: 'confirmed' });
    const step = await db.workflowStepExecution.findUniqueOrThrow({ where: { id: first.stepExecutionId } });
    expect(step.status).toBe('succeeded');
    expect(step.attemptCount).toBe(2);
    const succeeded = await db.workflowStepAttempt.count({
      where: { stepExecutionId: first.stepExecutionId, status: 'succeeded' },
    });
    expect(succeeded).toBe(1);
    expect((await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } })).status).toBe(
      'running',
    );
  });

  it('keeps the attempt counter across recovery (budget is never reset)', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const first = await claim(1);
    await sleep(1100);
    await repo.recoverExpired();
    const second = await claim();
    const step = await db.workflowStepExecution.findUniqueOrThrow({ where: { id: first.stepExecutionId } });
    expect(step.attemptCount).toBe(2);
    expect(step.maxAttempts).toBe(5);
    expect(step.failureCount).toBe(0);
    expect((await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } })).maxStepAttempts).toBe(5);
    await repo.abandonClaim(second, 'TEST_CLEANUP');
    await cleanup(res.body.data.id as string);
  });

  it('runs the synthetic quote workflow end to end with a positive branch and a join', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, {
      amount: 500,
      customer: 'ACME',
    });
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ tier: 'priority', joined: true });
    expect(execution.stopReason).toBeNull();
    const steps = await db.workflowStepExecution.findMany({ where: { executionId: execution.id } });
    expect(steps.find((step) => step.stepId === 'priority')?.status).toBe('succeeded');
    expect(steps.find((step) => step.stepId === 'standard')?.status).toBe('skipped');
    expect(
      await db.workflowStepAttempt.count({
        where: { executionId: execution.id, stepExecutionId: steps.find((s) => s.stepId === 'standard')!.id },
      }),
    ).toBe(0);
    const result = await call('get', `${BASE}/executions/${execution.id}/result`, actors.readerA, tenants.A);
    expect(result.status).toBe(200);
    expect(result.body.data.result).toEqual({ tier: 'priority', joined: true });
  });

  it('runs the negative branch with the same join policy', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, { amount: 50 });
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ tier: 'standard', joined: true });
    const steps = await db.workflowStepExecution.findMany({ where: { executionId: execution.id } });
    expect(steps.find((step) => step.stepId === 'priority')?.status).toBe('skipped');
  });

  it('never duplicates successors during recovery', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, { amount: 500 });
    const executionId = res.body.data.id as string;
    const claimed = await claim(1);
    await sleep(1100);
    await repo.recoverExpired();
    await runner.runUntilIdle(50);
    const steps = await db.workflowStepExecution.findMany({ where: { executionId } });
    expect(steps).toHaveLength(7);
    expect(new Set(steps.map((step) => step.stepId)).size).toBe(7);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
    const succeededAttempts = await db.workflowStepAttempt.groupBy({
      by: ['stepExecutionId'],
      where: { executionId, status: 'succeeded' },
      _count: { _all: true },
    });
    expect(succeededAttempts.every((entry) => entry._count._all === 1)).toBe(true);
  });

  it('fails a finish whose authorized output does not exist', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph({ finishPath: 'result.missing' }));
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, { amount: 10 });
    await runner.runUntilIdle(60);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.status).toBe('failed');
    expect(execution.stopReason).toBe('attempt_budget_exhausted');
    const done = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: execution.id, stepId: 'done' },
    });
    expect(done.status).toBe('failed');
    expect(done.blockReason).toBe('WORKFLOW_OUTPUT_MISSING');
  });
});

describe('cancellation, revocation, deadline and fairness', () => {
  it('stops a concurrent cancellation and fences the running attempt', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const claimed = await claim();
    const cancelled = await call(
      'post',
      `${BASE}/executions/${res.body.data.id}/cancel`,
      actors.cancellerA,
      tenants.A,
      { reason: 'operator_stop' },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const late = await executeClaim(claimed);
    expect(late).toMatchObject({ kind: 'fenced', reason: 'execution_terminal' });
    const attempt = await db.workflowStepAttempt.findUniqueOrThrow({ where: { id: claimed.attemptId } });
    expect(attempt.status).toBe('abandoned');
    const replay = await call(
      'post',
      `${BASE}/executions/${res.body.data.id}/cancel`,
      actors.cancellerA,
      tenants.A,
      {},
    );
    expect(replay.status).toBe(200);
    expect(replay.body.meta.changed).toBe(false);
  });

  it('revokes an execution when permission disappears from another connection', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.revokedA.id, quoteGraph());
    const res = await startExecution(actors.revokedA, tenants.A, workflow.definitionId);
    const claimed = await claim();
    // A second, independent connection removes the start grant.
    const other = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await other.$executeRaw`
      DELETE FROM tenant_role_permissions rp
      USING tenant_memberships m, tenant_membership_roles mr, permissions p
      WHERE m.user_id = ${actors.revokedA.id}::uuid AND m.tenant_id = ${tenants.A}::uuid
        AND mr.membership_id = m.id AND rp.tenant_role_id = mr.tenant_role_id
        AND p.id = rp.permission_id AND p.slug = ${START}`;
    await other.$disconnect();

    const confirmed = await executeClaim(claimed);
    expect(confirmed).toMatchObject({ kind: 'revoked' });
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.status).toBe('revoked');
    expect(execution.stopReason).toBe('permission_revoked');
    const step = await db.workflowStepExecution.findUniqueOrThrow({ where: { id: claimed.stepExecutionId } });
    expect(step.status).toBe('cancelled');
  });

  it('fails an execution past its deadline', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId, { amount: 1 }, {
      deadlineSeconds: 1,
    });
    expect(res.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const outcome = await runner.runOnce();
    expect(outcome.kind).toBe('idle');
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(execution.status).toBe('failed');
    expect(execution.stopReason).toBe('deadline_exceeded');
    const steps = await db.workflowStepExecution.findMany({ where: { executionId: execution.id } });
    expect(steps.every((step) => ['blocked', 'succeeded', 'skipped'].includes(step.status))).toBe(true);
  });

  it('serves two tenants in round-robin order (fairness cursor shared)', async () => {
    await quiesce();
    const a = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const b = await createWorkflow(tenants.B, actors.starterB.id, quoteGraph());
    const executionA = await startExecution(actors.starterA, tenants.A, a.definitionId, { amount: 1 });
    const executionB = await startExecution(actors.starterB, tenants.B, b.definitionId, { amount: 1 });
    const first = await claim();
    const second = await claim();
    expect(new Set([first.tenantId, second.tenantId]).size).toBe(2);
    await repo.abandonClaim(first, 'TEST_CLEANUP');
    await repo.abandonClaim(second, 'TEST_CLEANUP');
    await cleanup(executionA.body.data.id as string);
    await cleanup(executionB.body.data.id as string);
  });

  it('does not claim work of a suspended tenant', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.C, actors.starterC.id, quoteGraph());
    const res = await startExecution(actors.starterC, tenants.C, workflow.definitionId, { amount: 1 });
    expect(res.status).toBe(202);
    await db.tenant.update({ where: { id: tenants.C }, data: { status: 'suspended' } });
    expect(
      await repo.claimNext({ workerId: 'w', leaseSeconds: 60, runningStepsPerTenant: 5 }),
    ).toBeNull();
    await db.tenant.update({ where: { id: tenants.C }, data: { status: 'active' } });
    await cleanup(res.body.data.id as string);
  });

  it('enforces execution backpressure without deleting accepted work', async () => {
    await quiesce();
    const limited = new WorkflowExecutionService(db as PrismaService, {
      consumerAvailable: () => true,
      limits: { maxOpenExecutionsPerTenant: 2 },
    });
    const scope = tenantWorkflowExecutionScope(
      {
        kind: 'tenant',
        tenantId: tenants.C,
        userId: actors.starterC.id,
        permissions: [START, READ, CANCEL],
        capabilities: { workflowsExecution: true },
      } as never,
      'start',
    );
    const workflow = await createWorkflow(tenants.C, actors.starterC.id, quoteGraph());
    const first = await limited.start(scope, {
      definitionId: workflow.definitionId,
      input: { amount: 1 },
      idempotencyKey: `bp-1-${randomUUID()}`,
    });
    await limited.start(scope, {
      definitionId: workflow.definitionId,
      input: { amount: 1 },
      idempotencyKey: `bp-2-${randomUUID()}`,
    });
    await expect(
      limited.start(scope, {
        definitionId: workflow.definitionId,
        input: { amount: 1 },
        idempotencyKey: `bp-3-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_EXECUTION_BACKPRESSURE' });
    await limited.cancel(scope, first.execution.id, 'test');
    await expect(
      limited.start(scope, {
        definitionId: workflow.definitionId,
        input: { amount: 1 },
        idempotencyKey: `bp-4-${randomUUID()}`,
      }),
    ).resolves.toBeDefined();
  });

  it('limits concurrent running steps per tenant', async () => {
    await quiesce();
    await makeTenant('E');
    await enableCapability(tenants.E);
    const starterE = await makeUser('starterE');
    await grant(tenants.E, starterE.id, [START, READ, CANCEL]);
    const workflow = await createWorkflow(tenants.E, starterE.id, quoteGraph());
    const firstExecution = await startExecution(starterE, tenants.E, workflow.definitionId, { amount: 1 });
    const secondExecution = await startExecution(starterE, tenants.E, workflow.definitionId, { amount: 1 });
    const first = await repo.claimNext({ workerId: 'w', leaseSeconds: 60, runningStepsPerTenant: 1 });
    expect(first).not.toBeNull();
    const second = await repo.claimNext({ workerId: 'w', leaseSeconds: 60, runningStepsPerTenant: 1 });
    expect(second).toBeNull();
    await repo.abandonClaim(first!, 'TEST_CLEANUP');
    await cleanup(firstExecution.body.data.id as string);
    await cleanup(secondExecution.body.data.id as string);
  });

  it('hides foreign executions, steps and results', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const id = res.body.data.id as string;
    for (const path of [
      `${BASE}/executions/${id}`,
      `${BASE}/executions/${id}/steps`,
      `${BASE}/executions/${id}/result`,
    ]) {
      const foreign = await call('get', path, actors.starterB, tenants.B);
      const missing = await call('get', path.replace(id, randomUUID()), actors.starterB, tenants.B);
      expect(foreign.status).toBe(missing.status);
      expect(foreign.body.code).toBe(missing.body.code);
    }
  });
});

describe('physical integrity', () => {
  it('cannot confirm a succeeded attempt without a step checkpoint', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const claimed = await claim();
    await expect(
      db.$executeRaw`
        UPDATE workflow_step_attempts
        SET status = 'succeeded', finished_at = clock_timestamp()
        WHERE id = ${claimed.attemptId}::uuid`,
    ).rejects.toThrow(/without a persisted step checkpoint/);
    await repo.abandonClaim(claimed, 'TEST_CLEANUP');
  });

  it('cannot mark a step succeeded without a succeeded attempt', async () => {
    await quiesce();
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    await expect(
      db.$executeRaw`
        UPDATE workflow_step_executions
        SET status = 'succeeded', output = '{}'::jsonb, output_hash = repeat('a', 64),
            finished_at = clock_timestamp()
        WHERE execution_id = (
          SELECT id FROM workflow_executions WHERE definition_id = ${workflow.definitionId}::uuid
        ) AND step_id = 'entry'`,
    ).rejects.toThrow(/without a succeeded attempt/);
  });

  it('requires a published version with a matching digest at the physical layer', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph(), { publish: false });
    const insert = (digest: string) =>
      db.$executeRaw`
        INSERT INTO workflow_executions (id, tenant_id, definition_id, workflow_version_id,
          version_digest, initiated_by_user_id, input, request_hash, idempotency_key,
          correlation_id, updated_at)
        VALUES (gen_random_uuid(), ${tenants.A}::uuid, ${workflow.definitionId}::uuid,
          ${workflow.versionId}::uuid, ${digest}, ${actors.starterA.id}::uuid,
          '{"amount":1}'::jsonb, repeat('a', 64), ${`raw-${randomUUID()}`},
          gen_random_uuid(), now())`;
    await expect(insert(workflow.digest)).rejects.toThrow(/requires a published version/);
  });

  it('rejects a cross-tenant attempt physically', async () => {
    const workflow = await createWorkflow(tenants.A, actors.starterA.id, quoteGraph());
    const res = await startExecution(actors.starterA, tenants.A, workflow.definitionId);
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: res.body.data.id },
    });
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_step_attempts (id, tenant_id, execution_id, step_execution_id,
          attempt_number, attempt_token, worker_id, status, lease_expires_at)
        VALUES (gen_random_uuid(), ${tenants.B}::uuid, ${res.body.data.id}::uuid,
          ${step.id}::uuid, 99, gen_random_uuid(), 'w', 'running',
          clock_timestamp() + interval '60 seconds')`,
    ).rejects.toThrow();
  });

  it('keeps execution permissions catalogue-only and grants nothing automatically', async () => {
    const permissions = await db.permission.findMany({
      where: { slug: { in: [START, READ, CANCEL] } },
    });
    expect(permissions).toHaveLength(3);
    for (const permission of permissions) {
      expect(permission).toMatchObject({ module: 'tenant', isSystem: true, isActive: true });
    }
    // A brand new tenant/member with only workspace.read cannot execute.
    await makeTenant('D');
    await enableCapability(tenants.D);
    const ownerD = await makeUser('ownerD');
    await grant(tenants.D, ownerD.id, []);
    const workflow = await createWorkflow(tenants.D, ownerD.id, quoteGraph());
    const denied = await startExecution(ownerD, tenants.D, workflow.definitionId);
    expect(denied.status).toBe(403);
  });
});
