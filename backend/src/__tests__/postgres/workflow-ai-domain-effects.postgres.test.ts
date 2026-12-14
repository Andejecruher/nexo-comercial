import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../../config/env.config';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import type { AIProvider } from '../../ai/core/types';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { AiExecutionWorker } from '../../services/ai/ai-execution-worker';
import { WorkflowAiChildCompletion } from '../../services/workflows/workflow-ai-child.completion';
import { WorkflowEffectRuntime } from '../../services/workflows/workflow-effect.runtime';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { brandWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import { validateWorkflowGraph, workflowDigest } from '../../services/workflows/workflow-graph.validator';
import { migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.3C/D/E/F - AI and domain_tool steps inside the deterministic
 * workflow engine.
 *
 * One child AiRun per logical AI step (never per retry), a durable
 * step<->run link, a receipt committed with the domain effect, adoption of a
 * confirmed receipt after a crash, incompatible replay rejection and the
 * uncertain terminal outcome. Real PostgreSQL and real fencing.
 */

const admin = new PrismaClient();
const database = `nexo_wf_ai_domain_${randomUUID().replace(/-/g, '')}`;
const originalWorkflowGate = env.TENANT_WORKFLOW_EXECUTION_ENABLED;
const originalAiGate = env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;

const backendRoot = path.resolve(__dirname, '../../..');
const childFixture = path.join(__dirname, 'helpers/workflow-effect-child.ts');
const aiChildFixture = path.join(__dirname, 'helpers/ai-worker-child.ts');
const temp = mkdtempSync(path.join(os.tmpdir(), 'nexo-effect-mp-'));

interface ChildResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runChild(options: Record<string, unknown>): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', childFixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          NEXO_POSTGRES_DISPOSABLE: '0',
          TENANT_WORKFLOW_EXECUTION_ENABLED: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function childJson(result: ChildResult): Record<string, unknown> {
  const line = result.stdout.trim().split('\n').filter(Boolean).at(-1);
  if (!line) throw new Error(`child produced no JSON: ${result.stderr}`);
  return JSON.parse(line) as Record<string, unknown>;
}

/**
 * Runs the real AI worker in an independent Node process. The helper does not
 * wire the parent completion port: exactly the process that can complete a
 * child AiRun while the parent is not there to settle the workflow step.
 */
function runAiChild(options: Record<string, unknown>): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', aiChildFixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          NEXO_POSTGRES_DISPOSABLE: '0',
          TENANT_PRIVATE_AI_EXECUTION_ENABLED: 'true',
          TENANT_WORKFLOW_EXECUTION_ENABLED: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function waitForFile(file: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

let db: PrismaClient;
let databaseUrl: string;
let tenantId: string;
let actorId: string;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
let effectRuntime: WorkflowEffectRuntime;
let worker: AiExecutionWorker;
let authorization: AiExecutionAuthorization;

let agentId: string;
let topicId: string;
let promptId: string;
let lineId: string;
let citizenId: string;
let conversationId: string;
let messageId: string;
let tagToolId: string;

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    sourceMessageId: { type: 'string' },
    amount: { type: 'number' },
  },
  required: ['sourceMessageId'],
  additionalProperties: false,
};

function fakeProviderFactory() {
  const provider: AIProvider = {
    generate: async () => ({ text: 'Synthetic AI answer', toolCalls: [], raw: {} }),
  };
  return { create: () => provider };
}

async function createWorkflow(graph: unknown, outputSchema: unknown): Promise<string> {
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(validation.issues.join(', '));
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema,
    references: validation.references,
  });
  const definition = await db.workflowDefinition.create({
    data: {
      tenantId,
      name: `Effect workflow ${randomUUID().slice(0, 8)}`,
      slug: `wf-${randomUUID()}`,
      createdByUserId: actorId,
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
      outputSchema: outputSchema as never,
      references: validation.references as never,
      digest,
      createdByUserId: actorId,
      publishedAt: new Date(),
      publishedByUserId: actorId,
    },
  });
  await db.workflowDefinition.update({
    where: { id: definition.id },
    data: { publishedVersionId: version.id },
  });
  return definition.id;
}

function scope(access: 'start' | 'read' | 'cancel' = 'start') {
  return brandWorkflowExecutionScope({
    kind: 'tenant',
    tenantId,
    actorUserId: actorId,
    permissions: [
      TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
    ],
    access,
  });
}

async function admit(definitionId: string, input: Record<string, unknown>) {
  return repo.admit(scope(), {
    definitionId,
    input,
    idempotencyKey: `key-${randomUUID()}`,
  });
}

beforeAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

  const tenant = await db.tenant.create({
    data: {
      name: 'Effects tenant',
      slug: `effects-${randomUUID()}`,
      contactEmail: `effects-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenantId = tenant.id;
  await db.tenantBranding.create({
    data: { tenantId, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  const user = await db.user.create({
    data: {
      email: `effects-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'effects actor',
      isActive: true,
    },
  });
  actorId = user.id;
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId: actorId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: 'effects-role', slug: `effects-role-${randomUUID()}` },
  });
  for (const slug of [
    'tenant.workspace.read',
    'tenant.workflows.execution.start',
    'tenant.workflows.execution.read',
    'tenant.workflows.execution.cancel',
    'tenant.ai.execution',
    'tenant.crm.write',
    'tenant.tickets.manage',
    'tenant.conversations.manage',
  ]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  for (const capability of ['workflows_execution', 'ai_execution'] as const) {
    await db.tenantCapability.create({
      data: {
        tenantId,
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: actorId,
      },
    });
  }

  const suffix = randomUUID().replace(/-/g, '');
  const agent = await db.aiAgent.create({
    data: {
      slug: `agent-${suffix}`,
      name: 'Tenant agent',
      provider: 'openai',
      model: 'fake',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  agentId = agent.id;
  const topic = await db.aiTopic.create({
    data: { slug: `topic-${suffix}`, name: 'Tenant topic', ownerScope: 'tenant', tenantId },
  });
  topicId = topic.id;
  const prompt = await db.aiPrompt.create({
    data: {
      name: 'Tenant prompt',
      topicId,
      content: 'Answer the tenant contact',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  promptId = prompt.id;
  await db.aiAgentTopic.create({
    data: { agentId, topicId, promptId, isDefault: true },
  });
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${suffix}`,
      displayName: 'Tenant line',
      agentId,
      aiEnabled: true,
      isDefault: true,
    },
  });
  lineId = line.id;
  const citizen = await db.citizen.create({
    data: { tenantId, phone: `+52${suffix.replace(/\D/g, '').slice(0, 10)}`, name: 'Contact' },
  });
  citizenId = citizen.id;
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId,
      communicationLineId: lineId,
      meta: { create: { tenantId, communicationLineId: lineId } },
    },
  });
  conversationId = conversation.id;
  const message = await db.message.create({
    data: { conversationId, tenantId, direction: 'inbound', body: 'Please help me' },
  });
  messageId = message.id;
  const tool = await db.aiTool.create({
    data: {
      name: `tag-tool-${suffix}`,
      description: 'synthetic tag tool',
      kind: 'internal',
      internalKey: 'tagCitizen',
      inputSchema: {
        type: 'object',
        properties: { tags: { type: 'array', items: { type: 'string' } } },
        required: ['tags'],
        additionalProperties: false,
      },
      ownerScope: 'tenant',
      tenantId,
    },
  });
  tagToolId = tool.id;

  authorization = new AiExecutionAuthorization(db as PrismaService);
  repo = new WorkflowExecutionRepository(db as PrismaService, {}, true);
  effectRuntime = new WorkflowEffectRuntime({
    prisma: db as PrismaService,
    authorization,
    aiConsumerAvailable: () => true,
    domainEventsEnabled: () => false,
  });
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'workflow-effects',
    leaseSeconds: 60,
    executionEnabled: () => true,
    runningStepsPerTenant: 5,
    effectRuntime,
  });
  worker = new AiExecutionWorker({
    prisma: db as PrismaService,
    authorization,
    providerFactory: fakeProviderFactory(),
    childCompletion: new WorkflowAiChildCompletion(db as PrismaService),
    workerId: 'ai-effects',
    leaseSeconds: 30,
  });
}, 240_000);

afterAll(async () => {
  rmSync(temp, { recursive: true, force: true });
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = originalWorkflowGate;
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = originalAiGate;
  await db?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

describe('ai_execution step', () => {
  it('admits one child, defers without a slot, then completes from the child result', async () => {
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'ai',
          type: 'ai_execution',
          dependsOn: ['entry'],
          config: { agentId, topicId, promptId },
        },
        { id: 'done', type: 'finish', dependsOn: ['ai'], config: { outputPath: 'steps.ai.text' } },
      ],
    };
    const definitionId = await createWorkflow(graph, { type: 'string' });
    const admitted = await admit(definitionId, { sourceMessageId: messageId, amount: 3 });

    expect((await runner.runOnce()).kind).toBe('confirmed');
    const deferred = await runner.runOnce();
    expect(deferred.kind).toBe('deferred');

    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'ai' },
    });
    expect(step.status).toBe('waiting');
    expect(step.aiRunId).not.toBeNull();
    const child = await db.aiRun.findUniqueOrThrow({ where: { id: step.aiRunId! } });
    expect(child.status).toBe('pending');
    expect(child.attemptToken).toBeNull();
    expect(await db.aiRun.count({ where: { sourceMessageId: messageId } })).toBe(1);

    expect((await worker.runOnce()).kind).toBe('completed');
    expect((await db.workflowStepExecution.findUniqueOrThrow({ where: { id: step.id } })).status).toBe(
      'ready',
    );

    expect((await runner.runOnce()).kind).toBe('confirmed');
    const finished = await runner.runOnce();
    expect(finished).toMatchObject({ kind: 'confirmed', executionStatus: 'succeeded' });

    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: admitted.execution.id },
    });
    expect(execution.result).toBe('Synthetic AI answer');
  });

  it('recovers a parent interrupted after an independent AI worker completed the child', async () => {
    const extra = await db.message.create({
      data: { conversationId, tenantId, direction: 'inbound', body: 'orphan parent' },
    });
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'ai',
          type: 'ai_execution',
          dependsOn: ['entry'],
          config: { agentId, topicId, promptId },
        },
        { id: 'done', type: 'finish', dependsOn: ['ai'], config: { outputPath: 'steps.ai.text' } },
      ],
    };
    const definitionId = await createWorkflow(graph, { type: 'string' });
    const admitted = await admit(definitionId, { sourceMessageId: extra.id });

    expect((await runner.runOnce()).kind).toBe('confirmed');
    expect((await runner.runOnce()).kind).toBe('deferred');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'ai' },
    });
    const runId = step.aiRunId!;
    expect(step.status).toBe('waiting');
    expect((await db.aiRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('pending');

    // A real independent process completes the child. It has no parent
    // completion port, exactly like a parent process that was interrupted.
    const outcome = await runAiChild({ mode: 'run', leaseSeconds: 30 });
    expect(childJson(outcome)).toMatchObject({ outcome: { kind: 'completed', runId } });
    expect(
      (await db.workflowStepExecution.findUniqueOrThrow({ where: { id: step.id } })).status,
    ).toBe('waiting');
    expect((await db.aiRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('completed');
    expect(await db.aiRun.count({ where: { sourceMessageId: extra.id } })).toBe(1);

    // Recovery settles the parent from persisted evidence, never from a new
    // child or a repeated tool invocation.
    expect(await repo.recoverWaitingChildren()).toBeGreaterThanOrEqual(1);
    const rearmed = await db.workflowStepExecution.findUniqueOrThrow({ where: { id: step.id } });
    expect(rearmed.status).toBe('ready');
    expect(rearmed.aiRunId).toBe(runId);

    await runner.runOnce();
    await runner.runOnce();
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: admitted.execution.id },
    });
    expect(execution.status).toBe('succeeded');
    // The answer comes from the independent worker's provider, not a new run.
    expect(execution.result).toBe('Child model answer');
    expect(await db.aiRun.count({ where: { sourceMessageId: extra.id } })).toBe(1);
    expect(await db.aiToolCall.count({ where: { runId } })).toBe(0);
  }, 120_000);
});

describe('parent-child cancellation', () => {
  it('cancels a pending child and never runs it after the parent is cancelled', async () => {
    const extra = await db.message.create({
      data: { conversationId, tenantId, direction: 'inbound', body: 'cancel this one' },
    });
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'ai',
          type: 'ai_execution',
          dependsOn: ['entry'],
          config: { agentId, topicId, promptId },
        },
        { id: 'done', type: 'finish', dependsOn: ['ai'], config: { outputPath: 'steps.ai.text' } },
      ],
    };
    const definitionId = await createWorkflow(graph, { type: 'string' });
    const admitted = await admit(definitionId, { sourceMessageId: extra.id });
    await runner.runOnce();
    expect((await runner.runOnce()).kind).toBe('deferred');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'ai' },
    });
    expect(step.aiRunId).not.toBeNull();

    await repo.cancel(scope('cancel'), admitted.execution.id, 'user_request');
    const child = await db.aiRun.findUniqueOrThrow({ where: { id: step.aiRunId! } });
    expect(child.status).toBe('skipped');
    expect(child.stopReason).toBe('parent_cancelled');
    expect(
      (await db.workflowStepExecution.findUniqueOrThrow({ where: { id: step.id } })).status,
    ).toBe('cancelled');
    expect((await worker.runOnce()).kind).toBe('idle');
    expect((await db.aiRun.findUniqueOrThrow({ where: { id: step.aiRunId! } })).status).toBe(
      'skipped',
    );
  });
});

describe('domain_tool step', () => {
  async function domainWorkflow(tag: string): Promise<string> {
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'prepare',
          type: 'transform_data',
          dependsOn: ['entry'],
          config: {
            operations: [{ op: 'set', target: 'toolInput.tags', value: [tag] }],
          },
        },
        {
          id: 'tool',
          type: 'domain_tool',
          dependsOn: ['prepare'],
          config: { toolId: tagToolId, inputPath: 'steps.prepare.toolInput' },
        },
        {
          id: 'done',
          type: 'finish',
          dependsOn: ['tool'],
          config: { outputPath: 'steps.tool' },
        },
      ],
    };
    return createWorkflow(graph, {
      type: 'object',
      properties: { success: { type: 'boolean' } },
      required: ['success'],
      additionalProperties: true,
    });
  }

  it('commits the effect and its receipt together and adopts it after a crash', async () => {
    const definitionId = await domainWorkflow('vip');
    const admitted = await admit(definitionId, { sourceMessageId: messageId });
    expect((await runner.runOnce()).kind).toBe('confirmed');
    expect((await runner.runOnce()).kind).toBe('confirmed');

    const claimed = await repo.claimNext({
      workerId: 'effect-crash',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    expect(claimed?.stepLogicalId).toBe('tool');
    const context = await repo.loadClaimContext(claimed!);
    const graphStep = validateWorkflowGraph(context!.version.graph);
    if (!graphStep.ok) throw new Error('graph invalid');
    const step = graphStep.graph.steps.find((entry) => entry.id === 'tool')!;
    const outcome = await effectRuntime.execute({
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
      runtimeInput: {
        executionInput: context!.execution.input as Record<string, unknown>,
        stepOutputs: context!.stepOutputs,
        dependsOn: step.dependsOn,
      },
    });
    expect(outcome).toMatchObject({ kind: 'succeeded' });
    const receipt = await db.workflowStepEffect.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(receipt.status).toBe('confirmed');
    expect(
      await db.citizenTag.count({ where: { citizenId, tag: { name: 'vip' } } }),
    ).toBe(1);

    // Crash after the receipt, before the checkpoint.
    await db.$executeRaw`
      UPDATE workflow_step_attempts SET lease_expires_at = claimed_at + interval '1 millisecond'
      WHERE id = ${claimed!.attemptId}::uuid`;
    await repo.recoverExpired();
    expect((await runner.runOnce()).kind).toBe('confirmed');
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'vip' } } })).toBe(1);
    expect(await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } })).toBe(1);

    await runner.runOnce();
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: admitted.execution.id },
    });
    expect(execution.status).toBe('succeeded');
  });

  it('rejects incompatible arguments under the same effect identity', async () => {
    const definitionId = await domainWorkflow('vip');
    const admitted = await admit(definitionId, { sourceMessageId: messageId });
    await runner.runOnce();
    await runner.runOnce();
    const claimed = await repo.claimNext({
      workerId: 'effect-incompatible',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    const context = await repo.loadClaimContext(claimed!);
    const validated = validateWorkflowGraph(context!.version.graph);
    if (!validated.ok) throw new Error('graph invalid');
    const step = validated.graph.steps.find((entry) => entry.id === 'tool')!;
    const base = {
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
    };
    const first = await effectRuntime.execute({
      ...base,
      runtimeInput: {
        executionInput: context!.execution.input as Record<string, unknown>,
        stepOutputs: context!.stepOutputs,
        dependsOn: ['prepare'],
      },
    });
    expect(first.kind).toBe('succeeded');
    const second = await effectRuntime.execute({
      ...base,
      runtimeInput: {
        executionInput: context!.execution.input as Record<string, unknown>,
        stepOutputs: { prepare: { toolInput: { tags: ['other'] } } },
        dependsOn: ['prepare'],
      },
    });
    expect(second).toMatchObject({ kind: 'incompatible', code: 'WORKFLOW_EFFECT_INCOMPATIBLE' });
    expect(
      await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } }),
    ).toBe(1);
  });

  it('settles an uncertain receipt as a terminal uncertain step', async () => {
    const definitionId = await domainWorkflow('uncertain');
    const admitted = await admit(definitionId, {
      sourceMessageId: messageId,
    });
    await runner.runOnce();
    await runner.runOnce();
    const claimed = await repo.claimNext({
      workerId: 'effect-uncertain',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    const context = await repo.loadClaimContext(claimed!);
    const validated = validateWorkflowGraph(context!.version.graph);
    if (!validated.ok) throw new Error('graph invalid');
    const step = validated.graph.steps.find((entry) => entry.id === 'tool')!;
    const first = await effectRuntime.execute({
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
      runtimeInput: {
        executionInput: context!.execution.input as Record<string, unknown>,
        stepOutputs: context!.stepOutputs,
        dependsOn: ['prepare'],
      },
    });
    expect(first.kind).toBe('succeeded');
    // A confirmed receipt is terminal by design; rebuild the same logical
    // receipt as uncertain to exercise the recovery outcome.
    const confirmed = await db.workflowStepEffect.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    await db.workflowStepEffect.delete({ where: { id: confirmed.id } });
    await db.$executeRaw`
      INSERT INTO workflow_step_effects
        (id, tenant_id, execution_id, step_execution_id, step_id, operation,
         invocation_ordinal, resource_identity, request_hash, status, attempt_token)
      VALUES (gen_random_uuid(), ${confirmed.tenantId}::uuid, ${confirmed.executionId}::uuid,
        ${confirmed.stepExecutionId}::uuid, ${confirmed.stepId}, ${confirmed.operation}, 1,
        ${confirmed.resourceIdentity}, ${confirmed.requestHash}, 'running',
        ${confirmed.attemptToken}::uuid)`;
    await db.$executeRaw`
      UPDATE workflow_step_effects SET status = 'uncertain', error_code = 'EFFECT_UNCERTAIN',
        finished_at = clock_timestamp()
      WHERE execution_id = ${admitted.execution.id}::uuid AND step_id = 'tool'`;
    const retry = await effectRuntime.execute({
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
      runtimeInput: {
        executionInput: context!.execution.input as Record<string, unknown>,
        stepOutputs: context!.stepOutputs,
        dependsOn: ['prepare'],
      },
    });
    expect(retry.kind).toBe('uncertain');
    expect(await repo.confirmUncertain(claimed!, 'EFFECT_UNCERTAIN')).toBe('uncertain');
    const uncertainStep = await db.workflowStepExecution.findUniqueOrThrow({
      where: { id: claimed!.stepExecutionId },
    });
    expect(uncertainStep.status).toBe('uncertain');
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: admitted.execution.id },
    });
    expect(execution.status).toBe('blocked');
    expect(execution.stopReason).toBe('effect_uncertain');
  });

  it('writes the ticket domain event in the effect transaction, once', async () => {
    const ticket = await db.ticket.create({
      data: {
        tenantId,
        conversationId,
        citizenId,
        folio: `T-${randomUUID().slice(0, 20)}`,
        status: 'OPEN',
      },
    });
    const closeTool = await db.aiTool.create({
      data: {
        name: `close-ticket-${randomUUID().slice(0, 8)}`,
        description: 'synthetic close ticket tool',
        kind: 'internal',
        internalKey: 'closeTicket',
        inputSchema: {
          type: 'object',
          properties: { ticketId: { type: 'string', format: 'uuid' } },
          required: ['ticketId'],
          additionalProperties: false,
        },
        ownerScope: 'tenant',
        tenantId,
      },
    });
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'prepare',
          type: 'transform_data',
          dependsOn: ['entry'],
          config: {
            operations: [{ op: 'set', target: 'toolInput.ticketId', value: ticket.id }],
          },
        },
        {
          id: 'tool',
          type: 'domain_tool',
          dependsOn: ['prepare'],
          config: { toolId: closeTool.id, inputPath: 'steps.prepare.toolInput' },
        },
        { id: 'done', type: 'finish', dependsOn: ['tool'], config: { outputPath: 'steps.tool' } },
      ],
    };
    const definitionId = await createWorkflow(graph, {
      type: 'object',
      properties: { ticketId: { type: 'string' } },
      required: ['ticketId'],
      additionalProperties: true,
    });
    const admitted = await admit(definitionId, { sourceMessageId: messageId });
    await runner.runOnce();
    await runner.runOnce();

    const eventsRuntime = new WorkflowEffectRuntime({
      prisma: db as PrismaService,
      authorization,
      aiConsumerAvailable: () => true,
      domainEventsEnabled: () => true,
    });
    const claimed = await repo.claimNext({
      workerId: 'ticket-event',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    const context = await repo.loadClaimContext(claimed!);
    const validated = validateWorkflowGraph(context!.version.graph);
    if (!validated.ok) throw new Error('graph invalid');
    const step = validated.graph.steps.find((entry) => entry.id === 'tool')!;
    const runtimeInput = {
      executionInput: context!.execution.input as Record<string, unknown>,
      stepOutputs: context!.stepOutputs,
      dependsOn: step.dependsOn,
    };
    const first = await eventsRuntime.execute({
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
      runtimeInput,
    });
    expect(first).toMatchObject({ kind: 'succeeded' });
    const events = await db.realtimeOutboxEvent.findMany({
      where: { conversationId, tenantId },
    });
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events.every((event) => event.tenantId === tenantId)).toBe(true);
    expect(events.some((event) => event.eventType.includes('ticket'))).toBe(true);

    // Replay under the same identity adopts the receipt and writes no event.
    const replay = await eventsRuntime.execute({
      claim: claimed!,
      execution: context!.execution,
      graphStep: step,
      runtimeInput,
    });
    expect(replay).toMatchObject({ kind: 'succeeded' });
    expect(
      await db.realtimeOutboxEvent.count({ where: { conversationId, tenantId } }),
    ).toBe(events.length);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).status,
    ).toBe('CLOSED');

    await repo.confirmSuccess(claimed!, { output: first.kind === 'succeeded' ? first.output : null }, true);
    await runner.runOnce();
    expect(
      (await db.workflowExecution.findUniqueOrThrow({ where: { id: admitted.execution.id } })).status,
    ).toBe('succeeded');
  }, 90_000);

  async function prepareReadyStep(tag: string) {
    const definitionId = await domainWorkflow(tag);
    const admitted = await admit(definitionId, { sourceMessageId: messageId });
    expect((await runner.runOnce()).kind).toBe('confirmed');
    expect((await runner.runOnce()).kind).toBe('confirmed');
    return admitted;
  }

  async function expireClaim(attemptId: string): Promise<void> {
    await db.$executeRaw`
      UPDATE workflow_step_attempts
      SET lease_expires_at = claimed_at + interval '1 millisecond'
      WHERE id = ${attemptId}::uuid`;
  }

  it('recovers a process that crashed after claiming, before the effect', async () => {
    const admitted = await prepareReadyStep('mp-before');
    const readyFile = path.join(temp, `before-${admitted.execution.id}.json`);
    expect((await runChild({ mode: 'claim-crash', leaseSeconds: 5, readyFile })).code).toBe(1);
    const claim = JSON.parse(readFileSync(readyFile, 'utf8')) as { attemptId: string };
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(step.status).toBe('running');
    expect(await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } })).toBe(0);

    await expireClaim(claim.attemptId);
    expect(childJson(await runChild({ mode: 'recover' })).recovered).toBeGreaterThanOrEqual(1);
    expect(childJson(await runChild({ mode: 'effect-confirm' })).outcome).toMatchObject({
      kind: 'succeeded',
    });
    expect(await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } })).toBe(1);
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'mp-before' } } })).toBe(1);
    await runner.runOnce();
  }, 90_000);

  it('keeps a committed receipt and adopts it after a crash before the checkpoint', async () => {
    const admitted = await prepareReadyStep('mp-effect');
    const readyFile = path.join(temp, `effect-${admitted.execution.id}.json`);
    expect((await runChild({ mode: 'effect-crash', leaseSeconds: 5, readyFile })).code).toBe(1);
    const crashed = JSON.parse(readFileSync(readyFile, 'utf8')) as {
      claimed: { attemptId: string };
      outcome: { kind: string };
    };
    expect(crashed.outcome.kind).toBe('succeeded');
    const receipt = await db.workflowStepEffect.findFirstOrThrow({
      where: { executionId: admitted.execution.id },
    });
    expect(receipt.status).toBe('confirmed');
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'mp-effect' } } })).toBe(1);

    await expireClaim(crashed.claimed.attemptId);
    await runChild({ mode: 'recover' });
    expect(childJson(await runChild({ mode: 'effect-confirm' })).outcome).toMatchObject({
      kind: 'succeeded',
    });
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'mp-effect' } } })).toBe(1);
    expect(await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } })).toBe(1);
    expect(
      (await db.workflowStepExecution.findFirstOrThrow({
        where: { executionId: admitted.execution.id, stepId: 'tool' },
      })).status,
    ).toBe('succeeded');
    await runner.runOnce();
  }, 90_000);

  it('keeps a checkpoint confirmed by a crashed process and never repeats it', async () => {
    const admitted = await prepareReadyStep('mp-checkpoint');
    expect(childJson(await runChild({ mode: 'effect-confirm', leaseSeconds: 5 })).checkpoint).toMatchObject({
      kind: 'confirmed',
    });
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(step.status).toBe('succeeded');
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'mp-checkpoint' } } })).toBe(1);
    await runner.runOnce();
    expect(
      (await db.workflowExecution.findUniqueOrThrow({ where: { id: admitted.execution.id } })).status,
    ).toBe('succeeded');
  }, 90_000);

  it('fences a late writer that tries to confirm after recovery', async () => {
    const admitted = await prepareReadyStep('mp-late');
    const readyFile = path.join(temp, `late-ready-${admitted.execution.id}.json`);
    const goFile = path.join(temp, `late-go-${admitted.execution.id}`);
    const held = runChild({
      mode: 'hold-effect',
      leaseSeconds: 5,
      readyFile,
      goFile,
      barrierTimeoutMs: 20_000,
    });
    await waitForFile(readyFile);
    const heldState = JSON.parse(readFileSync(readyFile, 'utf8')) as {
      claimed: { attemptId: string };
    };
    expect(
      (await db.workflowStepEffect.findFirstOrThrow({ where: { executionId: admitted.execution.id } }))
        .status,
    ).toBe('confirmed');

    await expireClaim(heldState.claimed.attemptId);
    await runChild({ mode: 'recover' });
    expect(childJson(await runChild({ mode: 'effect-confirm' })).checkpoint).toMatchObject({
      kind: 'confirmed',
    });
    writeFileSync(goFile, 'go');
    const late = childJson(await held);
    expect(late.checkpoint).toMatchObject({ kind: 'fenced' });
    expect(await db.citizenTag.count({ where: { citizenId, tag: { name: 'mp-late' } } })).toBe(1);
    expect(await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } })).toBe(1);
    await runner.runOnce();
  }, 90_000);
});
