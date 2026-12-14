import { randomUUID } from 'node:crypto';
import { TenantStatus } from '@prisma/client';
import {
  AiExecutionAuthorization,
  type AiExecutionScope,
} from '../../ai/security/ai-execution-authorization';
import { AiRunRecovery } from '../../ai/security/ai-run-recovery';
import { projectAgent } from '../../ai/registry/agent.registry';
import { PrismaService } from '../../services/prisma.service';
import { env } from '../../config/env.config';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG,
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';

const db = new PrismaService();
const other = new PrismaService();
const boundary = new AiExecutionAuthorization(db);
const originalGate = env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;
const EXECUTION_SLUGS = [
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG,
];

async function makeTenant(): Promise<string> {
  const suffix = randomUUID();
  const tenant = await db.tenant.create({
    data: {
      name: `tenant-${suffix}`,
      slug: `tenant-${suffix}`,
      contactEmail: `tenant-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  return tenant.id;
}

async function makeUser(
  tenantId: string,
  slugs: string[] = EXECUTION_SLUGS,
): Promise<{ userId: string; membershipId: string; roleId: string; permissionIds: string[] }> {
  const user = await db.user.create({
    data: { email: `u-${randomUUID()}@example.test`, hashedPassword: 'x', isActive: true },
  });
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId: user.id, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  const permissionIds: string[] = [];
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    permissionIds.push(permission.id);
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  return { userId: user.id, membershipId: membership.id, roleId: role.id, permissionIds };
}

async function makeConfig(tenantId: string) {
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
  const topic = await db.aiTopic.create({
    data: { slug: `topic-${suffix}`, name: 'Tenant topic', ownerScope: 'tenant', tenantId },
  });
  const prompt = await db.aiPrompt.create({
    data: {
      name: 'Tenant prompt',
      topicId: topic.id,
      content: 'Help the tenant contact',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  await db.aiAgentTopic.create({
    data: { agentId: agent.id, topicId: topic.id, promptId: prompt.id, isDefault: true },
  });
  const tool = await db.aiTool.create({
    data: {
      name: `profile_${suffix}`,
      description: 'Update the bound contact profile',
      kind: 'internal',
      type: 'internal',
      internalKey: 'updateCitizenProfile',
      inputSchema: {
        type: 'object',
        properties: {
          citizenId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
        },
        required: ['name'],
      },
      ownerScope: 'tenant',
      tenantId,
    },
  });
  await db.aiTopicTool.create({ data: { topicId: topic.id, toolId: tool.id } });
  return { agent, topic, prompt, tool };
}

async function makeConversation(tenantId: string, lineId: string) {
  const citizen = await db.citizen.create({
    data: {
      tenantId,
      phone: `+52${randomUUID().replace(/\D/g, '').slice(0, 10)}`,
      name: 'Tenant contact',
    },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: lineId,
      meta: { create: { tenantId, communicationLineId: lineId } },
    },
  });
  const message = await db.message.create({
    data: { conversationId: conversation.id, tenantId, direction: 'inbound', body: 'help' },
  });
  return { citizen, conversation, message };
}

async function fixture(options?: { capability?: boolean; permissions?: string[] }) {
  const tenantId = await makeTenant();
  const user = await makeUser(tenantId, options?.permissions);
  if (options?.capability !== false) {
    await db.tenantCapability.create({
      data: {
        tenantId,
        capability: 'ai_execution',
        enabled: true,
        enabledAt: new Date(),
        enabledBy: user.userId,
      },
    });
  }
  const config = await makeConfig(tenantId);
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${randomUUID()}`,
      displayName: 'Tenant line',
      agentId: config.agent.id,
      aiEnabled: true,
      isDefault: true,
    },
  });
  const conversation = await makeConversation(tenantId, line.id);
  const input = {
    conversationId: conversation.conversation.id,
    citizenId: conversation.citizen.id,
    communicationLineId: line.id,
    agentId: config.agent.id,
    topicId: config.topic.id,
    promptId: config.prompt.id,
    sourceMessageId: conversation.message.id,
    correlationId: randomUUID(),
    maxIterations: 4,
    maxToolCalls: 8,
    agent: projectAgent(config.agent),
    topic: {
      topicId: config.topic.id,
      topicSlug: config.topic.slug,
      promptId: config.prompt.id,
      promptContent: config.prompt.content,
    },
    principal: { kind: 'human_initiated' as const, actorUserId: user.userId },
  };
  return { tenantId, user, config, line, conversation, input };
}

async function open(f: Awaited<ReturnType<typeof fixture>>): Promise<AiExecutionScope> {
  const admission = await boundary.start(f.input);
  if (admission?.kind !== 'admitted') throw new Error('Expected one admitted private execution');
  return admission.scope;
}

beforeAll(() => {
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
});

afterAll(async () => {
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = originalGate;
  await other.$disconnect();
  await db.$disconnect();
});

it('admits a human-initiated run only when every private gate is satisfied', async () => {
  const f = await fixture();
  const admission = await boundary.start(f.input);
  if (admission?.kind !== 'admitted') throw new Error('Expected one admitted private execution');
  expect(admission.tools.map((tool) => tool.name)).toEqual([f.config.tool.name]);
  const run = await db.aiRun.findUniqueOrThrow({ where: { id: admission.scope.executionId } });
  expect(run).toMatchObject({
    principalKind: 'human_initiated',
    actorUserId: f.user.userId,
    policyIdentity: 'human-initiated:live:v1',
  });
  // Replaying the same source message preserves identity and never re-admits.
  await expect(boundary.start(f.input)).resolves.toEqual({
    kind: 'replay',
    executionId: admission.scope.executionId,
  });
});

it('denies by default: global gate, capability, permission, membership and tenant status', async () => {
  const f = await fixture();
  try {
    env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = false;
    await expect(boundary.start(f.input)).resolves.toBeUndefined();
  } finally {
    env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
  }

  const noCapability = await fixture({ capability: false });
  await expect(boundary.start(noCapability.input)).resolves.toBeUndefined();

  const noPermission = await fixture({ permissions: [TENANT_CRM_WRITE_PERMISSION_SLUG] });
  await expect(boundary.start(noPermission.input)).resolves.toBeUndefined();

  const suspended = await fixture();
  await db.tenantMembership.update({
    where: { id: suspended.user.membershipId },
    data: { status: 'suspended' },
  });
  await expect(boundary.start(suspended.input)).resolves.toBeUndefined();

  const inactiveTenant = await fixture();
  await db.tenant.update({
    where: { id: inactiveTenant.tenantId },
    data: { status: TenantStatus.inactive },
  });
  await expect(boundary.start(inactiveTenant.input)).resolves.toBeUndefined();
});

it('rejects a principal acting outside the tenant that owns the conversation and configuration', async () => {
  const a = await fixture();
  const b = await fixture();
  // Same actor id, but the conversation/agent/topic belong to another tenant.
  await expect(
    boundary.start({ ...b.input, principal: { kind: 'human_initiated', actorUserId: a.user.userId } }),
  ).resolves.toBeUndefined();
  // Mixed resources across tenants are never admitted.
  await expect(
    boundary.start({ ...a.input, agentId: b.config.agent.id }),
  ).resolves.toBeUndefined();
});

it('executes a tenant-scoped adapter inside the run transaction and blocks foreign contacts', async () => {
  const [f, other] = await Promise.all([fixture(), fixture()]);
  const scope = await open(f);
  await expect(boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: { name: 'Updated in tenant' } })).resolves.toEqual(
    { updated: true },
  );
  expect(await db.citizen.findUniqueOrThrow({ where: { id: f.conversation.citizen.id } })).toMatchObject({
    name: 'Updated in tenant',
  });
  const call = await db.aiToolCall.findFirstOrThrow({ where: { runId: scope.executionId } });
  expect(call).toMatchObject({ status: 'completed', invocationOrdinal: 1 });

  await expect(
    boundary.invoke(
      scope,
      2,
      {
        id: 'p2',
        name: f.config.tool.name,
        input: { citizenId: other.conversation.citizen.id, name: 'Foreign mutation' },
      },
    ),
  ).resolves.toMatchObject({ reason: 'resource_outside_execution' });
  expect(
    await db.citizen.findUniqueOrThrow({ where: { id: other.conversation.citizen.id } }),
  ).toMatchObject({ name: 'Tenant contact' });
});

it('never exceeds the actor domain permissions even when the tool is bound', async () => {
  const f = await fixture({ permissions: [TENANT_AI_EXECUTION_PERMISSION_SLUG] });
  const scope = await open(f);
  await expect(
    boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: { name: 'Escalated' } }),
  ).resolves.toMatchObject({ reason: 'permission_denied' });
  expect(
    await db.citizen.findUniqueOrThrow({ where: { id: f.conversation.citizen.id } }),
  ).toMatchObject({ name: 'Tenant contact' });
  const call = await db.aiToolCall.findFirstOrThrow({ where: { runId: scope.executionId } });
  expect(call).toMatchObject({
    status: 'blocked',
    decisionReason: 'permission_denied',
    invocationOrdinal: 1,
  });
});

it('stops a running private execution when live delegation is revoked', async () => {
  const f = await fixture();
  const scope = await open(f);
  await db.tenantRolePermission.deleteMany({
    where: { tenantRoleId: f.user.roleId, permissionId: { in: f.user.permissionIds } },
  });
  await expect(
    boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: { name: 'Too late' } }),
  ).resolves.toMatchObject({ reason: 'execution_unavailable' });
  const run = await db.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
  expect(run.status).toBe('skipped');
  expect(run.stopReason).toBe('authority_changed');
  expect(await db.aiToolCall.count({ where: { runId: scope.executionId } })).toBe(0);
  expect(await db.citizen.findUniqueOrThrow({ where: { id: f.conversation.citizen.id } })).toMatchObject({
    name: 'Tenant contact',
  });
});

it('rolls back the invocation receipt when the domain effect fails', async () => {
  const f = await fixture();
  // Bind a closeTicket handler that has no active ticket: the adapter throws and
  // the receipt must not survive as a completed invocation.
  await db.aiTool.update({
    where: { id: f.config.tool.id },
    data: { internalKey: 'closeTicket', inputSchema: { type: 'object', properties: {} } },
  });
  const scope = await open(f);
  await expect(
    boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: {} }),
  ).rejects.toBeTruthy();
  expect(await db.aiToolCall.count({ where: { runId: scope.executionId } })).toBe(0);
});

it('recovers an abandoned run without replaying confirmed effects or resetting budgets', async () => {
  const f = await fixture();
  const scope = await open(f);
  await boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: { name: 'Confirmed' } });
  const run = await db.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
  await db.aiToolCall.create({
    data: {
      runId: run.id,
      toolId: f.config.tool.id,
      toolName: f.config.tool.name,
      invocationOrdinal: 2,
      attemptToken: scope.attemptToken,
      requestHash: 'a'.repeat(64),
      status: 'running',
    },
  });
  await db.$executeRaw`UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${run.id}::uuid`;

  const outcomes = await new AiRunRecovery(db).recoverAbandoned({ limit: 500 });
  expect(outcomes).toContainEqual({
    kind: 'contained',
    runId: run.id,
    stopReason: 'lease_lost_recovered',
    failedToolCalls: 1,
  });

  const recovered = await db.aiRun.findUniqueOrThrow({ where: { id: run.id } });
  expect(recovered).toMatchObject({
    status: 'failed',
    stopReason: 'lease_lost_recovered',
    maxToolCalls: run.maxToolCalls,
    attemptToken: run.attemptToken,
    configurationDigest: run.configurationDigest,
    steps: run.steps,
    deadline: run.deadline,
  });
  const calls = await db.aiToolCall.findMany({
    where: { runId: run.id },
    orderBy: { invocationOrdinal: 'asc' },
    select: { invocationOrdinal: true, status: true, errorMessage: true, requestHash: true },
  });
  expect(calls[0]).toMatchObject({ invocationOrdinal: 1, status: 'completed', requestHash: expect.any(String) });
  expect(calls[1]).toMatchObject({
    invocationOrdinal: 2,
    status: 'failed',
    errorMessage: 'abandoned_attempt',
  });
  // A terminal run is never re-recovered or returned to running.
  const again = await new AiRunRecovery(db).recoverAbandoned({ limit: 500 });
  expect(again.some((entry) => entry.runId === run.id)).toBe(false);
});

it('quarantines abandoned evidence that cannot be classified safely', async () => {
  const f = await fixture();
  const scope = await open(f);
  const run = await db.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
  await db.aiToolCall.create({
    data: {
      runId: run.id,
      toolId: f.config.tool.id,
      toolName: f.config.tool.name,
      invocationOrdinal: 1,
      attemptToken: scope.attemptToken,
      requestHash: 'b'.repeat(64),
      status: 'running',
      outputPayload: { forged: true },
    },
  });
  await db.$executeRaw`UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${run.id}::uuid`;

  const outcomes = await new AiRunRecovery(db).recoverAbandoned({ limit: 500 });
  expect(outcomes).toContainEqual({
    kind: 'quarantined',
    runId: run.id,
    reason: 'quarantined_insufficient_evidence',
  });
  const quarantined = await db.aiRun.findUniqueOrThrow({ where: { id: run.id } });
  expect(quarantined).toMatchObject({
    status: 'failed',
    stopReason: 'quarantined_insufficient_evidence',
  });
  const call = await db.aiToolCall.findFirstOrThrow({ where: { runId: run.id } });
  expect(call).toMatchObject({ status: 'failed', errorMessage: 'quarantined_insufficient_evidence' });
});

it('expires an abandoned attempt on replay without changing its identity', async () => {
  const f = await fixture();
  const scope = await open(f);
  await db.$executeRaw`UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${scope.executionId}::uuid`;
  await expect(boundary.start(f.input)).resolves.toEqual({
    kind: 'replay',
    executionId: scope.executionId,
  });
  const run = await db.aiRun.findUniqueOrThrow({ where: { id: scope.executionId } });
  expect(run).toMatchObject({ status: 'failed', stopReason: 'lease_lost' });
  expect(run.attemptToken).toBe(scope.attemptToken);
});

it('never binds a platform-owned tool into a tenant execution', async () => {
  const f = await fixture();
  const platformTool = await db.aiTool.create({
    data: {
      name: `platform_${randomUUID().replace(/-/g, '')}`,
      description: 'Platform tool that must not cross the tenant boundary',
      kind: 'internal',
      type: 'internal',
      internalKey: 'updateCitizenProfile',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
      ownerScope: 'platform_historical',
    },
  });
  // The physical guard rejects binding a platform tool to a tenant topic, so
  // the cross-owner binding cannot even be stored. The application layer also
  // filters by owner, as proven by the admitted tool list below.
  await expect(
    db.aiTopicTool.create({ data: { topicId: f.config.topic.id, toolId: platformTool.id } }),
  ).rejects.toBeTruthy();

  const admission = await boundary.start(f.input);
  if (admission?.kind !== 'admitted') throw new Error('Expected one admitted private execution');
  expect(admission.tools.map((tool) => tool.name)).toEqual([f.config.tool.name]);
  await expect(
    boundary.invoke(admission.scope, 1, {
      id: 'p1',
      name: platformTool.name,
      input: { name: 'Cross-tenant mutation' },
    }),
  ).resolves.toMatchObject({ reason: 'binding_unavailable' });
  expect(
    await db.citizen.findUniqueOrThrow({ where: { id: f.conversation.citizen.id } }),
  ).toMatchObject({ name: 'Tenant contact' });
});

it('fences a stale attempt across two independent connections', async () => {
  const f = await fixture();
  const scope = await open(f);
  await db.$executeRaw`UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${scope.executionId}::uuid`;

  // While another live connection holds the row, recovery must skip it instead
  // of double-recovering the same execution.
  let acquired!: () => void;
  const lockHeld = new Promise<void>((resolve) => (acquired = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const holder = other.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM ai_runs WHERE id = ${scope.executionId}::uuid FOR UPDATE`;
    acquired();
    await gate;
  });
  await lockHeld;
  const skipped = await new AiRunRecovery(db).recoverAbandoned({ limit: 500 });
  expect(skipped.some((entry) => entry.runId === scope.executionId)).toBe(false);
  release();
  await holder;

  const fenced = await new AiRunRecovery(db).recoverAbandoned({ limit: 500 });
  expect(fenced).toContainEqual({
    kind: 'contained',
    runId: scope.executionId,
    stopReason: 'lease_lost_recovered',
    failedToolCalls: 0,
  });

  // The original attempt can no longer commit an effect or a fresh receipt.
  await expect(
    boundary.invoke(scope, 1, { id: 'p1', name: f.config.tool.name, input: { name: 'Stale' } }),
  ).resolves.toMatchObject({ reason: 'execution_unavailable' });
  expect(await db.aiToolCall.count({ where: { runId: scope.executionId } })).toBe(0);
  expect(
    await db.citizen.findUniqueOrThrow({ where: { id: f.conversation.citizen.id } }),
  ).toMatchObject({ name: 'Tenant contact' });
});
