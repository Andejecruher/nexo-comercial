import { randomUUID } from 'node:crypto';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { INTERNAL_TOOL_CATALOG } from '../../ai/registry/internal-tool.catalog';
import { ToolRegistry } from '../../ai/registry/tool.registry';
import { AdminAiController } from '../../controllers/admin-ai.controller';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { errorHandler } from '../../middlewares/errorHandler';
import { PrismaService } from '../../services/prisma.service';

const db = new PrismaService();
const ctrl = new AdminAiController(db);
const prefix = `tool-ownership-${randomUUID()}`;
const keys = Object.keys(INTERNAL_TOOL_CATALOG).sort();
let tenantA: string;
let tenantB: string;

function api(tenantId: string) {
  const app = express();
  const route =
    (handler: typeof ctrl.listTools): RequestHandler =>
    (req, res, next) => {
      void handler(req, res, next).catch(next);
    };
  app.use(express.json());
  app.use((_req, _res, next) => runWithTenant(tenantId, next));
  app.get('/tools', route(ctrl.listTools));
  app.get('/tools/:id', route(ctrl.getTool));
  app.post('/tools', route(ctrl.createTool));
  app.patch('/tools/:id', route(ctrl.updateTool));
  app.delete('/tools/:id', route(ctrl.deleteTool));
  app.post('/topics', route(ctrl.createTopic));
  app.patch('/topics/:id', route(ctrl.updateTopic));
  app.post('/topics/:id/tools', route(ctrl.assignTopicTools));
  app.use(errorHandler);
  return request(app);
}

beforeAll(async () => {
  await runAsSystem(async () => {
    const createTenant = (suffix: string) => {
      const slug = `${prefix}-${suffix}`;
      return db.tenant.create({
        data: {
          slug,
          name: suffix,
          contactEmail: `${slug}@example.test`,
          timezone: 'UTC',
          currency: 'MXN',
          status: 'active',
        },
      });
    };
    tenantA = (await createTenant('a')).id;
    tenantB = (await createTenant('b')).id;
    // Local integration fixtures; do not alter catalog rows that already exist.
    for (const key of keys) {
      if (await db.aiTool.findFirst({ where: { tenantId: null, name: key } })) continue;
      await db.aiTool.create({
        data: {
          tenantId: null,
          kind: 'internal',
          name: key,
          internalKey: key,
          description: INTERNAL_TOOL_CATALOG[key as keyof typeof INTERNAL_TOOL_CATALOG].description,
        },
      });
    }
  });
});

afterAll(async () => {
  try {
    await runAsSystem(() => db.tenant.deleteMany({ where: { slug: { startsWith: prefix } } }));
  } finally {
    await db.$disconnect();
  }
});

it('lists and reads only the global catalog and the active tenant tools', async () => {
  const a = api(tenantA);
  const b = api(tenantB);
  const {
    body: { tool: external },
  } = await a
    .post('/tools')
    .send({
      name: 'getExchangeRate',
      description: 'Rates',
      kind: 'external',
      externalUrl: 'https://example.test/latest',
      externalMethod: 'GET',
    })
    .expect(201);
  expect(external.tenantId).toBe(tenantA);
  for (const client of [a, b]) {
    const {
      body: { tools },
    } = await client.get('/tools?isActive=true&limit=100').expect(200);
    expect(
      tools
        .filter((tool: { name: string }) => keys.includes(tool.name))
        .map((tool: { name: string }) => tool.name)
        .sort(),
    ).toEqual(keys);
    expect(tools.some((tool: { id: string }) => tool.id === external.id)).toBe(client === a);
  }
  await b.get(`/tools/${external.id}`).expect(404);
  await b.patch(`/tools/${external.id}`).send({ isActive: false }).expect(404);
  await b.delete(`/tools/${external.id}`).expect(404);
  await a
    .get(`/tools/${external.id}`)
    .expect(200)
    .expect(({ body }) => expect(body.tool.isActive).toBe(true));

  await a
    .post('/tools')
    .send({ name: 'fake', description: 'Internal', kind: 'internal' })
    .expect(403);
  await a
    .post('/tools')
    .send({
      name: 'no-owner',
      description: 'Invalid',
      kind: 'external',
      externalUrl: 'https://example.test/latest',
      tenantId: null,
    })
    .expect(400);
  const global = await runAsSystem(() =>
    db.aiTool.findFirstOrThrow({
      where: { tenantId: null, internalKey: 'searchCatalog' },
    }),
  );
  await a.patch(`/tools/${global.id}`).send({ isActive: false }).expect(404);
  await a.delete(`/tools/${global.id}`).expect(404);
  const bTopic = await b
    .post('/topics')
    .send({ name: 'Sales', slug: 'sales', toolIds: [global.id] })
    .expect(201);
  const bTopicId = bTopic.body.topic.id as string;
  await b
    .post('/topics')
    .send({ name: 'Invalid', slug: 'invalid', toolIds: [external.id] })
    .expect(400);
  await b
    .patch(`/topics/${bTopicId}`)
    .send({ name: 'Invalid', toolIds: [external.id] })
    .expect(400);
  await b
    .post(`/topics/${bTopicId}/tools`)
    .send({ toolIds: [external.id] })
    .expect(400);
  await b
    .post(`/topics/${bTopicId}/tools`)
    .send({ toolIds: [global.id] })
    .expect(200);
  expect(
    await runWithTenant(tenantB, () =>
      db.aiTopic.findUniqueOrThrow({
        where: { id: bTopicId },
        include: { tools: true },
      }),
    ),
  ).toMatchObject({ name: 'Sales', tools: [{ toolId: global.id }] });
  await expect(
    runAsSystem(() =>
      db.aiTopicTool.create({
        data: { tenantId: tenantB, topicId: bTopicId, toolId: external.id },
      }),
    ),
  ).rejects.toThrow(/AI topic tool owner mismatch/);

  const aTopic = await a
    .post('/topics')
    .send({ name: 'Sales', slug: 'sales', toolIds: [global.id, external.id] })
    .expect(201);
  const registry = new ToolRegistry(db);
  const definitions = await runWithTenant(tenantA, () =>
    registry.getToolsForTopic(aTopic.body.topic.id),
  );
  expect(definitions.map(({ id }) => id)).toEqual([global.id, external.id]);
  await expect(
    runWithTenant(tenantB, () => registry.getToolsForTopic(aTopic.body.topic.id)),
  ).resolves.toEqual([]);
});
