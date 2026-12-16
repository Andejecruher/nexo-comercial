import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { env } from '../../config/env.config';
import { createTenantWorkflowsRouter } from '../../routes/tenant-workflows.routes';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { verifiedTenantMessagingScope } from '../../repositories/messaging-scope';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { tenantWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import {
  validateWorkflowGraph,
  workflowDigest,
} from '../../services/workflows/workflow-graph.validator';
import { WORKFLOW_EVENT_CATALOG } from '../../services/workflows/workflow-event.catalog';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.4 - durable waits, event correlation and authorized resume.
 *
 * Two tenants, a dual-membership actor, several conversations of the same
 * tenant, real PostgreSQL triggers and two independent connections. A wait
 * holds no lease, is consumed exactly once, and only a matching tenant-owned
 * event of the bound conversation can resume it.
 */

const admin = new PrismaClient();
const database = `nexo_workflow_waits_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/workflows';
const START = TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG;
const READ = TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG;
const CANCEL = TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG;
const RESUME = TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG;
const WORKSPACE = 'tenant.workspace.read';

const INPUT_SCHEMA = {
  type: 'object',
  properties: { sourceMessageId: { type: 'string' }, text: { type: 'string' } },
  required: ['sourceMessageId'],
  additionalProperties: false,
};
const WAIT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string', maxLength: 1000 } },
  required: ['text'],
  additionalProperties: false,
};
/** The inbound producer payload also carries the persisted message id. */
const MESSAGE_EVENT_SCHEMA = {
  type: 'object',
  properties: { messageId: { type: 'string', maxLength: 64 }, text: { type: 'string', maxLength: 1000 } },
  required: ['text'],
  additionalProperties: false,
};
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};

let db: PrismaClient;
let databaseUrl: string;
let app: Application;
let tempDir: string;
const backendRoot = path.resolve(__dirname, '../../..');
const childFixture = path.join(__dirname, 'helpers/workflow-wait-child.ts');
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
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

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<void> {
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

interface ResourceContext {
  conversationId: string;
  messageId: string;
  citizenId: string;
}

/** A fresh conversation with one inbound message: no test shares an event scope. */
async function newContext(tenantId: string): Promise<ResourceContext> {
  const citizen = await db.citizen.create({
    data: { tenantId, name: `Citizen ${randomUUID().slice(0, 8)}` },
  });
  const conversation = await db.conversation.create({
    data: { tenantId, citizenId: citizen.id },
  });
  // A complete conversation always has its control row. Without it the control
  // state is unknown and every automated boundary fails closed.
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId },
  });
  const message = await db.message.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      body: 'synthetic inbound message',
      direction: 'inbound',
    },
  });
  return { conversationId: conversation.id, messageId: message.id, citizenId: citizen.id };
}

function waitGraph(options: { eventType?: string; timeoutSeconds?: number; inputSchema?: unknown } = {}) {
  return {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'prepare',
        type: 'transform_data',
        dependsOn: ['entry'],
        config: { operations: [{ op: 'set', target: 'context', value: 'ready' }] },
      },
      {
        id: 'ask',
        type: 'wait_for_event',
        dependsOn: ['prepare'],
        config: {
          eventType: options.eventType ?? 'customer.information_provided',
          timeoutSeconds: options.timeoutSeconds ?? 120,
          inputSchema: options.inputSchema ?? WAIT_SCHEMA,
        },
      },
      {
        id: 'after',
        type: 'transform_data',
        dependsOn: ['ask'],
        config: { operations: [{ op: 'copy', from: 'steps.ask.text', target: 'result.answer' }] },
      },
      {
        id: 'done',
        type: 'finish',
        dependsOn: ['after'],
        config: { outputPath: 'steps.after.result' },
      },
    ],
  };
}

async function createWorkflow(
  tenantId: string,
  creatorUserId: string,
  graph: unknown,
): Promise<{ definitionId: string; versionId: string }> {
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(`invalid fixture graph: ${validation.issues.join(', ')}`);
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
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
      outputSchema: OUTPUT_SCHEMA as never,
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
  return { definitionId: definition.id, versionId: version.id };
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
  context: ResourceContext,
  extraInput: Record<string, unknown> = {},
): Promise<string> {
  const response = await call('post', `${BASE}/${definitionId}/executions`, actor, tenantId, {
    input: { sourceMessageId: context.messageId, ...extraInput },
    idempotencyKey: `key-${randomUUID()}`,
  });
  if (response.status !== 202) {
    throw new Error(`start failed ${response.status}: ${JSON.stringify(response.body)}`);
  }
  return response.body.data.id as string;
}

async function waitOf(executionId: string) {
  const wait = await db.workflowWait.findFirst({
    where: { executionId },
    orderBy: { createdAt: 'desc' },
  });
  if (!wait) throw new Error('expected a wait');
  return wait;
}

async function suspendExecution(executionId: string): Promise<void> {
  await runner.runUntilIdle(50);
  const wait = await db.workflowWait.findFirst({
    where: { executionId, status: 'waiting' },
  });
  if (!wait) throw new Error('expected the execution to suspend on a wait');
}

/** Test-only cleanup: releases open work without asserting runtime behavior. */
async function cleanup(executionId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE workflow_waits SET status = 'cancelled', stop_reason = 'test_cleanup',
      updated_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status = 'waiting'`;
  await db.$executeRaw`
    UPDATE workflow_step_attempts SET status = 'abandoned', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status = 'running'`;
  await db.$executeRaw`
    UPDATE workflow_step_executions SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE execution_id = ${executionId}::uuid AND status IN ('pending', 'ready', 'running', 'waiting')`;
  await db.$executeRaw`
    UPDATE workflow_executions SET status = 'cancelled', finished_at = clock_timestamp()
    WHERE id = ${executionId}::uuid AND status IN ('pending', 'running')`;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface ChildOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Spawns a real independent Node process with its own Prisma connection. */
function spawnWaitChild(options: Record<string, unknown>): {
  child: ChildProcess;
  done: Promise<ChildOutcome>;
} {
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
  child.stdout!.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<ChildOutcome>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

function lastJson<T>(stdout: string): T {
  const line = stdout
    .trim()
    .split('\n')
    .filter((entry) => entry.startsWith('{'))
    .pop();
  if (!line) throw new Error(`no JSON result in: ${stdout}`);
  return JSON.parse(line) as T;
}

/** Waits until an independent backend is blocked on the execution row. */
async function waitForBlockedConsumer(timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const [row] = await db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND pid <> pg_backend_pid()
        AND query ILIKE '%workflow_executions%'`;
    if (Number(row!.count) > 0) return;
    await sleep(25);
  }
  throw new Error('the child never blocked on the execution row');
}

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), 'nexo-workflow-waits-'));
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
        execution: { consumerAvailable: () => true, executionEnabled: () => true },
      }),
    );
  });

  await makeTenant('A');
  await makeTenant('B');
  const starterA = await makeUser('starterA');
  capabilityActor = starterA.id;
  await grant(tenants.A!, starterA.id, [START, READ, CANCEL, RESUME]);
  await grant(tenants.A!, (await makeUser('resumerA')).id, [RESUME]);
  await grant(tenants.A!, (await makeUser('readerA')).id, [READ]);
  const starterB = await makeUser('starterB');
  await grant(tenants.B!, starterB.id, [START, READ, CANCEL, RESUME]);
  await grant(tenants.B!, (await makeUser('resumerB')).id, [RESUME]);
  await enableCapability(tenants.A!);
  await enableCapability(tenants.B!);
}, 300_000);

afterAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('durable suspension', () => {
  it('suspends on a wait, releases the attempt and keeps no running slot', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);

    await suspendExecution(executionId);

    const wait = await waitOf(executionId);
    expect(wait.status).toBe('waiting');
    expect(wait.resourceId).toBe(context.conversationId);
    expect(wait.eventType).toBe('customer.information_provided');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'ask' },
    });
    expect(step.status).toBe('waiting');
    const runningAttempts = await db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM workflow_step_attempts
      WHERE execution_id = ${executionId}::uuid AND status = 'running'`;
    expect(Number(runningAttempts[0]!.count)).toBe(0);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(['pending', 'running']).toContain(execution.status);
    await cleanup(executionId);
  });

  it('registers exactly one active wait per logical step (physical index)', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await expect(
      db.workflowWait.create({
        data: {
          tenantId: wait.tenantId,
          executionId: wait.executionId,
          stepExecutionId: wait.stepExecutionId,
          stepId: wait.stepId,
          eventType: wait.eventType,
          resourceKind: wait.resourceKind,
          resourceId: wait.resourceId,
          correlationKey: 'b'.repeat(64),
          expectedSchema: wait.expectedSchema as never,
          notBeforeAt: wait.notBeforeAt,
          expiresAt: wait.expiresAt,
        },
      }),
    ).rejects.toBeDefined();
    await cleanup(executionId);
  });
});

describe('event correlation', () => {
  it('consumes a matching event and reaches the finish checkpoint', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);

    const recorded = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'documento 123' },
    });
    expect(recorded.kind).toBe('recorded');
    expect(await repo.matchPendingEvents()).toBe(1);

    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ answer: 'documento 123' });
    const wait = await waitOf(executionId);
    expect(wait.status).toBe('consumed');
  });

  it('never consumes an event of another conversation of the same tenant', async () => {
    const context = await newContext(tenants.A!);
    const other = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);

    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: other.conversationId,
      payload: { text: 'wrong conversation' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await waitOf(executionId)).status).toBe('waiting');
    await cleanup(executionId);
  });

  it('rejects an event whose resource is not owned by the tenant', async () => {
    const contextA = await newContext(tenants.A!);
    const contextB = await newContext(tenants.B!);
    const outcome = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: contextB.conversationId,
      payload: { text: 'foreign' },
    });
    expect(outcome.kind).toBe('invalid');
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_event_inbox
          (id, tenant_id, event_type, resource_kind, resource_id, producer,
           occurred_at, payload, payload_hash, status)
        VALUES
          (gen_random_uuid(), ${tenants.A!}::uuid, 'customer.information_provided',
           'conversation', ${contextB.conversationId}::uuid, 'manual_resume',
           clock_timestamp(), '{"text":"foreign"}'::jsonb, ${'c'.repeat(64)}, 'pending')`,
    ).rejects.toBeDefined();
    expect(contextA.conversationId).not.toBe(contextB.conversationId);
  });

  it('records an event before the wait commits and consumes it afterwards', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    // Entry and prepare only: `ask` is ready but not suspended yet.
    await runner.runOnce();
    await runner.runOnce();
    const claimed = await repo.claimNext({
      workerId: 'racer',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    expect(claimed?.stepLogicalId).toBe('ask');

    const recorded = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'early event' },
    });
    expect(recorded.kind).toBe('recorded');

    const suspended = await repo.suspendOnWait(claimed!, {
      eventType: 'customer.information_provided',
      timeoutSeconds: 120,
      expectedSchema: WAIT_SCHEMA,
    });
    expect(suspended.kind).toBe('suspended');
    expect(await repo.matchPendingEvents()).toBe(1);
    expect((await waitOf(executionId)).status).toBe('consumed');
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
  });

  it('never consumes a historical event that predates the first claim', async () => {
    const context = await newContext(tenants.A!);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'historical' },
      occurredAt: new Date('2000-01-01T00:00:00Z'),
    });
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await waitOf(executionId)).status).toBe('waiting');
    await cleanup(executionId);
  });

  it('is idempotent for a compatible replay and rejects an incompatible one', async () => {
    const context = await newContext(tenants.A!);
    const first = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'same' },
      externalEventId: 'provider-1',
    });
    const replay = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'same' },
      externalEventId: 'provider-1',
    });
    expect(first.kind).toBe('recorded');
    expect(replay).toMatchObject({ kind: 'replayed', eventId: (first as { eventId: string }).eventId });
    const incompatible = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'different' },
      externalEventId: 'provider-1',
    });
    expect(incompatible.kind).toBe('incompatible');
  });

  it('does not fan out one event to two waits of the same resource', async () => {
    const shared = await newContext(tenants.A!);
    // A second inbound message in the SAME conversation: two executions can
    // legitimately wait on the same resource.
    const secondMessage = await db.message.create({
      data: {
        tenantId: tenants.A!,
        conversationId: shared.conversationId,
        body: 'second synthetic inbound',
        direction: 'inbound',
      },
    });
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const otherWorkflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const firstExecution = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, shared);
    const otherExecution = await startExecution(actors.starterA!, tenants.A!, otherWorkflow.definitionId, {
      ...shared,
      messageId: secondMessage.id,
    });
    await suspendExecution(firstExecution);
    await suspendExecution(otherExecution);

    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: shared.conversationId,
      payload: { text: 'one' },
    });
    expect(await repo.matchPendingEvents()).toBe(1);
    const statuses = [
      (await waitOf(firstExecution)).status,
      (await waitOf(otherExecution)).status,
    ].sort();
    expect(statuses).toEqual(['consumed', 'waiting']);
    await cleanup(firstExecution);
    await cleanup(otherExecution);
  });

  it('records a late event but never revives an expired wait', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph({ timeoutSeconds: 1 }));
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    await sleep(1100);
    expect(await repo.expireWaits()).toBe(1);
    const wait = await waitOf(executionId);
    expect(wait.status).toBe('expired');
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('failed');
    expect(execution.stopReason).toBe('wait_expired');

    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'too late' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await waitOf(executionId)).status).toBe('expired');
  });

  it('preserves the execution deadline and the retry budget across a resume', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const before = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    const stepBefore = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'ask' },
    });
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'ok' },
    });
    await repo.matchPendingEvents();
    const after = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    const stepAfter = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'ask' },
    });
    expect(after.deadlineAt?.toISOString()).toBe(before.deadlineAt?.toISOString());
    expect(stepAfter.failureCount).toBe(stepBefore.failureCount);
    expect(stepAfter.attemptCount).toBe(stepBefore.attemptCount);
    const prepare = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'prepare' },
    });
    expect(prepare.attemptCount).toBe(1);
    await runner.runUntilIdle(50);
  });
});

describe('authorized manual resume', () => {
  it('resumes once and treats a compatible replay as idempotent', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const body = {
      payload: { text: 'manual info' },
      idempotencyKey: `resume-${randomUUID()}`,
    };
    const path = `${BASE}/executions/${executionId}/waits/${wait.id}/resume`;
    const first = await call('post', path, actors.resumerA!, tenants.A!, body);
    expect(first.status).toBe(202);
    const replay = await call('post', path, actors.resumerA!, tenants.A!, body);
    expect(replay.status).toBe(200);
    expect(replay.body.meta.replay).toBe(true);
    expect((await waitOf(executionId)).status).toBe('consumed');
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
  });

  it('rejects an incompatible replay of the same idempotency key', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const path = `${BASE}/executions/${executionId}/waits/${wait.id}/resume`;
    const key = `resume-${randomUUID()}`;
    expect((await call('post', path, actors.resumerA!, tenants.A!, { payload: { text: 'a' }, idempotencyKey: key })).status).toBe(202);
    const conflict = await call('post', path, actors.resumerA!, tenants.A!, {
      payload: { text: 'b' },
      idempotencyKey: key,
    });
    expect(conflict.status).toBe(409);
    await runner.runUntilIdle(50);
  });

  it('rejects an invalid payload without consuming the wait', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const response = await call(
      'post',
      `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
      actors.resumerA!,
      tenants.A!,
      { payload: { text: 123 }, idempotencyKey: `resume-${randomUUID()}` },
    );
    expect(response.status).toBe(422);
    expect((await waitOf(executionId)).status).toBe('waiting');
    await cleanup(executionId);
  });

  it('denies an actor without the resume permission', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const response = await call(
      'post',
      `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
      actors.readerA!,
      tenants.A!,
      { payload: { text: 'x' }, idempotencyKey: `resume-${randomUUID()}` },
    );
    expect(response.status).toBe(403);
    expect((await waitOf(executionId)).status).toBe('waiting');
    await cleanup(executionId);
  });

  it('never transfers authority: a revoked original principal blocks resume', async () => {
    const tenantId = tenants.B!;
    const context = await newContext(tenantId);
    const workflow = await createWorkflow(tenantId, actors.starterB!.id, waitGraph());
    const executionId = await startExecution(actors.starterB!, tenantId, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await db.tenantMembership.updateMany({
      where: { tenantId, userId: actors.starterB!.id },
      data: { status: 'suspended' },
    });
    try {
      // The resuming actor is authorized; the ORIGINAL principal is not.
      const response = await call(
        'post',
        `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
        actors.resumerB!,
        tenantId,
        { payload: { text: 'x' }, idempotencyKey: `resume-${randomUUID()}` },
      );
      expect(response.status).toBe(403);
      expect(response.body.error?.code ?? response.body.code).toBe('WORKFLOW_WAIT_AUTHORITY_REVOKED');
      expect((await waitOf(executionId)).status).toBe('revoked');
      const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
      expect(execution.status).toBe('revoked');
    } finally {
      await db.tenantMembership.updateMany({
        where: { tenantId, userId: actors.starterB!.id },
        data: { status: 'active' },
      });
    }
  });

  it('returns an opaque 404 for a foreign execution wait', async () => {
    const context = await newContext(tenants.B!);
    const workflow = await createWorkflow(tenants.B!, actors.starterB!.id, waitGraph());
    const executionId = await startExecution(actors.starterB!, tenants.B!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const response = await call(
      'post',
      `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
      actors.resumerA!,
      tenants.A!,
      { payload: { text: 'x' }, idempotencyKey: `resume-${randomUUID()}` },
    );
    expect(response.status).toBe(404);
    await cleanup(executionId);
  });

  it('exposes an allowlisted wait DTO without secrets', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const response = await call(
      'get',
      `${BASE}/executions/${executionId}/waits`,
      actors.readerA!,
      tenants.A!,
    );
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(Object.keys(response.body.data[0]).sort()).toEqual(
      ['consumedAt', 'createdAt', 'eventType', 'expiresAt', 'id', 'status', 'stepId'].sort(),
    );
    const serialized = JSON.stringify(response.body.data[0]);
    expect(serialized).not.toMatch(/correlation/i);
    expect(serialized).not.toMatch(context.conversationId);
    expect(serialized).not.toMatch(/payload/i);
    await cleanup(executionId);
  });
});

describe('expiration, cancellation and revocation', () => {
  it('cancels an active wait and refuses a later event', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const response = await call(
      'post',
      `${BASE}/executions/${executionId}/cancel`,
      actors.starterA!,
      tenants.A!,
      { reason: 'user_cancel' },
    );
    expect(response.status).toBe(200);
    expect((await waitOf(executionId)).status).toBe('cancelled');
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'after cancel' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);
  });

  it('revokes a wait when authority disappears during matching', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    await db.tenantCapability.deleteMany({
      where: { tenantId: tenants.A!, capability: 'workflows_execution' },
    });
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'no authority' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);
    const wait = await waitOf(executionId);
    expect(wait.status).toBe('revoked');
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('revoked');
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { tenantId: tenants.A!, resourceId: context.conversationId },
    });
    expect(event.status).toBe('pending');
    await enableCapability(tenants.A!);
  });

  it('refuses consumption when the operational gate is off', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'gate off' },
    });
    const outcome = await repo.consumeWait(wait.id, { gateEnabled: false });
    expect(outcome.kind).toBe('revoked');
    expect((await waitOf(executionId)).status).toBe('revoked');
    await cleanup(executionId);
  });

  it('has exactly one winner between cancellation and event consumption', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'race' },
    });
    const scope = tenantWorkflowExecutionScope(
      {
        kind: 'tenant',
        tenantId: tenants.A!,
        userId: actors.starterA!.id,
        permissions: [START, READ, CANCEL],
        capabilities: { workflowsExecution: true },
      } as never,
      'cancel',
    );
    await Promise.all([
      repo.cancel(scope, executionId, 'race_cancel'),
      repo.matchPendingEvents(),
    ]);
    const finalWait = await waitOf(executionId);
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { tenantId: tenants.A!, resourceId: context.conversationId },
    });
    // Cancellation may win (wait cancelled, event pending) or consumption may
    // have committed first (wait consumed); it can never be both.
    expect(finalWait.status).not.toBe('waiting');
    if (finalWait.status === 'cancelled') expect(event.status).toBe('pending');
    if (finalWait.status === 'consumed') expect(event.status).toBe('consumed');
    await cleanup(executionId);
  });
});

describe('closed catalogue and physical ownership', () => {
  it('admits the inbound event as a wait candidate but never as a manual trigger', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(
      tenants.A!,
      actors.starterA!.id,
      waitGraph({ eventType: 'conversation.message_received' }),
    );
    const response = await call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA!, tenants.A!, {
      input: { sourceMessageId: context.messageId },
      idempotencyKey: `key-${randomUUID()}`,
    });
    // Phase 2.8E.1: the event is admissible for waits admitted by the original
    // principal. It is not a trigger: the execution starts only from the
    // authenticated manual start above.
    expect(response.status).toBe(202);
    const executionId = response.body.data.id as string;

    const executionsBefore = await db.workflowExecution.count({ where: { tenantId: tenants.A! } });
    const recorded = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'conversation.message_received',
      resourceId: context.conversationId,
      payload: { messageId: 'm-1' },
    });
    expect(recorded.kind).toBe('recorded');
    expect(await db.workflowExecution.count({ where: { tenantId: tenants.A! } })).toBe(
      executionsBefore,
    );

    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const manual = await call(
      'post',
      `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
      actors.resumerA!,
      tenants.A!,
      { payload: { text: 'manual' }, idempotencyKey: `resume-${randomUUID()}` },
    );
    expect(manual.status).toBe(403);
    expect(manual.body.error?.code ?? manual.body.code).toBe('WORKFLOW_WAIT_MANUAL_RESUME_DENIED');
    await cleanup(executionId);
  });

  it('requires the source message binding for a wait workflow', async () => {
    const context = await newContext(tenants.A!);
    void context;
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const response = await call('post', `${BASE}/${workflow.definitionId}/executions`, actors.starterA!, tenants.A!, {
      input: {},
      idempotencyKey: `key-${randomUUID()}`,
    });
    expect(response.status).toBe(422);
    expect(response.body.error?.code ?? response.body.code).toBe('WORKFLOW_WAIT_RESOURCE_REQUIRED');
  });

  it('keeps the database catalogue in sync with the closed TypeScript catalogue', async () => {
    const rows = await db.workflowEventCatalog.findMany({ orderBy: { eventType: 'asc' } });
    expect(rows.map((row) => row.eventType).sort()).toEqual(
      WORKFLOW_EVENT_CATALOG.map((entry) => entry.eventType).sort(),
    );
    for (const entry of WORKFLOW_EVENT_CATALOG) {
      const row = rows.find((candidate) => candidate.eventType === entry.eventType)!;
      expect(row.status).toBe(entry.status);
      expect(row.manualResume).toBe(entry.manualResume);
      expect(row.resourceKind).toBe(entry.resourceKind);
    }
  });

  it('refuses a wait for a foreign execution or a non-wait step', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    const prepare = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'prepare' },
    });
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_waits
          (id, tenant_id, execution_id, step_execution_id, step_id, event_type,
           resource_kind, resource_id, correlation_key, expected_schema,
           not_before_at, expires_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenants.B!}::uuid, ${executionId}::uuid,
           ${wait.stepExecutionId}::uuid, 'ask', 'customer.information_provided',
           'conversation', ${context.conversationId}::uuid, ${'d'.repeat(64)},
           '{}'::jsonb, clock_timestamp(), clock_timestamp() + interval '5 minutes',
           clock_timestamp())`,
    ).rejects.toBeDefined();
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_waits
          (id, tenant_id, execution_id, step_execution_id, step_id, event_type,
           resource_kind, resource_id, correlation_key, expected_schema,
           not_before_at, expires_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenants.A!}::uuid, ${executionId}::uuid,
           ${prepare.id}::uuid, 'prepare', 'customer.information_provided',
           'conversation', ${context.conversationId}::uuid, ${'e'.repeat(64)},
           '{}'::jsonb, clock_timestamp(), clock_timestamp() + interval '5 minutes',
           clock_timestamp())`,
    ).rejects.toBeDefined();
    await cleanup(executionId);
  });

  it('refuses a wait whose resource is not the execution conversation', async () => {
    const context = await newContext(tenants.A!);
    const other = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_waits
          (id, tenant_id, execution_id, step_execution_id, step_id, event_type,
           resource_kind, resource_id, correlation_key, expected_schema,
           not_before_at, expires_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenants.A!}::uuid, ${executionId}::uuid,
           ${wait.stepExecutionId}::uuid, 'ask', 'customer.information_provided',
           'conversation', ${other.conversationId}::uuid, ${'f'.repeat(64)},
           '{}'::jsonb, clock_timestamp(), clock_timestamp() + interval '5 minutes',
           clock_timestamp())`,
    ).rejects.toBeDefined();
    await cleanup(executionId);
  });

  it('never reactivates a terminal wait through direct SQL', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    await db.$executeRaw`
      UPDATE workflow_waits SET status = 'expired', stop_reason = 'test',
        updated_at = clock_timestamp()
      WHERE id = ${wait.id}::uuid`;
    await expect(
      db.$executeRaw`UPDATE workflow_waits SET status = 'waiting' WHERE id = ${wait.id}::uuid`,
    ).rejects.toBeDefined();
    await cleanup(executionId);
  });
});

describe('multiprocess consumption and crash recovery', () => {
  it('two independent consumers consume one event exactly once', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'both' },
    });

    const goFile = path.join(tempDir, `go-${randomUUID()}`);
    const first = spawnWaitChild({ mode: 'match', goFile });
    const second = spawnWaitChild({ mode: 'match', goFile });
    writeFileSync(goFile, 'go');
    const outcomes = await Promise.all([first.done, second.done]);
    const consumed = outcomes.map((outcome) => lastJson<{ consumed: number }>(outcome.stdout).consumed);
    expect(consumed.reduce((total, value) => total + value, 0)).toBe(1);

    const wait = await waitOf(executionId);
    expect(wait.status).toBe('consumed');
    const events = await db.workflowEventInbox.findMany({
      where: { tenantId: tenants.A!, resourceId: context.conversationId },
    });
    expect(events.filter((event) => event.status === 'consumed')).toHaveLength(1);
    await runner.runUntilIdle(50);
  }, 120_000);

  it('a consumer killed while blocked leaves no partial consumption', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const event = await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'crash' },
    });
    expect(event.kind).toBe('recorded');
    const eventId = (event as { eventId: string }).eventId;

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Hold the execution row so the child blocks after opening its
    // consumption transaction. The lock is released only after it is dead.
    const holding = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM workflow_executions WHERE id = ${executionId}::uuid FOR UPDATE`;
        await gate;
      },
      { timeout: 60_000 },
    );

    const { child, done } = spawnWaitChild({ mode: 'match' });
    await waitForBlockedConsumer();
    child.kill('SIGKILL');
    const outcome = await done;
    expect(outcome.signal).toBe('SIGKILL');
    expect(outcome.stdout).not.toContain('consumed');

    release();
    await holding;

    // The killed transaction rolled back: the event and the wait are intact.
    expect((await waitOf(executionId)).status).toBe('waiting');
    expect(
      (await db.workflowEventInbox.findUniqueOrThrow({ where: { id: eventId } })).status,
    ).toBe('pending');

    // A surviving consumer commits the single checkpoint.
    expect(await repo.matchPendingEvents()).toBe(1);
    expect((await waitOf(executionId)).status).toBe('consumed');
    await runner.runUntilIdle(50);
  }, 120_000);

  it('a consumer started after the commit creates no second checkpoint', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'once' },
    });
    const first = spawnWaitChild({ mode: 'match' });
    const firstOutcome = await first.done;
    expect(lastJson<{ consumed: number }>(firstOutcome.stdout).consumed).toBe(1);
    const second = spawnWaitChild({ mode: 'match' });
    const secondOutcome = await second.done;
    expect(lastJson<{ consumed: number }>(secondOutcome.stdout).consumed).toBe(0);
    expect((await waitOf(executionId)).status).toBe('consumed');
    await runner.runUntilIdle(50);
  }, 120_000);
});

describe('reference quotation workflow with a conditional wait', () => {
  function referenceGraph() {
    return {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'decide',
          type: 'condition',
          dependsOn: ['entry'],
          config: {
            when: { exists: { path: 'input.text' } },
            onTrue: 'complete',
            onFalse: 'ask',
          },
        },
        {
          id: 'complete',
          type: 'transform_data',
          dependsOn: ['decide'],
          config: { operations: [{ op: 'copy', from: 'input.text', target: 'result.answer' }] },
        },
        {
          id: 'ask',
          type: 'wait_for_event',
          dependsOn: ['decide'],
          config: {
            eventType: 'customer.information_provided',
            timeoutSeconds: 120,
            inputSchema: WAIT_SCHEMA,
          },
        },
        {
          id: 'merge',
          type: 'transform_data',
          dependsOn: ['complete', 'ask'],
          config: {
            operations: [
              { op: 'copy', from: 'steps.complete.result.answer', target: 'result.answer' },
              { op: 'copy', from: 'steps.ask.text', target: 'result.answer' },
            ],
          },
        },
        { id: 'done', type: 'finish', dependsOn: ['merge'], config: { outputPath: 'steps.merge.result' } },
      ],
    };
  }

  it('finishes without a wait when the information is complete', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, referenceGraph());
    const executionId = await startExecution(
      actors.starterA!,
      tenants.A!,
      workflow.definitionId,
      context,
      { text: 'complete information' },
    );
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ answer: 'complete information' });
    expect(await db.workflowWait.count({ where: { executionId } })).toBe(0);
  });

  it('waits for the missing information and resumes exactly once', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, referenceGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);
    const wait = await waitOf(executionId);
    expect(wait.stepId).toBe('ask');

    // A later message of another conversation is not the missing information.
    const other = await newContext(tenants.A!);
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: other.conversationId,
      payload: { text: 'other conversation' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);

    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'missing information' },
    });
    expect(await repo.matchPendingEvents()).toBe(1);
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ answer: 'missing information' });

    // A duplicate event after the checkpoint is a no-op.
    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'duplicate' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);
    const finalWait = await waitOf(executionId);
    expect(finalWait.status).toBe('consumed');
  });
});

describe('uncertain outcomes are never reactivated by an event', () => {
  it('leaves an uncertain step and its blocked execution untouched', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(actors.starterA!, tenants.A!, workflow.definitionId, context);
    await suspendExecution(executionId);

    // Persist the same terminal shape an unverifiable effect commits.
    await db.$executeRaw`
      UPDATE workflow_step_executions
      SET status = 'uncertain', block_reason = 'AI_RUN_UNCERTAIN',
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid AND step_id = 'ask'`;
    await db.$executeRaw`
      UPDATE workflow_executions
      SET status = 'blocked', stop_reason = 'effect_uncertain',
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = ${executionId}::uuid`;

    await repo.recordEvent({
      tenantId: tenants.A!,
      eventType: 'customer.information_provided',
      resourceId: context.conversationId,
      payload: { text: 'reconcile me' },
    });
    expect(await repo.matchPendingEvents()).toBe(0);

    const wait = await waitOf(executionId);
    expect(wait.status).not.toBe('consumed');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId, stepId: 'ask' },
    });
    expect(step.status).toBe('uncertain');
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('blocked');
    expect(execution.stopReason).toBe('effect_uncertain');
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { tenantId: tenants.A!, resourceId: context.conversationId },
    });
    expect(event.status).toBe('pending');
    await cleanup(executionId);
  });
});

/**
 * Phase 2.8E.2 - human control owns the conversation until an explicit,
 * authorized return of control. These cases use the same real PostgreSQL,
 * scopes and HTTP boundary as the rest of the suite.
 */
describe('human control handover (2.8E.2)', () => {
  function controlRepo(tenantId: string, notifier?: RealtimeNotifier): ConversationRepository {
    return new ConversationRepository(
      db as PrismaService,
      verifiedTenantMessagingScope(tenantId, 'handover-test', 'write'),
      notifier,
    );
  }

  async function setHumanControl(conversationId: string): Promise<void> {
    await db.conversation.update({
      where: { id: conversationId },
      data: { attendanceMode: 'human', botEnabled: false },
    });
    await db.conversationMeta.update({
      where: { conversationId },
      data: { flowState: 'HUMAN_FLOW', handoverAt: new Date() },
    });
  }

  async function recordInboundEvent(
    context: ResourceContext,
    tenantId: string,
    text = 'received during human attention',
  ) {
    const payload = { messageId: context.messageId, text };
    const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return db.workflowEventInbox.create({
      data: {
        tenantId,
        eventType: 'conversation.message_received',
        resourceKind: 'conversation',
        resourceId: context.conversationId,
        producer: 'inbound_provider',
        occurredAt: now,
        externalEventId: `wamid-${randomUUID()}`,
        payload,
        payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      },
    });
  }

  it('contains an inbound event while a human owns the conversation', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(
      tenants.A!,
      actors.starterA!.id,
      waitGraph({ eventType: 'conversation.message_received', inputSchema: MESSAGE_EVENT_SCHEMA }),
    );
    const executionId = await startExecution(
      actors.starterA!,
      tenants.A!,
      workflow.definitionId,
      context,
    );
    await suspendExecution(executionId);
    await setHumanControl(context.conversationId);
    const event = await recordInboundEvent(context, tenants.A!);

    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await waitOf(executionId)).status).toBe('waiting');
    expect(
      (await db.workflowEventInbox.findUniqueOrThrow({ where: { id: event.id } })).status,
    ).toBe('pending');
    await cleanup(executionId);
  });

  it('contains an authorized manual resume while a human owns the conversation', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(tenants.A!, actors.starterA!.id, waitGraph());
    const executionId = await startExecution(
      actors.starterA!,
      tenants.A!,
      workflow.definitionId,
      context,
    );
    await suspendExecution(executionId);
    await setHumanControl(context.conversationId);
    const wait = await waitOf(executionId);

    const response = await call(
      'post',
      `${BASE}/executions/${executionId}/waits/${wait.id}/resume`,
      actors.resumerA!,
      tenants.A!,
      { payload: { text: 'manual info' }, idempotencyKey: `resume-${randomUUID()}` },
    );
    expect(response.status).toBe(423);
    expect(response.body.code).toBe('WORKFLOW_HUMAN_CONTROL_ACTIVE');
    expect((await waitOf(executionId)).status).toBe('waiting');
    expect(
      await db.workflowEventInbox.count({
        where: { tenantId: tenants.A!, resourceId: context.conversationId },
      }),
    ).toBe(0);
    await cleanup(executionId);
  });

  it('returns control explicitly, parks old events and never replays them', async () => {
    const context = await newContext(tenants.A!);
    const workflow = await createWorkflow(
      tenants.A!,
      actors.starterA!.id,
      waitGraph({ eventType: 'conversation.message_received', inputSchema: MESSAGE_EVENT_SCHEMA }),
    );
    const executionId = await startExecution(
      actors.starterA!,
      tenants.A!,
      workflow.definitionId,
      context,
    );
    await suspendExecution(executionId);
    await setHumanControl(context.conversationId);
    const oldEvent = await recordInboundEvent(context, tenants.A!);

    const notifier = new RealtimeNotifier(undefined, true);
    const outcome = await controlRepo(tenants.A!, notifier).returnControlToAutomation({
      conversationId: context.conversationId,
      actorUserId: actors.resumerA!.id,
      reason: 'operator returned the conversation',
    });
    expect(outcome).toMatchObject({ changed: true, currentState: 'automated' });

    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: context.conversationId },
    });
    expect(conversation.attendanceMode).toBe('bot');
    expect(conversation.botEnabled).toBe(true);
    expect(conversation.assignedUserId).toBeNull();
    const meta = await db.conversationMeta.findUniqueOrThrow({
      where: { conversationId: context.conversationId },
    });
    expect(meta.flowState).toBe('BOT_FLOW');
    expect(meta.handoverAt).toBeNull();

    const parked = await db.workflowEventInbox.findUniqueOrThrow({ where: { id: oldEvent.id } });
    expect(parked.status).toBe('rejected');
    expect(parked.rejectionReason).toBe('human_control_returned');
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await waitOf(executionId)).status).toBe('waiting');

    await recordInboundEvent(context, tenants.A!, 'a new message after return');
    expect(await repo.matchPendingEvents()).toBe(1);
    expect((await waitOf(executionId)).status).toBe('consumed');
    await runner.runUntilIdle(50);
    expect(
      (await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } })).status,
    ).toBe('succeeded');
    expect(await db.aiRun.count({ where: { conversationId: context.conversationId } })).toBe(0);
    expect(
      await db.auditLog.count({
        where: { action: 'conversation.control_returned', targetId: context.conversationId },
      }),
    ).toBe(1);
    expect(
      await db.realtimeOutboxEvent.count({
        where: { conversationId: context.conversationId, eventType: 'conversation.handover' },
      }),
    ).toBe(1);
  });

  it('serializes concurrent returns: one transition, one audit and one event', async () => {
    const context = await newContext(tenants.A!);
    await setHumanControl(context.conversationId);
    const notifier = new RealtimeNotifier(undefined, true);
    const repoOne = controlRepo(tenants.A!, notifier);
    const repoTwo = controlRepo(tenants.A!, notifier);

    const results = await Promise.all([
      repoOne.returnControlToAutomation({
        conversationId: context.conversationId,
        actorUserId: actors.resumerA!.id,
      }),
      repoTwo.returnControlToAutomation({
        conversationId: context.conversationId,
        actorUserId: actors.resumerA!.id,
      }),
    ]);
    expect(results.filter((entry) => entry.changed)).toHaveLength(1);
    expect(
      await db.auditLog.count({
        where: { action: 'conversation.control_returned', targetId: context.conversationId },
      }),
    ).toBe(1);
    expect(
      await db.realtimeOutboxEvent.count({
        where: { conversationId: context.conversationId, eventType: 'conversation.handover' },
      }),
    ).toBe(1);
    const replay = await repoOne.returnControlToAutomation({
      conversationId: context.conversationId,
      actorUserId: actors.resumerA!.id,
    });
    expect(replay.changed).toBe(false);
  });

  it('fails closed for a foreign tenant, a closed conversation and an inconsistent state', async () => {
    const context = await newContext(tenants.A!);
    await setHumanControl(context.conversationId);

    await expect(
      controlRepo(tenants.B!).returnControlToAutomation({
        conversationId: context.conversationId,
        actorUserId: actors.resumerB!.id,
      }),
    ).rejects.toMatchObject({ code: 'CONVERSATION_NOT_FOUND' });

    await db.conversation.update({
      where: { id: context.conversationId },
      data: { status: 'closed' },
    });
    await expect(
      controlRepo(tenants.A!).returnControlToAutomation({
        conversationId: context.conversationId,
        actorUserId: actors.resumerA!.id,
      }),
    ).rejects.toMatchObject({ code: 'CONVERSATION_CLOSED' });

    await db.conversation.update({
      where: { id: context.conversationId },
      data: { status: 'open', attendanceMode: 'bot', botEnabled: true },
    });
    await db.conversationMeta.update({
      where: { conversationId: context.conversationId },
      data: { flowState: 'HUMAN_FLOW', handoverAt: null },
    });
    const before = await db.conversation.findUniqueOrThrow({
      where: { id: context.conversationId },
    });
    await expect(
      controlRepo(tenants.A!).returnControlToAutomation({
        conversationId: context.conversationId,
        actorUserId: actors.resumerA!.id,
      }),
    ).rejects.toMatchObject({ code: 'CONVERSATION_CONTROL_INCONSISTENT' });
    expect(
      await db.conversation.findUniqueOrThrow({ where: { id: context.conversationId } }),
    ).toMatchObject({ attendanceMode: before.attendanceMode, botEnabled: before.botEnabled });
  });

  it('serializes concurrent assignment: exactly one active assignment remains', async () => {
    const context = await newContext(tenants.A!);
    const userA = actors.resumerA!.id;
    const userB = actors.starterA!.id;
    const repoOne = controlRepo(tenants.A!);
    const repoTwo = controlRepo(tenants.A!);

    await Promise.all([
      repoOne.applyAssignment({ conversationId: context.conversationId, userId: userA }),
      repoTwo.applyAssignment({ conversationId: context.conversationId, userId: userB }),
    ]);

    const active = await db.assignment.findMany({
      where: { conversationId: context.conversationId, isActive: true },
      select: { userId: true },
    });
    expect(active).toHaveLength(1);
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: context.conversationId },
    });
    expect(conversation.assignedUserId).toBe(active[0]!.userId);
    expect(conversation.attendanceMode).toBe('human');
    expect(conversation.botEnabled).toBe(false);
  });
});
