import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { AgentRegistry } from '../../ai/registry/agent.registry';
import { WhatsAppLineConfigResolver } from '../../services/whatsapp/whatsapp-line-config.resolver';
import { createTenantAiRouter } from '../../routes/tenant-ai.routes';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8B — AI configuration ownership on real PostgreSQL.
 *
 * Two tenants, a dual-membership user and the historical partition. Proves:
 * owner scope coherence, cross-parent rejection, immutable ownership,
 * contextual uniqueness, line binding, execution evidence integrity,
 * contextualized registries and the tenant HTTP boundary.
 */
const admin = new PrismaClient();
const database = `nexo_ai_ownership_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/ai';
const READ = 'tenant.ai.configuration.read';
const MANAGE = 'tenant.ai.configuration.manage';

let db: PrismaClient;
let app: Application;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

function tokenFor(user: { id: string; email: string; fullName: string | null }, sessionId?: string) {
  return `Bearer ${signAccessToken(
    { id: user.id, email: user.email, fullName: user.fullName, roles: [] },
    sessionId,
  )}`;
}

async function makeUser(key: string, sessionId?: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, token: tokenFor(user, sessionId) };
  actors[key] = actor;
  return actor;
}

async function makeSession(userId: string, revoked = false): Promise<string> {
  const jti = randomUUID();
  await db.refreshSession.create({
    data: {
      userId,
      deviceId: `device-${randomUUID()}`,
      jti,
      tokenHash: `hash-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      ...(revoked ? { revokedAt: new Date() } : {}),
    },
  });
  return jti;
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

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function patch(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).patch(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

const ids: Record<string, string> = {};
const lineIds: Record<string, string> = {};

async function createConfig(
  owner: 'A' | 'B' | 'legacy',
  kind: 'agent' | 'topic' | 'prompt' | 'tool',
  extra: Record<string, unknown> = {},
): Promise<string> {
  const tenantId = owner === 'legacy' ? null : tenants[owner];
  const ownerScope = owner === 'legacy' ? 'platform_historical' : 'tenant';
  const suffix = randomUUID().slice(0, 8);
  if (kind === 'agent') {
    const row = await db.aiAgent.create({
      data: {
        slug: `agent-${suffix}`,
        name: `Agent ${suffix}`,
        provider: 'openai',
        model: 'test-model',
        ownerScope,
        tenantId,
        ...extra,
      },
    });
    return row.id;
  }
  if (kind === 'topic') {
    const row = await db.aiTopic.create({
      data: { slug: `topic-${suffix}`, name: `Topic ${suffix}`, ownerScope, tenantId, ...extra },
    });
    return row.id;
  }
  if (kind === 'prompt') {
    const row = await db.aiPrompt.create({
      data: {
        name: `Prompt ${suffix}`,
        content: `content ${suffix}`,
        ownerScope,
        tenantId,
        ...extra,
      },
    });
    return row.id;
  }
  const row = await db.aiTool.create({
    data: {
      name: `tool-${suffix}`,
      description: 'tool',
      kind: 'internal',
      internalKey: 'createCitizen',
      ownerScope,
      tenantId,
      ...extra,
    },
  });
  return row.id;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  app = createTestApp((_app, router) => {
    const session = requireActiveSession(db as PrismaService);
    router.use((req, res, next) => {
      void session(req, res, next);
    });
    router.use(
      '/api/v1/tenant/ai',
      createTenantAiRouter({
        contexts,
        prisma: db as PrismaService,
        capabilities: new TenantCapabilityService(db as PrismaService),
      }),
    );
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);

  const readerASession = await makeSession((await makeUser('readerA')).id);
  actors.readerA.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.readerA.id } }),
    readerASession,
  );
  await grant(tenants.A, actors.readerA.id, [READ]);

  const writerASession = await makeSession((await makeUser('writerA')).id);
  actors.writerA.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.writerA.id } }),
    writerASession,
  );
  await grant(tenants.A, actors.writerA.id, [READ, MANAGE]);

  const readerBSession = await makeSession((await makeUser('readerB')).id);
  actors.readerB.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.readerB.id } }),
    readerBSession,
  );
  await grant(tenants.B, actors.readerB.id, [READ, MANAGE]);

  const dualSession = await makeSession((await makeUser('dual')).id);
  actors.dual.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.dual.id } }),
    dualSession,
  );
  await grant(tenants.A, actors.dual.id, [READ, MANAGE]);
  await grant(tenants.B, actors.dual.id, [READ, MANAGE]);

  const ownerSession = await makeSession((await makeUser('ownerA')).id);
  actors.ownerA.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.ownerA.id } }),
    ownerSession,
  );
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));

  const suspendedSession = await makeSession((await makeUser('suspendedA')).id);
  actors.suspendedA.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.suspendedA.id } }),
    suspendedSession,
  );
  await grant(
    tenants.A,
    actors.suspendedA.id,
    [READ, MANAGE],
    TenantMembershipStatus.suspended,
  );

  const suspendedTenantSession = await makeSession((await makeUser('writerC')).id);
  actors.writerC.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.writerC.id } }),
    suspendedTenantSession,
  );
  await grant(tenants.C, actors.writerC.id, [READ, MANAGE]);

  const revokedSession = await makeSession((await makeUser('revoked')).id, true);
  actors.revoked.token = tokenFor(
    await db.user.findUniqueOrThrow({ where: { id: actors.revoked.id } }),
    revokedSession,
  );
  await grant(tenants.A, actors.revoked.id, [READ, MANAGE]);

  // ── AI configuration graph ────────────────────────────────────────────────
  ids.agentA = await createConfig('A', 'agent');
  ids.agentB = await createConfig('B', 'agent');
  ids.agentLegacy = await createConfig('legacy', 'agent');
  ids.topicA = await createConfig('A', 'topic');
  ids.topicB = await createConfig('B', 'topic');
  ids.topicLegacy = await createConfig('legacy', 'topic');
  ids.promptA = await createConfig('A', 'prompt', { topicId: ids.topicA });
  ids.promptB = await createConfig('B', 'prompt', { topicId: ids.topicB });
  ids.promptLegacy = await createConfig('legacy', 'prompt', { topicId: ids.topicLegacy });
  ids.promptAGlobal = await createConfig('A', 'prompt');
  ids.toolA = await createConfig('A', 'tool');
  ids.toolB = await createConfig('B', 'tool');
  ids.toolLegacy = await createConfig('legacy', 'tool');
  const catalog = await db.aiTool.create({
    data: {
      name: `catalog-${randomUUID().slice(0, 8)}`,
      description: 'catalog',
      kind: 'internal',
      internalKey: 'getWeeklyEvents',
      ownerScope: 'platform_catalog',
    },
  });
  ids.toolCatalog = catalog.id;

  ids.agentTopicA = (
    await db.aiAgentTopic.create({
      data: { agentId: ids.agentA, topicId: ids.topicA, promptId: ids.promptA },
    })
  ).id;
  await db.aiAgentTopic.create({
    data: { agentId: ids.agentLegacy, topicId: ids.topicLegacy, promptId: ids.promptLegacy },
  });
  await db.aiTopicTool.create({ data: { topicId: ids.topicA, toolId: ids.toolA } });

  // Lines: private A/B, historical, and a tenant B default.
  const lineA = await db.communicationLine.create({
    data: {
      tenantId: tenants.A,
      externalIdentifier: `line-a-${randomUUID()}`,
      displayName: 'Line A',
      agentId: ids.agentA,
      aiEnabled: true,
      whatsappPhoneNumberId: `pn-${randomUUID()}`,
      whatsappAccessToken: 'ciphertext-access-token-A',
      whatsappAppSecret: 'ciphertext-app-secret-A',
      metadata: { verifyToken: 'plain-verify-token-A', webhookSecret: 'plain-webhook-A' },
    },
  });
  lineIds.A = lineA.id;
  const lineB = await db.communicationLine.create({
    data: {
      tenantId: tenants.B,
      externalIdentifier: `line-b-${randomUUID()}`,
      displayName: 'Line B',
      agentId: ids.agentB,
      aiEnabled: true,
      isDefault: true,
    },
  });
  lineIds.B = lineB.id;
  const lineLegacy = await db.communicationLine.create({
    data: {
      externalIdentifier: `line-h-${randomUUID()}`,
      displayName: 'Line Historical',
      agentId: ids.agentLegacy,
      aiEnabled: true,
    },
  });
  lineIds.legacy = lineLegacy.id;

  // Execution evidence for integrity tests.
  const citizenA = await db.citizen.create({
    data: { tenantId: tenants.A, phone: `+52${randomUUID().replace(/\D/g, '').slice(0, 10)}` },
  });
  const citizenB = await db.citizen.create({
    data: { tenantId: tenants.B, phone: `+52${randomUUID().replace(/\D/g, '').slice(0, 10)}` },
  });
  const conversationA = await db.conversation.create({
    data: { tenantId: tenants.A, citizenId: citizenA.id, communicationLineId: lineA.id },
  });
  ids.runA = (
    await db.aiRun.create({
      data: {
        conversationId: conversationA.id,
        citizenId: citizenA.id,
        communicationLineId: lineA.id,
        agentId: ids.agentA,
        topicId: ids.topicA,
        promptId: ids.promptA,
        provider: 'openai',
        model: 'test-model',
        inputMessage: 'in',
        promptSnapshot: 'snap',
      },
    })
  ).id;
  ids.citizenA = citizenA.id;
  ids.citizenB = citizenB.id;
  ids.conversationA = conversationA.id;
}, 180_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('historical partition is preserved and is not a catalogue', () => {
  it('01. legacy rows keep their data and are classified historical, not platform catalogue', async () => {
    const agent = await db.aiAgent.findUniqueOrThrow({ where: { id: ids.agentLegacy } });
    expect(agent.ownerScope).toBe('platform_historical');
    expect(agent.tenantId).toBeNull();
    const tool = await db.aiTool.findUniqueOrThrow({ where: { id: ids.toolLegacy } });
    expect(tool.ownerScope).toBe('platform_historical');
  });

  it('02. historical agent resolves only inside the historical partition', async () => {
    const registry = new AgentRegistry(db as PrismaService);
    const line = await db.communicationLine.findUniqueOrThrow({ where: { id: lineIds.legacy } });
    const resolved = await registry.resolveLineAgent({
      owner: { kind: 'platform-historical' },
      channel: 'whatsapp',
      externalIdentifier: line.externalIdentifier,
    });
    expect(resolved?.agent.id).toBe(ids.agentLegacy);

    const tenantResolved = await registry.resolveLineAgent({
      owner: { kind: 'tenant', tenantId: tenants.A },
      channel: 'whatsapp',
      externalIdentifier: line.externalIdentifier,
    });
    expect(tenantResolved).toBeUndefined();
  });

  it('03. tenant registry never selects another tenant line or the default fallback', async () => {
    const registry = new AgentRegistry(db as PrismaService);
    const lineB = await db.communicationLine.findUniqueOrThrow({ where: { id: lineIds.B } });
    expect(
      await registry.resolveLineAgent({
        owner: { kind: 'tenant', tenantId: tenants.A },
        channel: 'whatsapp',
        externalIdentifier: lineB.externalIdentifier,
      }),
    ).toBeUndefined();
    // No external identifier: tenant B has the only default line. Neither
    // tenant A nor the historical partition may get it.
    expect(
      await registry.resolveLineAgent({
        owner: { kind: 'tenant', tenantId: tenants.A },
        channel: 'whatsapp',
      }),
    ).toBeUndefined();
    expect(
      await registry.resolveLineAgent({
        owner: { kind: 'platform-historical' },
        channel: 'whatsapp',
      }),
    ).toBeUndefined();
    expect(
      (
        await registry.resolveLineAgent({
          owner: { kind: 'tenant', tenantId: tenants.B },
          channel: 'whatsapp',
        })
      )?.agent.id,
    ).toBe(ids.agentB);
  });
});

describe('physical ownership integrity', () => {
  it('03b. line resolver honours the owner constraint (AIR-02)', async () => {
    const resolver = new WhatsAppLineConfigResolver(db as PrismaService);
    const lineA = await db.communicationLine.findUniqueOrThrow({ where: { id: lineIds.A } });
    await expect(
      resolver.resolve({
        tenantId: null,
        lineExternalIdentifier: lineA.externalIdentifier,
        allowDefault: false,
        bypassCache: true,
      }),
    ).rejects.toThrow(/No communication line resolved/);
    const resolved = await resolver.resolve({
      tenantId: tenants.A,
      lineExternalIdentifier: lineA.externalIdentifier,
      allowDefault: false,
      bypassCache: true,
    });
    expect(resolved.lineId).toBe(lineIds.A);
    await expect(
      resolver.resolve({ tenantId: null, allowDefault: true, bypassCache: true }),
    ).rejects.toThrow(/No default active/);
  });

  it('04. cross-tenant agent topic is rejected', async () => {
    await expect(
      db.aiAgentTopic.create({
        data: { agentId: ids.agentA, topicId: ids.topicB, promptId: ids.promptB },
      }),
    ).rejects.toThrow(/crosses owners/);
  });

  it('05. foreign global prompt is rejected for a tenant agent', async () => {
    const promptBGlobal = await createConfig('B', 'prompt');
    await expect(
      db.aiAgentTopic.create({
        data: { agentId: ids.agentA, topicId: ids.topicA, promptId: promptBGlobal },
      }),
    ).rejects.toThrow(/prompt crosses owners/);
  });

  it('06. tenant topic cannot use another tenant tool', async () => {
    await expect(
      db.aiTopicTool.create({ data: { topicId: ids.topicA, toolId: ids.toolB } }),
    ).rejects.toThrow(/crosses owners/);
  });

  it('07. platform catalogue tool binds tenant topics only', async () => {
    await db.aiTopicTool.create({ data: { topicId: ids.topicA, toolId: ids.toolCatalog } });
    await expect(
      db.aiTopicTool.create({ data: { topicId: ids.topicLegacy, toolId: ids.toolCatalog } }),
    ).rejects.toThrow(/non-tenant topic/);
  });

  it('08. a line cannot bind an agent from another owner', async () => {
    await expect(
      db.communicationLine.create({
        data: {
          tenantId: tenants.A,
          externalIdentifier: `cross-${randomUUID()}`,
          displayName: 'Cross',
          agentId: ids.agentB,
        },
      }),
    ).rejects.toThrow(/crosses owners/);
    await expect(
      db.communicationLine.create({
        data: {
          externalIdentifier: `cross-h-${randomUUID()}`,
          displayName: 'Cross H',
          agentId: ids.agentA,
        },
      }),
    ).rejects.toThrow(/crosses owners/);
  });

  it('09. owner cannot be reassigned or flipped', async () => {
    await expect(
      db.aiAgent.update({ where: { id: ids.agentA }, data: { tenantId: tenants.B } }),
    ).rejects.toThrow(/immutable/);
    await expect(
      db.aiAgent.update({
        where: { id: ids.agentA },
        data: { ownerScope: 'platform_historical', tenantId: null },
      }),
    ).rejects.toThrow(/immutable/);
  });

  it('10. tenant scope without tenant fails the coherence check', async () => {
    await expect(
      db.aiAgent.create({
        data: {
          slug: `bad-${randomUUID()}`,
          name: 'Bad',
          provider: 'openai',
          model: 'm',
          ownerScope: 'tenant',
        },
      }),
    ).rejects.toThrow(/owner_tenant_coherence/);
  });

  it('11. platform catalogue cannot carry external configuration', async () => {
    await expect(
      db.aiTool.create({
        data: {
          name: `catalog-bad-${randomUUID()}`,
          description: 'bad',
          kind: 'external',
          externalUrl: 'https://example.test',
          allowlistDomains: ['example.test'],
          ownerScope: 'platform_catalog',
        },
      }),
    ).rejects.toThrow(/platform_catalog_is_internal/);
  });

  it('12. uniqueness is contextual, never global', async () => {
    const slug = `shared-${randomUUID().slice(0, 8)}`;
    await db.aiAgent.create({
      data: {
        slug,
        name: 'A',
        provider: 'openai',
        model: 'm',
        ownerScope: 'tenant',
        tenantId: tenants.A,
      },
    });
    await db.aiAgent.create({
      data: {
        slug,
        name: 'B',
        provider: 'openai',
        model: 'm',
        ownerScope: 'tenant',
        tenantId: tenants.B,
      },
    });
    await expect(
      db.aiAgent.create({
        data: {
          slug,
          name: 'A dup',
          provider: 'openai',
          model: 'm',
          ownerScope: 'tenant',
          tenantId: tenants.A,
        },
      }),
    ).rejects.toThrow(/Unique constraint failed|tenant_id/);
  });

  it('13. execution evidence cannot mix owners', async () => {
    await expect(
      db.aiRun.create({
        data: {
          conversationId: ids.conversationA,
          citizenId: ids.citizenB,
          communicationLineId: lineIds.A,
          agentId: ids.agentA,
          topicId: ids.topicA,
          promptId: ids.promptA,
          provider: 'openai',
          model: 'm',
          inputMessage: 'in',
          promptSnapshot: 'snap',
        },
      }),
    ).rejects.toThrow(/citizen owner mismatch/);
    await expect(
      db.aiRun.create({
        data: {
          conversationId: ids.conversationA,
          citizenId: ids.citizenA,
          communicationLineId: lineIds.A,
          agentId: ids.agentB,
          topicId: ids.topicB,
          promptId: ids.promptB,
          provider: 'openai',
          model: 'm',
          inputMessage: 'in',
          promptSnapshot: 'snap',
        },
      }),
    ).rejects.toThrow(/owner mismatch/);
  });

  it('14. tool call cannot use a foreign tool', async () => {
    await expect(
      db.aiToolCall.create({
        data: { runId: ids.runA, toolId: ids.toolB, toolName: 'tool-b' },
      }),
    ).rejects.toThrow(/crosses owners/);
  });

  it('15. binding parents are immutable', async () => {
    await expect(
      db.aiAgentTopic.update({
        where: { id: ids.agentTopicA },
        data: { topicId: ids.topicB },
      }),
    ).rejects.toThrow(/parents are immutable/);
  });
});

describe('tenant HTTP boundary', () => {
  it('16. missing tenant header is 400 and missing token is 401', async () => {
    expect((await get(`${BASE}/agents`, actors.readerA)).status).toBe(400);
    expect((await get(`${BASE}/agents`, undefined, tenants.A)).status).toBe(401);
  });

  it('17. revoked session is rejected', async () => {
    expect((await get(`${BASE}/agents`, actors.revoked, tenants.A)).status).toBe(401);
  });

  it('18. suspended membership or tenant is denied', async () => {
    expect((await get(`${BASE}/agents`, actors.suspendedA, tenants.A)).status).toBe(403);
    expect((await get(`${BASE}/agents`, actors.writerC, tenants.C)).status).toBe(403);
  });

  it('19. Owner without AI configuration permission is denied', async () => {
    expect((await get(`${BASE}/agents`, actors.ownerA, tenants.A)).status).toBe(403);
  });

  it('20. read permission cannot mutate', async () => {
    expect(
      (await post(`${BASE}/agents`, actors.readerA, tenants.A, {
        slug: `x-${randomUUID()}`,
        name: 'X',
        provider: 'openai',
        model: 'm',
      })).status,
    ).toBe(403);
  });

  it('21. a tenant only lists and reads its own configuration', async () => {
    const listA = await get(`${BASE}/agents?limit=100`, actors.readerA, tenants.A);
    expect(listA.status).toBe(200);
    expect(listA.body.agents.map((a: { id: string }) => a.id)).toContain(ids.agentA);
    expect(listA.body.agents.map((a: { id: string }) => a.id)).not.toContain(ids.agentB);
    expect(listA.body.agents.map((a: { id: string }) => a.id)).not.toContain(ids.agentLegacy);

    expect((await get(`${BASE}/agents/${ids.agentB}`, actors.readerA, tenants.A)).status).toBe(404);
    expect(
      (await patch(`${BASE}/agents/${ids.agentB}`, actors.writerA, tenants.A, { name: 'hijack' }))
        .status,
    ).toBe(404);
  });

  it('22. the dual user is isolated per request', async () => {
    const listA = await get(`${BASE}/agents?limit=100`, actors.dual, tenants.A);
    const listB = await get(`${BASE}/agents?limit=100`, actors.dual, tenants.B);
    expect(listA.status).toBe(200);
    expect(listB.status).toBe(200);
    expect(listA.body.agents.map((a: { id: string }) => a.id)).toContain(ids.agentA);
    expect(listA.body.agents.map((a: { id: string }) => a.id)).not.toContain(ids.agentB);
    expect(listB.body.agents.map((a: { id: string }) => a.id)).toContain(ids.agentB);
    expect(listB.body.agents.map((a: { id: string }) => a.id)).not.toContain(ids.agentA);
  });

  it('23. mass assignment cannot choose the owner', async () => {
    const slug = `mass-${randomUUID()}`;
    const res = await post(`${BASE}/agents`, actors.writerA, tenants.A, {
      slug,
      name: 'Mass',
      provider: 'openai',
      model: 'm',
      tenantId: tenants.B,
      ownerScope: 'platform_historical',
    });
    expect(res.status).toBe(201);
    const row = await db.aiAgent.findFirstOrThrow({ where: { slug } });
    expect(row.tenantId).toBe(tenants.A);
    expect(row.ownerScope).toBe('tenant');
  });

  it('24. line DTOs never expose credential material', async () => {
    const res = await get(`${BASE}/lines`, actors.readerA, tenants.A);
    expect(res.status).toBe(200);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain('ciphertext-access-token-A');
    expect(json).not.toContain('ciphertext-app-secret-A');
    expect(json).not.toContain('plain-verify-token-A');
    expect(json).not.toContain('plain-webhook-A');
    const line = res.body.lines.find((item: { id: string }) => item.id === lineIds.A);
    expect(line.credentials).toEqual({ accessTokenConfigured: true, appSecretConfigured: true });
    expect(line.webhook).toEqual({ verifyTokenConfigured: true, webhookSecretConfigured: true });
    expect(line.tenantId).toBe(tenants.A);
  });

  it('25. line creation and AI execution are not implemented on the tenant surface', async () => {
    expect(
      (
        await post(`${BASE}/lines`, actors.writerA, tenants.A, {
          displayName: 'New',
        })
      ).status,
    ).toBe(404);
    expect((await post(`${BASE}/agents/${ids.agentA}/execute`, actors.writerA, tenants.A, {})).status).toBe(
      404,
    );
  });

  it('17b. line binding accepts an owned agent and rejects a foreign one', async () => {
    const ok = await patch(`${BASE}/lines/${lineIds.A}`, actors.writerA, tenants.A, {
      aiEnabled: true,
      agentId: ids.agentA,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.line.agentId).toBe(ids.agentA);

    const foreign = await patch(`${BASE}/lines/${lineIds.A}`, actors.writerA, tenants.A, {
      agentId: ids.agentB,
    });
    expect(foreign.status).toBe(400);
    const otherLine = await patch(
      `${BASE}/lines/${lineIds.B}`,
      actors.writerA,
      tenants.A,
      { agentId: ids.agentA },
    );
    expect(otherLine.status).toBe(404);
  });
});
