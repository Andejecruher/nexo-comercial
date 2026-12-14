import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../middlewares/errorHandler';
import { createAdminAiRouter } from '../../routes/admin-ai.routes';
import { AuditService } from '../../services/audit.service';
import type { PrismaService } from '../../services/prisma.service';

/**
 * Phase 2.8B — legacy AI administration containment.
 *
 * A global `ai.view`/`ai.create` permission must not become authority over
 * private tenant configuration or tenant line credentials.
 */
const mockAdminUserId = '550e8400-e29b-41d4-a716-446655447890';
const sentinel = 'SYNTHETIC_OUT_OF_BAND_SECRET';
jest.mock('../../middlewares/auth.middleware', () => ({
  authMiddleware: (req: { user?: object }, _res: unknown, next: () => void) => {
    req.user = { id: mockAdminUserId, roles: [] };
    next();
  },
}));
const mockPermissions = ['ai.view', 'ai.create'];
jest.mock('../../services/authorization.service', () => ({
  AuthorizationService: jest.fn().mockImplementation(() => ({
    getUserPermissionSlugs: jest.fn(async () => mockPermissions),
  })),
}));

describe('Legacy AI administration containment', () => {
  const prisma = new PrismaClient();
  const db = prisma as PrismaService;
  const app = express();
  app.use(express.json());
  app.use('/admin/ai', createAdminAiRouter(db));
  app.use(errorHandler);

  const tenantId = randomUUID();
  const historical = { agent: '', topic: '', prompt: '', tool: '', line: '' };
  const priv = { agent: '', topic: '', prompt: '', tool: '', line: '' };

  beforeAll(async () => {
    await prisma.user.create({ data: {
      id: mockAdminUserId, email: 'synthetic-ai-audit@example.test', hashedPassword: 'fixture',
    } });
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Containment tenant',
        slug: `containment-${randomUUID()}`,
        contactEmail: `containment-${randomUUID()}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
      },
    });
    const makeAgent = (tenant: string | null) =>
      prisma.aiAgent.create({
        data: {
          slug: `containment-${randomUUID()}`,
          name: `Agent ${tenant ?? 'historical'}`,
          provider: 'openai',
          model: 'test-model',
          ownerScope: tenant ? 'tenant' : 'platform_historical',
          tenantId: tenant,
        },
      });
    const makeTopic = (tenant: string | null) =>
      prisma.aiTopic.create({
        data: {
          slug: `containment-${randomUUID()}`,
          name: `Topic ${tenant ?? 'historical'}`,
          ownerScope: tenant ? 'tenant' : 'platform_historical',
          tenantId: tenant,
        },
      });
    const makePrompt = (tenant: string | null, topicId: string) =>
      prisma.aiPrompt.create({
        data: {
          topicId,
          name: `Prompt ${tenant ?? 'historical'}`,
          content: 'prompt',
          ownerScope: tenant ? 'tenant' : 'platform_historical',
          tenantId: tenant,
        },
      });
    const makeTool = (tenant: string | null) =>
      prisma.aiTool.create({
        data: {
          name: `containment-${randomUUID()}`,
          description: 'tool',
          kind: 'internal',
          internalKey: 'createCitizen',
          ownerScope: tenant ? 'tenant' : 'platform_historical',
          tenantId: tenant,
        },
      });
    const makeLine = (tenant: string | null, agentId: string) =>
      prisma.communicationLine.create({
        data: {
          tenantId: tenant,
          externalIdentifier: `containment-${randomUUID()}`,
          displayName: `Line ${tenant ?? 'historical'}`,
          agentId,
          aiEnabled: true,
          whatsappAccessToken: tenant ? 'tenant-cipher-token' : 'hist-cipher-token',
          whatsappAppSecret: tenant ? 'tenant-cipher-secret' : 'hist-cipher-secret',
          metadata: { verifyToken: 'hist-verify', webhookSecret: 'hist-webhook' },
        },
      });

    historical.agent = (await makeAgent(null)).id;
    historical.topic = (await makeTopic(null)).id;
    historical.prompt = (await makePrompt(null, historical.topic)).id;
    historical.tool = (await makeTool(null)).id;
    historical.line = (await makeLine(null, historical.agent)).id;

    priv.agent = (await makeAgent(tenantId)).id;
    priv.topic = (await makeTopic(tenantId)).id;
    priv.prompt = (await makePrompt(tenantId, priv.topic)).id;
    priv.tool = (await makeTool(tenantId)).id;
    priv.line = (await makeLine(tenantId, priv.agent)).id;

    // Historical external tool with stored sensitive config, for DTO redaction.
    const external = await prisma.aiTool.create({
      data: {
        id: randomUUID(),
        name: `containment-ext-${randomUUID()}`,
        description: 'external',
        kind: 'external',
        externalUrl: `https://user:pass@example.test/${sentinel}?token=secret-query`,
        externalMethod: 'POST',
        externalHeaders: { authorization: 'Bearer header-secret' },
        externalAuthEnvKey: 'SOME_SECRET_ENV',
        config: { headers: { authorization: sentinel } },
        inputSchema: { type: 'object', properties: { input: { type: 'string', default: sentinel } } },
        allowlistDomains: ['example.test'],
        ownerScope: 'platform_historical',
      },
    });
    await prisma.aiTopicTool.create({ data: { topicId: historical.topic, toolId: external.id } });
  });

  afterAll(async () => {
    await prisma.communicationLine.deleteMany({
      where: { id: { in: [historical.line, priv.line] } },
    });
    await prisma.aiTool.deleteMany({
      where: {
        OR: [
          { id: historical.tool },
          { id: priv.tool },
          { ownerScope: 'platform_historical', name: { startsWith: 'containment-ext-' } },
        ],
      },
    });
    await prisma.aiPrompt.deleteMany({
      where: { id: { in: [historical.prompt, priv.prompt] } },
    });
    await prisma.aiTopic.deleteMany({ where: { id: { in: [historical.topic, priv.topic] } } });
    await prisma.aiAgent.deleteMany({ where: { id: { in: [historical.agent, priv.agent] } } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  it('01. agent lists and reads are historical only', async () => {
    const list = await request(app).get('/admin/ai/agents?limit=100');
    expect(list.status).toBe(200);
    const listed = list.body.agents.map((a: { id: string }) => a.id);
    expect(listed).toContain(historical.agent);
    expect(listed).not.toContain(priv.agent);

    expect((await request(app).get(`/admin/ai/agents/${historical.agent}`)).status).toBe(200);
    expect((await request(app).get(`/admin/ai/agents/${priv.agent}`)).status).toBe(404);
    expect(
      (await request(app).patch(`/admin/ai/agents/${priv.agent}`).send({ name: 'hijack' })).status,
    ).toBe(404);
  });

  it('02. topic, prompt and tool reads are historical only', async () => {
    expect((await request(app).get(`/admin/ai/topics/${historical.topic}`)).status).toBe(200);
    expect((await request(app).get(`/admin/ai/topics/${priv.topic}`)).status).toBe(404);
    expect((await request(app).get(`/admin/ai/prompts/${historical.prompt}`)).status).toBe(200);
    expect((await request(app).get(`/admin/ai/prompts/${priv.prompt}`)).status).toBe(404);
    expect((await request(app).get(`/admin/ai/tools/${historical.tool}`)).status).toBe(200);
    expect((await request(app).get(`/admin/ai/tools/${priv.tool}`)).status).toBe(404);
  });

  it('03. line administration cannot see or mutate tenant lines', async () => {
    const list = await request(app).get('/admin/ai/lines?limit=100');
    expect(list.status).toBe(200);
    const listed = list.body.lines.map((l: { id: string }) => l.id);
    expect(listed).toContain(historical.line);
    expect(listed).not.toContain(priv.line);

    expect((await request(app).get(`/admin/ai/lines/${priv.line}`)).status).toBe(404);
    expect(
      (await request(app).patch(`/admin/ai/lines/${priv.line}`).send({ aiEnabled: false })).status,
    ).toBe(404);
  });

  it('04. line DTOs never return credentials or webhook secrets', async () => {
    const res = await request(app).get(`/admin/ai/lines/${historical.line}`);
    expect(res.status).toBe(200);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain('hist-cipher-token');
    expect(json).not.toContain('hist-cipher-secret');
    expect(json).not.toContain('hist-verify');
    expect(json).not.toContain('hist-webhook');
    expect(res.body.line.credentials).toEqual({
      accessTokenConfigured: true,
      appSecretConfigured: true,
    });
  });

  it('05. tool DTOs never return header or credential values', async () => {
    const list = await request(app).get('/admin/ai/tools?limit=100');
    const tool = list.body.tools.find((t: { name: string }) => t.name.startsWith('containment-ext-'));
    expect(tool).toBeDefined();
    const json = JSON.stringify(tool);
    expect(json).not.toContain('header-secret');
    expect(json).not.toContain('SOME_SECRET_ENV');
    expect(json).not.toContain('secret-query');
    expect(tool.externalAuth).toEqual({ configured: true });
    expect(tool.externalHeaders.names).toEqual([]);
    expect(tool.externalHost).toBe('https://example.test');
    const topic = await request(app).get(`/admin/ai/topics/${historical.topic}`);
    const detail = await request(app).get(`/admin/ai/agents/${historical.agent}/detail`);
    expect(topic.status).toBe(200);
    expect(detail.status).toBe(200);
    expect(topic.body.topic.tools).toContainEqual(expect.objectContaining({ id: tool.id }));
    for (const body of [topic.body, detail.body, tool]) {
      expect(JSON.stringify(body)).not.toMatch(new RegExp(`${sentinel}|header-secret|SOME_SECRET_ENV|secret-query`));
    }
  });

  it('does not copy schema annotations into the configuration audit', async () => {
    const audit = jest.spyOn(AuditService.prototype, 'log');
    try {
      const res = await request(app).patch(`/admin/ai/tools/${historical.tool}`)
        .set('x-correlation-id', sentinel)
        .send({
          inputSchema: { type: 'object', properties: { name: { type: 'string', examples: [sentinel] } } },
        });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(sentinel);
      expect(audit).toHaveBeenCalledTimes(1);
      await audit.mock.results[0].value;
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { actorId: mockAdminUserId, targetId: historical.tool, action: 'ai.configuration.change' },
      });
      expect(row.metadata).toMatchObject({ operation: 'tool.update' });
      expect(JSON.stringify(row)).not.toContain(sentinel);
    } finally {
      audit.mockRestore();
    }
  });

  it('06. legacy creation stays historical and never assigns a tenant', async () => {
    const slug = `legacy-created-${randomUUID()}`;
    const res = await request(app).post('/admin/ai/agents').send({
      slug,
      name: 'Legacy created',
      provider: 'openai',
      model: 'test-model',
      tenantId,
      ownerScope: 'tenant',
    });
    expect(res.status).toBe(201);
    const row = await prisma.aiAgent.findFirstOrThrow({ where: { slug } });
    expect(row.ownerScope).toBe('platform_historical');
    expect(row.tenantId).toBeNull();
    await prisma.aiAgent.delete({ where: { id: row.id } });
  });

  it('07. unsafe tool configuration is rejected', async () => {
    const base = {
      name: `unsafe-${randomUUID()}`,
      description: 'unsafe',
      kind: 'external',
      externalUrl: 'https://example.test/hook',
      externalMethod: 'POST',
      allowlistDomains: ['example.test'],
    };
    const arbitraryCredential = await request(app)
      .post('/admin/ai/tools')
      .send({ ...base, externalAuthEnvKey: 'PATH' });
    expect(arbitraryCredential.status).toBe(400);

    const noAllowlist = await request(app)
      .post('/admin/ai/tools')
      .send({ ...base, allowlistDomains: [] });
    expect(noAllowlist.status).toBe(400);

    const unknownHandler = await request(app).post('/admin/ai/tools').send({
      name: `unsafe-${randomUUID()}`,
      description: 'unsafe',
      kind: 'internal',
      internalKey: 'arbitraryHandler',
    });
    expect(unknownHandler.status).toBe(400);

    const secretHeader = await request(app)
      .post('/admin/ai/tools')
      .send({ ...base, externalHeaders: { authorization: 'Bearer secret' } });
    expect(secretHeader.status).toBe(400);
  });

});
