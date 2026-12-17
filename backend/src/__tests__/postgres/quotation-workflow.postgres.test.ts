import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.config';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { WorkflowEffectRuntime } from '../../services/workflows/workflow-effect.runtime';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { brandWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import { validateWorkflowGraph, workflowDigest } from '../../services/workflows/workflow-graph.validator';
import { QuotationRepository } from '../../services/quotations/quotation.repository';
import { QuotationService } from '../../services/quotations/quotation.service';
import { FakeQuotationAdapter } from '../../services/quotations/quotation-adapter.fake';
import { migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8E.5 - quotation case inside the existing durable workflow engine.
 *
 * The case is commercial state; the workflow remains the technical engine.
 * A `domain_tool` step reads and updates only a case bound to the execution's
 * conversation, a `wait_for_event` suspends the execution, and one authenticated
 * manual event resumes it without transferring the original principal.
 */

const admin = new PrismaClient();
const database = `nexo_quotation_wf_${randomUUID().replace(/-/g, '')}`;
const originalGate = env.TENANT_WORKFLOW_EXECUTION_ENABLED;

let db: PrismaClient;
let tenantId: string;
let actorId: string;
let conversationId: string;
let messageId: string;
let caseId: string;
let readToolId: string;
let updateToolId: string;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;

const INPUT_SCHEMA = {
  type: 'object',
  properties: { sourceMessageId: { type: 'string' }, caseId: { type: 'string' } },
  required: ['sourceMessageId', 'caseId'],
  additionalProperties: false,
};
const OUTPUT_SCHEMA = { type: 'object' };
const WAIT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string', maxLength: 1000 } },
  required: ['text'],
  additionalProperties: false,
};

function scope() {
  return brandWorkflowExecutionScope({
    kind: 'tenant',
    tenantId,
    actorUserId: actorId,
    permissions: [
      TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
      TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
    ],
    access: 'start',
  });
}

async function createWorkflow(graph: unknown): Promise<string> {
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(validation.issues.join(', '));
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
    references: validation.references,
  });
  const definition = await db.workflowDefinition.create({
    data: {
      tenantId,
      name: `Quotation workflow ${randomUUID().slice(0, 8)}`,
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
      outputSchema: OUTPUT_SCHEMA as never,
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

beforeAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });

  const tenant = await db.tenant.create({
    data: {
      name: 'Quotation workflow tenant',
      slug: `quotation-wf-${randomUUID()}`,
      contactEmail: `quotation-wf-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenantId = tenant.id;
  const user = await db.user.create({
    data: {
      email: `quotation-wf-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'Quotation workflow actor',
      isActive: true,
    },
  });
  actorId = user.id;
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId: actorId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: 'quotation-role', slug: `quotation-role-${randomUUID()}` },
  });
  for (const slug of [
    'tenant.workspace.read',
    'tenant.workflows.execution.start',
    'tenant.workflows.execution.read',
    'tenant.workflows.execution.cancel',
    TENANT_AI_EXECUTION_PERMISSION_SLUG,
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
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

  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${randomUUID()}`,
      displayName: 'Quotation line',
      isDefault: true,
    },
  });
  const citizen = await db.citizen.create({ data: { tenantId, name: 'Quotation contact' } });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: line.id,
      meta: { create: { tenantId, communicationLineId: line.id } },
    },
  });
  conversationId = conversation.id;
  const message = await db.message.create({
    data: { tenantId, conversationId, direction: 'inbound', body: 'synthetic inbound' },
  });
  messageId = message.id;

  const quotationService = new QuotationService({
    repository: new QuotationRepository(db as PrismaService),
    adapter: new FakeQuotationAdapter(),
    gate: () => true,
    simulatedAdapterGate: () => true,
    consumerAvailable: () => true,
  });
  const context = {
    kind: 'tenant' as const,
    tenantStatus: 'active' as const,
    requestId: randomUUID(),
    actorType: 'user' as const,
    userId: actorId,
    membershipId: membership.id,
    membershipStatus: 'active' as const,
    tenantId,
    tenantSlug: 'quotation',
    roles: [],
    permissions: [TENANT_MESSAGING_READ_PERMISSION_SLUG, TENANT_AI_EXECUTION_PERMISSION_SLUG],
    operationalModulesEnabled: false as const,
    capabilities: {
      crm: false,
      tickets: false,
      campaigns: false,
      templates: false,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      messagingRealtime: false,
      aiExecution: true,
      workflowsExecution: true,
      externalTools: false,
      providerReconciliation: false,
      humanApproval: false,
      inventory: false,
      catalog: false,
    },
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  };
  const created = await quotationService.createCase(context, {
    conversationId,
    citizenId: citizen.id,
  });
  caseId = created.id;

  const readTool = await db.aiTool.create({
    data: {
      name: `read-quotation-${randomUUID()}`,
      description: 'synthetic read quotation case',
      kind: 'internal',
      internalKey: 'readQuotationCase',
      inputSchema: {
        type: 'object',
        properties: { caseId: { type: 'string' } },
        required: ['caseId'],
        additionalProperties: false,
      },
      ownerScope: 'tenant',
      tenantId,
    },
  });
  readToolId = readTool.id;
  const updateTool = await db.aiTool.create({
    data: {
      name: `update-quotation-${randomUUID()}`,
      description: 'synthetic update quotation field',
      kind: 'internal',
      internalKey: 'updateQuotationCaseField',
      inputSchema: {
        type: 'object',
        properties: {
          caseId: { type: 'string' },
          fieldName: { type: 'string' },
          value: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['caseId', 'fieldName', 'value', 'reason'],
        additionalProperties: false,
      },
      ownerScope: 'tenant',
      tenantId,
    },
  });
  updateToolId = updateTool.id;

  repo = new WorkflowExecutionRepository(db as PrismaService, {}, true);
  const effectRuntime = new WorkflowEffectRuntime({
    prisma: db as PrismaService,
    authorization: new AiExecutionAuthorization(db as PrismaService),
    aiConsumerAvailable: () => true,
    domainEventsEnabled: () => false,
  });
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'quotation-workflow',
    leaseSeconds: 60,
    executionEnabled: () => true,
    runningStepsPerTenant: 5,
    effectRuntime,
  });
}, 300_000);

afterAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

describe('quotation case in a durable workflow', () => {
  it('reads the case, waits, resumes once and updates a permitted field', async () => {
    const graph = {
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        {
          id: 'prepare_read',
          type: 'transform_data',
          dependsOn: ['entry'],
          config: { operations: [{ op: 'copy', from: 'input.caseId', target: 'preparedRead.caseId' }] },
        },
        {
          id: 'read',
          type: 'domain_tool',
          dependsOn: ['prepare_read'],
          config: { toolId: readToolId, inputPath: 'steps.prepare_read.preparedRead' },
        },
        {
          id: 'ask',
          type: 'wait_for_event',
          dependsOn: ['read'],
          config: {
            eventType: 'customer.information_provided',
            timeoutSeconds: 120,
            inputSchema: WAIT_SCHEMA,
          },
        },
        {
          id: 'prepare_update',
          type: 'transform_data',
          dependsOn: ['ask'],
          config: {
            operations: [
              { op: 'copy', from: 'input.caseId', target: 'preparedUpdate.caseId' },
              { op: 'set', target: 'preparedUpdate.fieldName', value: 'version' },
              { op: 'set', target: 'preparedUpdate.value', value: 'Base' },
              { op: 'copy', from: 'steps.ask.text', target: 'preparedUpdate.reason' },
            ],
          },
        },
        {
          id: 'update',
          type: 'domain_tool',
          dependsOn: ['prepare_update'],
          config: { toolId: updateToolId, inputPath: 'steps.prepare_update.preparedUpdate' },
        },
        {
          id: 'done',
          type: 'finish',
          dependsOn: ['update'],
          config: { outputPath: 'steps.update' },
        },
      ],
    };
    const definitionId = await createWorkflow(graph);
    const admitted = await repo.admit(scope(), {
      definitionId,
      input: { sourceMessageId: messageId, caseId },
      idempotencyKey: `key-${randomUUID()}`,
    });
    expect(admitted.replay).toBe(false);
    const executionId = admitted.execution.id;

    await runner.runUntilIdle(20);
    const wait = await db.workflowWait.findFirstOrThrow({ where: { executionId } });
    expect(wait.status).toBe('waiting');
    const executionBefore = await db.workflowExecution.findUniqueOrThrow({
      where: { id: executionId },
    });
    expect(executionBefore.initiatedByUserId).toBe(actorId);

    const recorded = await repo.recordEvent({
      tenantId,
      eventType: 'customer.information_provided',
      resourceId: conversationId,
      payload: { text: 'customer supplied the version' },
    });
    expect(recorded.kind).toBe('recorded');
    expect(await repo.matchPendingEvents()).toBe(1);

    await runner.runUntilIdle(20);
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: executionId },
    });
    expect(execution.status).toBe('succeeded');
    expect(execution.initiatedByUserId).toBe(actorId);
    expect((await db.workflowWait.findFirstOrThrow({ where: { executionId } })).status).toBe(
      'consumed',
    );

    const field = await db.quotationCaseField.findFirstOrThrow({
      where: { tenantId, caseId, fieldName: 'version' },
    });
    expect(field.state).toBe('operator_entered');
    expect(field.value).toBe('Base');
    expect(field.decidedByUserId).toBe(actorId);

    const events = await db.workflowEventInbox.findMany({
      where: { tenantId, resourceId: conversationId },
    });
    expect(events.filter((event) => event.status === 'consumed')).toHaveLength(1);
  }, 60_000);

  it('links the case to the execution without absorbing it', async () => {
    const definitionId = await createWorkflow({
      start: 'entry',
      steps: [
        { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
        { id: 'done', type: 'finish', dependsOn: ['entry'], config: { outputPath: 'input' } },
      ],
    });
    const admitted = await repo.admit(scope(), {
      definitionId,
      input: { sourceMessageId: messageId, caseId },
      idempotencyKey: `key-${randomUUID()}`,
    });
    expect(admitted.replay).toBe(false);
    const executionId = admitted.execution.id;
    const linked = await new QuotationRepository(db as PrismaService).linkWorkflow({
      tenantId,
      caseId,
      executionId,
      purpose: 'reference_flow',
      createdByUserId: actorId,
    });
    expect(linked.kind).toBe('linked');
    expect(
      await db.quotationCaseWorkflow.count({ where: { tenantId, caseId, executionId } }),
    ).toBe(1);
  });
});
