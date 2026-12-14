import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTenantAiRouter } from '../../routes/tenant-ai.routes';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import type { AiExecutionDispatcher } from '../../services/ai/ai-execution-producer.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import { env } from '../../config/env.config';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.1B — authenticated manual execution producer over HTTP.
 *
 * Real PostgreSQL, real JWT/session/tenant-context middleware and the real
 * router. The durable consumer is a recorded fake: this suite proves the
 * transport and its denials, not a workflow runtime.
 */

const admin = new PrismaClient();
const database = `nexo_ai_producer_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/ai';
const EXECUTE = 'tenant.ai.execution';
const originalGate = env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;

let db: PrismaClient;
let app: Application;
let appWithoutConsumer: Application;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

interface Graph {
  agentId: string;
  topicId: string;
  promptId: string;
  lineId: string;
  conversationId: string;
  messageId: string;
  secondMessageId: string;
}

const graphs: Record<'A' | 'B' | 'D', Graph> = {} as never;
const dispatched: Array<{ tenantId: string; executionId: string; correlationId: string }> = [];

const dispatcher: AiExecutionDispatcher = {
  submit: async (input) => {
    dispatched.push(input);
  },
};

function tokenFor(user: { id: string; email: string; fullName: string | null }, sessionId?: string) {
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

async function grant(
  tenantId: string,
  userId: string,
  slugs: string[],
  status: TenantMembershipStatus = TenantMembershipStatus.active,
): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status, joinedAt: new Date() },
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

async function makeTenant(key: string, status: TenantStatus): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeGraph(tenantId: string): Promise<Graph> {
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
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${suffix}`,
      displayName: 'Tenant line',
      agentId: agent.id,
      aiEnabled: true,
      isDefault: true,
    },
  });
  const citizen = await db.citizen.create({
    data: {
      tenantId,
      phone: `+52${suffix.replace(/\D/g, '').slice(0, 10)}`,
      name: 'Tenant contact',
    },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: line.id,
      meta: { create: { tenantId, communicationLineId: line.id } },
    },
  });
  const message = await db.message.create({
    data: { conversationId: conversation.id, tenantId, direction: 'inbound', body: 'help' },
  });
  const secondMessage = await db.message.create({
    data: { conversationId: conversation.id, tenantId, direction: 'inbound', body: 'again' },
  });
  return {
    agentId: agent.id,
    topicId: topic.id,
    promptId: prompt.id,
    lineId: line.id,
    conversationId: conversation.id,
    messageId: message.id,
    secondMessageId: secondMessage.id,
  };
}

async function enableCapability(tenantId: string, userId: string): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'ai_execution',
      enabled: true,
      enabledAt: new Date(),
      enabledBy: userId,
    },
  });
}

function post(
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  body?: object,
  target: Application = app,
) {
  const call = request(target).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function get(
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  target: Application = app,
) {
  const call = request(target).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

beforeAll(async () => {
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  const mount = (withConsumer: boolean) =>
    createTestApp((_app, router) => {
      const session = requireActiveSession(db as PrismaService);
      router.use((req, res, next) => {
        void session(req, res, next);
      });
      router.use(
        BASE,
        createTenantAiRouter({
          contexts,
          prisma: db as PrismaService,
          capabilities: new TenantCapabilityService(db as PrismaService),
          ...(withConsumer ? { executionDispatcher: dispatcher } : {}),
        }),
      );
    });
  app = mount(true);
  appWithoutConsumer = mount(false);

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);

  graphs.A = await makeGraph(tenants.A);
  graphs.B = await makeGraph(tenants.B);
  graphs.D = await makeGraph(tenants.D);

  const executorA = await makeUser('executorA');
  await grant(tenants.A, executorA.id, [EXECUTE]);
  await enableCapability(tenants.A, executorA.id);

  const executorB = await makeUser('executorB');
  await grant(tenants.B, executorB.id, [EXECUTE]);
  await enableCapability(tenants.B, executorB.id);

  const readerA = await makeUser('readerA');
  await grant(tenants.A, readerA.id, []);

  const dual = await makeUser('dual');
  await grant(tenants.A, dual.id, [EXECUTE]);
  await grant(tenants.B, dual.id, [EXECUTE]);

  const ownerA = await makeUser('ownerA');
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, ownerA.id));

  const noMembership = await makeUser('noMembership');

  const revoked = await makeUser('revoked');
  await grant(tenants.A, revoked.id, [EXECUTE]);
  const revokedSession = await db.refreshSession.findFirstOrThrow({
    where: { userId: revoked.id },
  });
  await db.refreshSession.update({
    where: { id: revokedSession.id },
    data: { revokedAt: new Date() },
  });

  const suspendedMembership = await makeUser('suspendedMembership');
  await grant(tenants.A, suspendedMembership.id, [EXECUTE], TenantMembershipStatus.suspended);

  const actorC = await makeUser('actorC');
  await grant(tenants.C, actorC.id, [EXECUTE]);

  const executorD = await makeUser('executorD');
  await grant(tenants.D, executorD.id, [EXECUTE]);
}, 180_000);

afterAll(async () => {
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  if (admin) await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('POST /executions', () => {
  it('401 with an invalid JWT', async () => {
    const res = await request(app)
      .post(`${BASE}/executions`)
      .set('Authorization', 'Bearer not-a-jwt')
      .set('X-Tenant-ID', tenants.A)
      .send({ messageId: graphs.A.messageId });
    expect(res.status).toBe(401);
  });

  it('401 with a revoked session', async () => {
    const res = await post(`${BASE}/executions`, actors.revoked, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(401);
    expect(res.body.code).toMatch(/session/);
  });

  it('403 without a membership in the selected tenant', async () => {
    const res = await post(`${BASE}/executions`, actors.noMembership, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('403 for a suspended tenant', async () => {
    const res = await post(`${BASE}/executions`, actors.actorC, tenants.C, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('403 for a suspended membership', async () => {
    const res = await post(`${BASE}/executions`, actors.suspendedMembership, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(403);
  });

  it('403 for an Owner without the execution permission', async () => {
    const res = await post(`${BASE}/executions`, actors.ownerA, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('403 for a member without the execution permission', async () => {
    const res = await post(`${BASE}/executions`, actors.readerA, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(403);
  });

  it('400 on mass assignment of authority fields', async () => {
    const before = dispatched.length;
    for (const field of [
      { tenantId: tenants.B },
      { actorId: actors.executorB.id },
      { permissions: [EXECUTE] },
      { capabilities: ['ai_execution'] },
      { scope: { kind: 'tenant', tenantId: tenants.B } },
      { principal: { kind: 'human_initiated', actorUserId: actors.executorB.id } },
      { toolName: 'createCitizen' },
    ]) {
      const res = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
        messageId: graphs.A.messageId,
        ...field,
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(dispatched.length).toBe(before);
  });

  it('202 admits exactly once, dispatches durably and returns an allowlisted DTO', async () => {
    const res = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.messageId,
    });
    expect(res.status).toBe(202);
    expect(Object.keys(res.body)).toEqual(['success', 'data']);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual([
      'correlationId',
      'executionId',
      'replay',
      'status',
      'statusUrl',
    ]);
    // Durable admission: the intent exists before any worker claims it. No
    // `running` row represents unclaimed work.
    expect(res.body.data).toMatchObject({ status: 'pending', replay: false });
    expect(dispatched.at(-1)).toMatchObject({
      tenantId: tenants.A,
      executionId: res.body.data.executionId,
    });

    const run = await db.aiRun.findUniqueOrThrow({ where: { id: res.body.data.executionId } });
    expect(run).toMatchObject({
      principalKind: 'human_initiated',
      actorUserId: actors.executorA.id,
      sourceMessageId: graphs.A.messageId,
      status: 'pending',
      attemptToken: null,
      leaseUntil: null,
    });
  });

  it('replays the same admitted execution instead of admitting twice', async () => {
    const first = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.secondMessageId,
    });
    expect(first.status).toBe(202);
    const second = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.secondMessageId,
    });
    expect(second.status).toBe(202);
    expect(second.body.data).toMatchObject({
      executionId: first.body.data.executionId,
      replay: true,
    });
    expect(
      await db.aiRun.count({ where: { sourceMessageId: graphs.A.secondMessageId } }),
    ).toBe(1);
  });

  it('scopes a dual-membership user to the selected tenant', async () => {
    // A fresh message: replay identity is bound to the original actor.
    const freshA = await db.message.create({
      data: {
        conversationId: graphs.A.conversationId,
        tenantId: tenants.A,
        direction: 'inbound',
        body: 'dual user',
      },
    });
    const inA = await post(`${BASE}/executions`, actors.dual, tenants.A, {
      messageId: freshA.id,
    });
    expect(inA.status).toBe(202);
    const bMessageWithA = await post(`${BASE}/executions`, actors.dual, tenants.A, {
      messageId: graphs.B.messageId,
    });
    expect(bMessageWithA.status).toBe(404);
    const inB = await post(`${BASE}/executions`, actors.dual, tenants.B, {
      messageId: graphs.B.messageId,
    });
    expect(inB.status).toBe(202);
    expect(inB.body.data.executionId).not.toBe(inA.body.data.executionId);
  });

  it('returns the same opaque 404 for a foreign and a missing message', async () => {
    const foreign = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.B.messageId,
    });
    const missing = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: randomUUID(),
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(foreign.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects a foreign agent reference and a mismatched conversation', async () => {
    const foreignAgent = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.messageId,
      agentId: graphs.B.agentId,
    });
    expect(foreignAgent.status).toBe(404);
    const mismatch = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.messageId,
      conversationId: graphs.B.conversationId,
    });
    expect(mismatch.status).toBe(404);
  });

  it('503 without a durable consumer and creates no run row', async () => {
    const before = await db.aiRun.count();
    const res = await post(
      `${BASE}/executions`,
      actors.executorA,
      tenants.A,
      { messageId: graphs.A.messageId },
      appWithoutConsumer,
    );
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'EXECUTION_CONSUMER_UNAVAILABLE' });
    expect(await db.aiRun.count()).toBe(before);
  });

  it('403 when the global gate is disabled', async () => {
    env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = false;
    try {
      const res = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
        messageId: graphs.A.messageId,
      });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FEATURE_UNAVAILABLE' });
    } finally {
      env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
    }
  });

  it('403 when the tenant capability is not enabled', async () => {
    const res = await post(`${BASE}/executions`, actors.executorD, tenants.D, {
      messageId: graphs.D.messageId,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'FEATURE_UNAVAILABLE' });
  });
});

describe('GET /executions/:id and cancel', () => {
  let executionId: string;

  beforeAll(async () => {
    const res = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.messageId,
    });
    if (res.status !== 202) throw new Error(`Expected admission, got ${res.status}`);
    executionId = res.body.data.executionId;
  });

  it('returns a secret-free status DTO to its owner', async () => {
    const res = await get(`${BASE}/executions/${executionId}`, actors.executorA, tenants.A);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual([
      'correlationId',
      'createdAt',
      'executionId',
      'finishedAt',
      'sourceMessageId',
      'status',
      'statusUrl',
      'stopReason',
    ]);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('attemptToken');
    expect(serialized).not.toContain('leaseUntil');
    expect(serialized).not.toContain('configurationDigest');
    expect(serialized).not.toContain('policyIdentity');
    expect(serialized).not.toContain('promptSnapshot');
  });

  it('returns an opaque 404 for a foreign read', async () => {
    const res = await get(`${BASE}/executions/${executionId}`, actors.executorB, tenants.B);
    expect(res.status).toBe(404);
    const missing = await get(`${BASE}/executions/${randomUUID()}`, actors.executorB, tenants.B);
    expect(res.body).toEqual(missing.body);
  });

  it('returns an opaque 404 for a foreign cancel', async () => {
    const res = await post(`${BASE}/executions/${executionId}/cancel`, actors.executorB, tenants.B, {});
    expect(res.status).toBe(404);
  });

  it('cancels once, then reports the terminal state', async () => {
    const first = await post(`${BASE}/executions/${executionId}/cancel`, actors.executorA, tenants.A, {});
    expect(first.status).toBe(202);
    expect(first.body.data).toMatchObject({ status: 'skipped', stopReason: 'cancelled' });
    const second = await post(`${BASE}/executions/${executionId}/cancel`, actors.executorA, tenants.A, {});
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'EXECUTION_TERMINAL' });
  });

  it('does not project a structured model response as a summary', async () => {
    const res = await post(`${BASE}/executions`, actors.executorA, tenants.A, {
      messageId: graphs.A.secondMessageId,
    });
    const id = res.body.data.executionId;
    await db.aiRun.update({
      where: { id },
      data: {
        status: 'failed',
        finishedAt: new Date(),
        modelResponse: JSON.stringify({ toolArgs: { secret: 'SENTINEL_TOOL_ARG' } }),
        errorMessage: 'SENTINEL_INTERNAL_ERROR',
      },
    });
    const result = await get(`${BASE}/executions/${id}/result`, actors.executorA, tenants.A);
    expect(result.status).toBe(200);
    expect(result.body.data.summary).toBeNull();
    expect(result.body.data.truncated).toBe(true);
    expect(JSON.stringify(result.body)).not.toContain('SENTINEL_');
  });
});
