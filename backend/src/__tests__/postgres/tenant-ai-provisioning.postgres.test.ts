import { randomUUID } from 'node:crypto';
import { INTERNAL_TOOL_CATALOG } from '../../ai/registry/internal-tool.catalog';
import * as commercialTemplate from '../../ai/templates/default-commercial-ai.template';
import { getCurrentTenantId, runAsSystem, runWithTenant } from '../../database/tenant-context';
import { TenantBrandingRepository, TenantRepository, UserRepository } from '../../repositories';
import { PrismaService } from '../../services/prisma.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import type { TenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';

const db = new PrismaService();
const prefix = `tenant-ai-${randomUUID()}`;
const topicSlugs = ['atencion_general', 'soporte_humano', 'ventas_y_pedidos'];
const departmentSlugs = ['alianzas', 'atencion-clientes', 'ventas'];
const toolKeys = Object.keys(INTERNAL_TOOL_CATALOG).sort();
const storage: TenantLogoStorage = {
  read: jest.fn(),
  put: jest.fn(),
  delete: jest.fn(),
  publicUrl: jest.fn(),
};
const service = new TenantProvisioningService(
  new TenantRepository(db),
  new UserRepository(db),
  new TenantLogoService(storage, new TenantBrandingRepository(db)),
);

function input(suffix: string, name: string, timezone: string) {
  return {
    slug: `${prefix}-${suffix}`,
    contactEmail: `${prefix}-${suffix}@example.test`,
    ownerFullName: 'Test Owner',
    password: 'Test-Owner-123!',
    name,
    timezone,
  };
}

function globalTools() {
  return runAsSystem(() =>
    db.aiTool.findMany({
      where: { tenantId: null, internalKey: { in: toolKeys } },
      orderBy: { internalKey: 'asc' },
      select: { id: true, internalKey: true, kind: true, isActive: true },
    }),
  );
}

function snapshot(tenantId: string) {
  return runWithTenant(tenantId, async () => ({
    agents: await db.aiAgent.findMany({
      select: { id: true, slug: true, name: true, description: true, isActive: true },
    }),
    topics: await db.aiTopic.findMany({
      orderBy: { slug: 'asc' },
      select: { id: true, slug: true, systemPromptId: true },
    }),
    prompts: await db.aiPrompt.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, topicId: true, version: true, content: true },
    }),
    departments: await db.department.findMany({
      orderBy: { slug: 'asc' },
      select: {
        id: true,
        slug: true,
        serviceSchedule: true,
        schedules: {
          orderBy: { dayOfWeek: 'asc' },
          select: {
            dayOfWeek: true,
            isOpen: true,
            intervals: { select: { startTime: true, endTime: true } },
          },
        },
      },
    }),
    agentTopics: await db.aiAgentTopic.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, agentId: true, topicId: true, promptId: true },
    }),
    topicTools: await db.aiTopicTool.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, topicId: true, toolId: true, isActive: true },
    }),
    articles: await db.knowledgeArticle.count(),
    items: await db.catalogItem.count(),
    lines: await db.communicationLine.count(),
  }));
}

afterAll(async () => {
  try {
    await runAsSystem(async () => {
      await db.tenant.deleteMany({ where: { slug: { startsWith: prefix } } });
      await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    });
  } finally {
    await db.$disconnect();
  }
});

it('bootstraps the shared catalog and creates isolated AI modules during concurrent onboarding', async () => {
  const globalsBefore = await globalTools();
  const [a, b] = await Promise.all([
    service.provision(input('mx', 'Comercio México', 'America/Mexico_City')),
    service.provision(input('co', 'Comercio Colombia', 'America/Bogota')),
  ]);

  const globals = await globalTools();
  expect(globals.map(({ internalKey }) => internalKey)).toEqual(toolKeys);
  expect(globals).toHaveLength(24);
  expect(globals.every(({ kind, isActive }) => kind === 'internal' && isActive)).toBe(true);
  for (const tool of globalsBefore) {
    expect(globals.find(({ internalKey }) => internalKey === tool.internalKey)?.id).toBe(tool.id);
  }
  const keyById = new Map(globals.map(({ id, internalKey }) => [id, internalKey]));

  const ids = new Set<string>();
  for (const { tenant } of [a, b]) {
    const state = await snapshot(tenant.id);
    expect(state.agents).toEqual([
      expect.objectContaining({
        slug: 'asesor-comercial',
        name: `Asesor Comercial Virtual de ${tenant.name}`,
        description: expect.stringContaining(tenant.name),
        isActive: true,
      }),
    ]);
    expect(state.topics.map(({ slug }) => slug)).toEqual(topicSlugs);
    expect(state.departments.map(({ slug }) => slug)).toEqual(departmentSlugs);
    for (const department of state.departments) {
      expect(department.serviceSchedule).toEqual({
        timezone: tenant.timezone,
        days: Object.fromEntries(
          [1, 2, 3, 4, 5].map((day) => [day, [{ open: '09:00', close: '18:00' }]]),
        ),
      });
      expect(department.schedules).toHaveLength(7);
      expect(department.schedules.filter(({ isOpen }) => isOpen)).toHaveLength(5);
      for (const schedule of department.schedules) {
        expect(schedule.intervals).toEqual(
          schedule.isOpen ? [{ startTime: '09:00', endTime: '18:00' }] : [],
        );
      }
    }
    expect(state.prompts).toHaveLength(3);
    expect(state.agentTopics).toHaveLength(3);
    expect(state.topicTools).toHaveLength(35);
    expect([...new Set(state.topicTools.map(({ toolId }) => keyById.get(toolId)))].sort()).toEqual(
      [
        ...new Set(
          commercialTemplate
            .buildDefaultCommercialAiTemplate()
            .topics.flatMap(({ tools }) => tools),
        ),
      ].sort(),
    );
    const expectedTopics = commercialTemplate.buildDefaultCommercialAiTemplate().topics;
    for (const topic of state.topics) {
      const expected = expectedTopics.find(({ slug }) => slug === topic.slug);
      expect(state.prompts.find(({ topicId }) => topicId === topic.id)).toMatchObject({
        id: topic.systemPromptId,
        version: 1,
        content: expected?.content,
      });
      expect(state.agentTopics.find(({ topicId }) => topicId === topic.id)).toMatchObject({
        agentId: state.agents[0]?.id,
        promptId: topic.systemPromptId,
      });
      expect(
        state.topicTools
          .filter(({ topicId, isActive }) => topicId === topic.id && isActive)
          .map(({ toolId }) => keyById.get(toolId))
          .sort(),
      ).toEqual(expected?.tools.slice().sort());
    }
    expect(state).toMatchObject({ articles: 0, items: 0, lines: 0 });
    for (const { id } of [
      tenant,
      ...state.agents,
      ...state.topics,
      ...state.prompts,
      ...state.departments,
      ...state.topicTools,
      ...state.agentTopics,
    ]) {
      expect(ids.has(id)).toBe(false);
      ids.add(id);
    }
  }
});

it('reapplies the production template without duplicating rows or resetting existing departments', async () => {
  const { tenant } = await service.provision(input('retry', 'Retry Business', 'America/Bogota'));
  await runWithTenant(tenant.id, () =>
    db.department.update({
      where: { tenantId_slug: { tenantId: tenant.id, slug: 'ventas' } },
      data: { serviceSchedule: { timezone: 'America/Lima' } },
    }),
  );
  const before = await snapshot(tenant.id);
  for (const options of [
    { businessName: tenant.name, timezone: tenant.timezone },
    { businessName: tenant.name, timezone: tenant.timezone, includeDemoContent: false },
  ]) {
    await runWithTenant(tenant.id, () =>
      db.$transaction((tx) =>
        commercialTemplate.applyDefaultCommercialAiTemplate(tx, tenant.id, options),
      ),
    );
  }
  expect(await snapshot(tenant.id)).toEqual(before);
  expect(before).toMatchObject({ articles: 0, items: 0, lines: 0 });
});

it('rolls back the tenant and owner when the tenant-scoped AI phase fails', async () => {
  const registration = input('rollback', 'Rollback Business', 'America/Bogota');
  const apply = commercialTemplate.applyDefaultCommercialAiTemplate;
  const spy = jest
    .spyOn(commercialTemplate, 'applyDefaultCommercialAiTemplate')
    .mockImplementationOnce(async (...args) => {
      expect(getCurrentTenantId()).toBe(args[1]);
      await apply(...args);
      throw new Error('AI_PROVISIONING_TEST_FAILURE');
    });
  try {
    await expect(service.provision(registration)).rejects.toThrow('AI_PROVISIONING_TEST_FAILURE');
    expect(await db.tenant.findUnique({ where: { slug: registration.slug } })).toBeNull();
    expect(await db.user.findUnique({ where: { email: registration.contactEmail } })).toBeNull();
    expect(await globalTools()).toHaveLength(24);
  } finally {
    spy.mockRestore();
  }
});
