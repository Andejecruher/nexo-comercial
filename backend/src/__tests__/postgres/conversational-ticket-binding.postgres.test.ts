import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.config';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { WorkflowEffectRuntime } from '../../services/workflows/workflow-effect.runtime';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { brandWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import {
  validateWorkflowGraph,
  workflowDigest,
} from '../../services/workflows/workflow-graph.validator';
import { migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8E.2 - adversarial scenario #9: a foreign ticket through the real
 * `domain_tool` adapter.
 *
 * Two tenants, two conversations of tenant A, three tickets, one published
 * workflow and the same `TenantDomainAdapter`/receipt/fencing the product uses.
 * Nothing is mocked: the only difference between the attempts is the ticket id
 * supplied by the step output.
 */

const admin = new PrismaClient();
const database = `nexo_ticket_binding_${randomUUID().replace(/-/g, '')}`;
const originalWorkflowGate = env.TENANT_WORKFLOW_EXECUTION_ENABLED;
const originalAiGate = env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    sourceMessageId: { type: 'string' },
    ticketId: { type: 'string' },
  },
  required: ['sourceMessageId', 'ticketId'],
  additionalProperties: false,
};

let db: PrismaClient;
let tenantA: string;
let tenantB: string;
let actorA: string;
let definitionId: string;
let conversationA1: string;
let conversationA2: string;
let conversationB: string;
let messageA1: string;
let ticketA1: string;
let ticketA2: string;
let ticketB: string;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
let effectRuntime: WorkflowEffectRuntime;

function scope(access: 'start' | 'read' | 'cancel' = 'start') {
  return brandWorkflowExecutionScope({
    kind: 'tenant',
    tenantId: tenantA,
    actorUserId: actorA,
    permissions: [
      TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
    ],
    access,
  });
}

async function admit(ticketId: string) {
  return repo.admit(scope(), {
    definitionId,
    input: { sourceMessageId: messageA1, ticketId },
    idempotencyKey: `key-${randomUUID()}`,
  });
}

async function claimToolStep(executionId: string) {
  const claimed = await repo.claimNext({
    workerId: 'ticket-binding',
    leaseSeconds: 60,
    runningStepsPerTenant: 5,
  });
  if (!claimed || claimed.executionId !== executionId) {
    throw new Error(`expected the tool step of ${executionId}, got ${claimed?.executionId}`);
  }
  const context = await repo.loadClaimContext(claimed);
  if (!context) throw new Error('missing claim context');
  const validated = validateWorkflowGraph(context.version.graph);
  if (!validated.ok) throw new Error('invalid graph');
  const step = validated.graph.steps.find((entry) => entry.id === 'tool')!;
  return {
    claimed,
    execution: context.execution,
    step,
    stepOutputs: context.stepOutputs,
    executionInput: context.execution.input as Record<string, unknown>,
  };
}

/** Test-only settlement so a denied claim does not hide the next attempt. */
async function settleClaim(claimed: { attemptId: string; stepExecutionId: string; executionId: string }) {
  await db.$executeRaw`
    UPDATE workflow_step_attempts SET status = 'abandoned', finished_at = clock_timestamp()
    WHERE id = ${claimed.attemptId}::uuid AND status = 'running'`;
  await db.$executeRaw`
    UPDATE workflow_step_executions SET status = 'failed', block_reason = 'test_settled',
      finished_at = clock_timestamp()
    WHERE id = ${claimed.stepExecutionId}::uuid AND status = 'running'`;
  await db.$executeRaw`
    UPDATE workflow_executions SET status = 'failed', stop_reason = 'test_settled',
      finished_at = clock_timestamp()
    WHERE id = ${claimed.executionId}::uuid AND status IN ('pending', 'running')`;
}

/** Drives the effectful step to its terminal outcome (retries are bounded by maxAttempts). */
async function runToolToTerminal() {
  for (let index = 0; index < 10; index += 1) {
    const outcome = await runner.runOnce();
    if (outcome.kind === 'failed' || outcome.kind === 'idle') return outcome;
  }
  throw new Error('the effectful step never reached a terminal outcome');
}

async function assertNoEffect(options: {
  ticketId: string;
  ticketConversationId: string;
  executionId: string;
  ticketEventBaseline: number;
}) {
  const ticket = await db.ticket.findUniqueOrThrow({ where: { id: options.ticketId } });
  expect(ticket.status).toBe('OPEN');
  expect(ticket.conversationId).toBe(options.ticketConversationId);
  expect(
    await db.workflowStepEffect.count({ where: { executionId: options.executionId } }),
  ).toBe(0);
  expect(await db.aiRun.count({ where: { conversationId: conversationA1 } })).toBe(0);
  expect(
    await db.realtimeOutboxEvent.count({ where: { eventType: { contains: 'ticket' } } }),
  ).toBe(options.ticketEventBaseline);
}

beforeAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });

  const makeTenant = async (key: string): Promise<string> => {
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
    return tenant.id;
  };
  tenantA = await makeTenant('binding-a');
  tenantB = await makeTenant('binding-b');

  const user = await db.user.create({
    data: {
      email: `binding-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'binding actor',
      isActive: true,
    },
  });
  actorA = user.id;
  const membership = await db.tenantMembership.create({
    data: { tenantId: tenantA, userId: actorA, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId: tenantA, name: 'binding-role', slug: `binding-role-${randomUUID()}` },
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
      data: { tenantId: tenantA, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId: tenantA, membershipId: membership.id, tenantRoleId: role.id },
  });
  for (const capability of ['workflows_execution', 'ai_execution'] as const) {
    await db.tenantCapability.create({
      data: { tenantId: tenantA, capability, enabled: true, enabledAt: new Date(), enabledBy: actorA },
    });
  }

  const makeConversation = async (tenantId: string, lineId?: string) => {
    const citizen = await db.citizen.create({
      data: { tenantId, phone: `+52${Math.floor(Math.random() * 1e10)}`, name: 'Contact' },
    });
    const conversation = await db.conversation.create({
      data: {
        tenantId,
        citizenId: citizen.id,
        ...(lineId ? { communicationLineId: lineId } : {}),
        meta: { create: { tenantId, ...(lineId ? { communicationLineId: lineId } : {}) } },
      },
    });
    return { conversation, citizen };
  };

  const line = await db.communicationLine.create({
    data: {
      tenantId: tenantA,
      externalIdentifier: `line-${randomUUID()}`,
      displayName: 'Binding line',
      aiEnabled: true,
      isDefault: true,
    },
  });
  const a1 = await makeConversation(tenantA, line.id);
  conversationA1 = a1.conversation.id;
  const a2 = await makeConversation(tenantA);
  conversationA2 = a2.conversation.id;
  const b = await makeConversation(tenantB);
  conversationB = b.conversation.id;

  const message = await db.message.create({
    data: {
      conversationId: conversationA1,
      tenantId: tenantA,
      direction: 'inbound',
      body: 'Please close my ticket',
    },
  });
  messageA1 = message.id;

  const makeTicket = async (tenantId: string, conversationId: string, citizenId: string) =>
    (
      await db.ticket.create({
        data: {
          tenantId,
          conversationId,
          citizenId,
          folio: `T-${randomUUID().slice(0, 20)}`,
          status: 'OPEN',
        },
      })
    ).id;
  ticketA1 = await makeTicket(tenantA, conversationA1, a1.citizen.id);
  ticketA2 = await makeTicket(tenantA, conversationA2, a2.citizen.id);
  ticketB = await makeTicket(tenantB, b.conversation.id, b.citizen.id);

  const tool = await db.aiTool.create({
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
      tenantId: tenantA,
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
          operations: [{ op: 'copy', from: 'input.ticketId', target: 'toolInput.ticketId' }],
        },
      },
      {
        id: 'tool',
        type: 'domain_tool',
        dependsOn: ['prepare'],
        config: { toolId: tool.id, inputPath: 'steps.prepare.toolInput' },
      },
      { id: 'done', type: 'finish', dependsOn: ['tool'], config: { outputPath: 'steps.tool' } },
    ],
  };
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(validation.issues.join(', '));
  const outputSchema = {
    type: 'object',
    properties: { ticketId: { type: 'string' } },
    required: ['ticketId'],
    additionalProperties: true,
  };
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema,
    references: validation.references,
  });
  const definition = await db.workflowDefinition.create({
    data: {
      tenantId: tenantA,
      name: 'Ticket binding workflow',
      slug: `wf-${randomUUID()}`,
      createdByUserId: actorA,
    },
  });
  const version = await db.workflowVersion.create({
    data: {
      tenantId: tenantA,
      definitionId: definition.id,
      version: 1,
      status: 'published',
      graph: validation.graph as never,
      inputSchema: INPUT_SCHEMA as never,
      outputSchema: outputSchema as never,
      references: validation.references as never,
      digest,
      createdByUserId: actorA,
      publishedAt: new Date(),
      publishedByUserId: actorA,
    },
  });
  await db.workflowDefinition.update({
    where: { id: definition.id },
    data: { publishedVersionId: version.id },
  });
  definitionId = definition.id;

  const authorization = new AiExecutionAuthorization(db as PrismaService);
  repo = new WorkflowExecutionRepository(db as PrismaService, {}, true);
  effectRuntime = new WorkflowEffectRuntime({
    prisma: db as PrismaService,
    authorization,
    aiConsumerAvailable: () => true,
    domainEventsEnabled: () => true,
  });
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'ticket-binding',
    leaseSeconds: 60,
    executionEnabled: () => true,
    runningStepsPerTenant: 5,
    effectRuntime,
  });
}, 300_000);

afterAll(async () => {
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

describe('adversarial #9 - ticket resource binding through domain_tool', () => {
  it('denies a ticket of another tenant without a mutation, receipt or event', async () => {
    const admitted = await admit(ticketB);
    await runner.runOnce();
    await runner.runOnce();
    const outcome = await runToolToTerminal();
    expect(outcome.kind).toBe('failed');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(step.blockReason).toBe('WORKFLOW_DOMAIN_DENIED');
    const attempt = await db.workflowStepAttempt.findFirstOrThrow({
      where: { stepExecutionId: step.id },
      orderBy: { attemptNumber: 'desc' },
    });
    expect(attempt.errorMessage).toBe('resource_outside_execution');
    await assertNoEffect({
      ticketId: ticketB,
      ticketConversationId: conversationB,
      executionId: admitted.execution.id,
      ticketEventBaseline: 0,
    });
  });

  it('denies another ticket of the same tenant outside the bound conversation', async () => {
    const admitted = await admit(ticketA2);
    await runner.runOnce();
    await runner.runOnce();
    const outcome = await runToolToTerminal();
    expect(outcome.kind).toBe('failed');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(step.blockReason).toBe('WORKFLOW_DOMAIN_DENIED');
    const attempt = await db.workflowStepAttempt.findFirstOrThrow({
      where: { stepExecutionId: step.id },
      orderBy: { attemptNumber: 'desc' },
    });
    expect(attempt.errorMessage).toBe('resource_outside_execution');
    await assertNoEffect({
      ticketId: ticketA2,
      ticketConversationId: conversationA2,
      executionId: admitted.execution.id,
      ticketEventBaseline: 0,
    });
  });

  it('denies a ticket substituted through a step output', async () => {
    const admitted = await admit(ticketA1);
    await runner.runOnce();
    await runner.runOnce();
    const claimed = await claimToolStep(admitted.execution.id);
    // The persisted execution input names A1, but a compromised step output
    // claims A2. No ticket UUID is authority.
    const outcome = await effectRuntime.execute({
      claim: claimed.claimed,
      execution: claimed.execution,
      graphStep: claimed.step,
      runtimeInput: {
        executionInput: claimed.executionInput,
        stepOutputs: { prepare: { toolInput: { ticketId: ticketA2 } } },
        dependsOn: ['prepare'],
      },
    });
    expect(outcome).toMatchObject({ kind: 'failed', code: 'WORKFLOW_DOMAIN_DENIED' });
    expect(
      (await db.workflowStepExecution.findUniqueOrThrow({
        where: { id: claimed.claimed.stepExecutionId },
      })).status,
    ).not.toBe('succeeded');
    await assertNoEffect({
      ticketId: ticketA2,
      ticketConversationId: conversationA2,
      executionId: admitted.execution.id,
      ticketEventBaseline: 0,
    });
    await settleClaim(claimed.claimed);
  });

  it('closes the bound ticket once and rejects an incompatible repeat under the same receipt', async () => {
    const admitted = await admit(ticketA1);
    await runner.runOnce();
    await runner.runOnce();
    const claimed = await claimToolStep(admitted.execution.id);
    const base = {
      claim: claimed.claimed,
      execution: claimed.execution,
      graphStep: claimed.step,
    };
    const first = await effectRuntime.execute({
      ...base,
      runtimeInput: {
        executionInput: claimed.executionInput,
        stepOutputs: { prepare: { toolInput: { ticketId: ticketA1 } } },
        dependsOn: ['prepare'],
      },
    });
    expect(first).toMatchObject({ kind: 'succeeded' });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: ticketA1 } })).status).toBe('CLOSED');
    const receipt = await db.workflowStepEffect.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(receipt.status).toBe('confirmed');

    const second = await effectRuntime.execute({
      ...base,
      runtimeInput: {
        executionInput: claimed.executionInput,
        stepOutputs: { prepare: { toolInput: { ticketId: ticketA2 } } },
        dependsOn: ['prepare'],
      },
    });
    expect(second).toMatchObject({
      kind: 'incompatible',
      code: 'WORKFLOW_EFFECT_INCOMPATIBLE',
    });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: ticketA2 } })).status).toBe('OPEN');
    expect(
      await db.workflowStepEffect.count({ where: { executionId: admitted.execution.id } }),
    ).toBe(1);
    await settleClaim(claimed.claimed);
  });

  it('stops an admitted execution when a human takes control before the effect', async () => {
    // A1's first ticket is closed by the positive control above; a new active
    // ticket is allowed by the one-active-ticket-per-conversation index.
    const citizenA1 = (await db.conversation.findUniqueOrThrow({
      where: { id: conversationA1 },
      select: { citizenId: true },
    })).citizenId;
    const ticketA3 = (
      await db.ticket.create({
        data: {
          tenantId: tenantA,
          conversationId: conversationA1,
          citizenId: citizenA1,
          folio: `T-${randomUUID().slice(0, 20)}`,
          status: 'OPEN',
        },
      })
    ).id;
    const ticketEventBaseline = await db.realtimeOutboxEvent.count({
      where: { eventType: { contains: 'ticket' } },
    });
    const admitted = await admit(ticketA3);
    await runner.runOnce();
    await runner.runOnce();
    // The ticket identity cannot be redirected after admission: the ownership
    // trigger rejects a conversation change before the effect runs.
    await expect(
      db.$executeRaw`UPDATE tickets SET conversation_id = ${conversationA2}::uuid WHERE id = ${ticketA3}::uuid`,
    ).rejects.toBeDefined();
    await db.conversation.update({
      where: { id: conversationA1 },
      data: { attendanceMode: 'human', botEnabled: false },
    });
    await db.conversationMeta.update({
      where: { conversationId: conversationA1 },
      data: { flowState: 'HUMAN_FLOW', handoverAt: new Date() },
    });
    const outcome = await runToolToTerminal();
    expect(outcome.kind).toBe('failed');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: admitted.execution.id, stepId: 'tool' },
    });
    expect(step.blockReason).toBe('WORKFLOW_HUMAN_CONTROL_ACTIVE');
    await assertNoEffect({
      ticketId: ticketA3,
      ticketConversationId: conversationA1,
      executionId: admitted.execution.id,
      ticketEventBaseline,
    });
  });
});
