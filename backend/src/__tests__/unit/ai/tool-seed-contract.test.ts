import { seedAiModule } from '../../../../prisma/seed/dev/ai-module.seed';
import { INTERNAL_TOOL_CATALOG } from '../../../ai/registry/internal-tool.catalog';
import { SeedTenant } from '../../../../prisma/seed/core/tenant.seed';
import { SeedPrisma } from '../../../../prisma/seed/shared/utils';
import { AuditService } from '../../../services/audit.service';
import { runWithTenant } from '../../../database/tenant-context';
import { CUSTOMER_SALES_TOOLS } from '../../../ai/registry/commerce-tool.registry';

jest.mock('../../../utils/crypto', () => ({ encrypt: (value: string) => `encrypted:${value}` }));

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenantId = '22222222-2222-4222-8222-222222222222';

/**
 * Fake Prisma stateful mínimo para el seed: las tools globales se crean una
 * sola vez y se resuelven por internalKey; el resto captura sus llamadas.
 */
function makeFakePrisma() {
  const createdTools: Array<{ id: string; internalKey: string }> = [];
  let toolCounter = 0;

  const generic = () => ({
    upsert: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findUnique: jest.fn().mockResolvedValue(undefined),
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockResolvedValue({}),
  });

  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    $transaction: jest.fn(),
    aiAgent: generic(),
    aiTopic: generic(),
    aiPrompt: generic(),
    aiAgentTopic: generic(),
    aiTopicTool: generic(),
    communicationLine: generic(),
    department: generic(),
    knowledgeArticle: generic(),
    catalogItem: generic(),
    aiTool: generic(),
  };
  prisma.$transaction.mockImplementation(async (run: (tx: typeof prisma) => Promise<void>) =>
    run(prisma),
  );

  prisma.aiAgent.upsert.mockImplementation(async ({ create }: any) => ({
    id: `agent:${create.tenantId}`,
  }));
  prisma.aiTopic.upsert.mockImplementation(async ({ create }: any) => ({
    id: `topic:${create.tenantId}:${create.slug}`,
  }));
  prisma.aiPrompt.upsert.mockImplementation(async ({ create }: any) => ({
    id: `prompt:${create.topicId}`,
  }));
  prisma.aiTool.findFirst.mockImplementation(async ({ where }: any) => {
    return createdTools.find((tool) => tool.internalKey === where.internalKey) ?? null;
  });
  prisma.aiTool.findMany.mockImplementation(async ({ where }: any) => {
    const keys: string[] | undefined = where?.internalKey?.in;
    if (keys) return createdTools.filter((tool) => keys.includes(tool.internalKey));
    return []; // escaneo de tools obsoletas
  });
  prisma.aiTool.create.mockImplementation(async ({ data }: any) => {
    toolCounter += 1;
    const row = {
      id: `00000000-0000-4000-8000-${String(toolCounter).padStart(12, '0')}`,
      internalKey: data.internalKey as string,
    };
    createdTools.push(row);
    return row;
  });

  return { prisma, createdTools };
}

describe('AI tool seed and runtime contracts', () => {
  it('links the external example only to the configured demo tenant sales topic', async () => {
    const { prisma } = makeFakePrisma();
    await seedAiModule(
      prisma as unknown as SeedPrisma,
      { id: tenantId, slug: 'demo' } as SeedTenant,
    );
    await seedAiModule(
      prisma as unknown as SeedPrisma,
      { id: otherTenantId, slug: 'other' } as SeedTenant,
    );

    const external = prisma.aiTool.create.mock.calls.filter(
      ([args]) => args.data.kind === 'external',
    );
    expect(external).toHaveLength(1);
    expect(external[0][0].data).toMatchObject({
      tenantId,
      name: 'getExchangeRate',
      externalUrl: 'https://api.frankfurter.dev/v1/latest',
      externalMethod: 'GET',
      timeoutMs: 5000,
      inputSchema: { properties: { amount: { default: 1 } } },
    });
    const externalIndex = prisma.aiTool.create.mock.calls.findIndex(
      ([args]) => args.data.kind === 'external',
    );
    const tool = await prisma.aiTool.create.mock.results[externalIndex].value;
    expect(
      prisma.aiTopicTool.upsert.mock.calls
        .map(([args]) => args.create)
        .filter((link) => link.toolId === tool.id),
    ).toEqual([
      expect.objectContaining({ tenantId, topicId: `topic:${tenantId}:ventas_y_pedidos` }),
    ]);
  });

  it('does not retire external tools or their links based on historical IDs', async () => {
    const { prisma } = makeFakePrisma();
    await seedAiModule(prisma as unknown as SeedPrisma, { id: tenantId } as SeedTenant);

    expect(prisma.aiTool.updateMany).toHaveBeenCalledWith({
      where: { kind: 'internal', id: { in: [] } },
      data: { isActive: false },
    });
    expect(prisma.aiTopicTool.updateMany).toHaveBeenCalledWith({
      where: { tenantId, toolId: { in: [] }, tool: { kind: 'internal' } },
      data: { isActive: false },
    });
  });

  it('seeds only implemented tools with no model-owned identity and correct topic links', async () => {
    const { prisma, createdTools } = makeFakePrisma();
    await seedAiModule(prisma as unknown as SeedPrisma, { id: tenantId } as SeedTenant);

    const toolCreates = prisma.aiTool.create.mock.calls.map(([args]) => args.data);
    expect(toolCreates.map((tool) => tool.internalKey).sort()).toEqual(
      Object.keys(INTERNAL_TOOL_CATALOG).sort(),
    );
    expect(createdTools).toHaveLength(Object.keys(INTERNAL_TOOL_CATALOG).length);
    for (const tool of toolCreates) {
      expect(tool.tenantId).toBeNull(); // Catálogo del sistema, no datos de contacto.
      for (const key of [
        'conversationId',
        'citizenId',
        'tenantId',
        'tenant_id',
        'source',
        'ticketId',
      ]) {
        expect(tool.inputSchema.properties).not.toHaveProperty(key);
      }
      // Datos comerciales editables no sustituyen la identidad de sesión: el runner los restringe.
      if (tool.internalKey !== 'create_order')
        expect(tool.inputSchema.properties).not.toHaveProperty('contactId');
      if (!['search_contacts', 'create_contact'].includes(tool.internalKey))
        expect(tool.inputSchema.properties).not.toHaveProperty('phone');
    }

    // Agente genérico por clave compuesta del tenant, sin UUID fijo.
    const agentCreate = prisma.aiAgent.upsert.mock.calls[0][0].create;
    expect(agentCreate).toMatchObject({ tenantId, slug: 'asesor-comercial' });
    expect(agentCreate).not.toHaveProperty('id');
    expect(agentCreate.name).toContain('Asesor Comercial Virtual');

    const topicBySlug = new Map(
      prisma.aiTopic.upsert.mock.calls.map(([args]) => [
        args.create.slug,
        `topic:${args.create.tenantId}:${args.create.slug}`,
      ]),
    );
    expect([...topicBySlug.keys()].sort()).toEqual([
      'atencion_general',
      'soporte_humano',
      'ventas_y_pedidos',
    ]);
    const toolKeyById = new Map(createdTools.map((tool) => [tool.id, tool.internalKey]));
    const links = prisma.aiTopicTool.upsert.mock.calls.map(([args]) => args.create);
    const keysForTopic = (slug: string) =>
      links
        .filter((link) => link.topicId === topicBySlug.get(slug))
        .map((link) => toolKeyById.get(link.toolId))
        .sort();

    expect(keysForTopic('soporte_humano')).toEqual(
      ['closeTicket', 'escalateToHuman', 'searchKnowledgeBase', 'tagContact'].sort(),
    );
    expect(keysForTopic('ventas_y_pedidos')).toEqual(
      [
        ...CUSTOMER_SALES_TOOLS,
        'searchKnowledgeBase',
        'createLead',
        'upsertContactProfile',
        'confirmContactRegistration',
        'tagContact',
        'assignDepartment',
        'escalateToHuman',
        'closeTicket',
      ].sort(),
    );
    expect(keysForTopic('atencion_general')).toEqual(
      [
        'searchKnowledgeBase',
        ...CUSTOMER_SALES_TOOLS,
        'createLead',
        'upsertContactProfile',
        'confirmContactRegistration',
        'validateNeighborhood',
        'tagContact',
        'assignDepartment',
        'escalateToHuman',
        'closeTicket',
      ].sort(),
    );

    const validateKey = createdTools.find((t) => t.internalKey === 'validateNeighborhood')?.id;
    const addressLinks = links.filter((link) => link.toolId === validateKey);
    expect(addressLinks).toEqual([
      expect.objectContaining({
        topicId: topicBySlug.get('atencion_general'),
        isRequired: false,
        tenantId,
      }),
    ]);

    // Contenido demo neutro de la plantilla: 5 artículos y 6 ítems.
    expect(prisma.knowledgeArticle.create).toHaveBeenCalledTimes(5);
    expect(prisma.catalogItem.upsert).toHaveBeenCalledTimes(6);
    for (const [args] of prisma.catalogItem.upsert.mock.calls) {
      expect(args.where.tenantId_sku.tenantId).toBe(tenantId);
      expect(args.create).not.toHaveProperty('id');
    }

    // Línea de desarrollo parametrizada y ligada al agente de la plantilla.
    const lineCreate = prisma.communicationLine.create.mock.calls[0][0].data;
    expect(lineCreate).toMatchObject({ tenantId, agentId: `agent:${tenantId}` });
    expect(lineCreate.phoneNumber).toBe('+1 555-193-9427');
  });

  it('applies the template to two tenants without fixed-UUID collisions', async () => {
    const { prisma } = makeFakePrisma();
    await seedAiModule(prisma as unknown as SeedPrisma, { id: tenantId } as SeedTenant);
    await seedAiModule(prisma as unknown as SeedPrisma, { id: otherTenantId } as SeedTenant);

    const agentCreates = prisma.aiAgent.upsert.mock.calls.map(([args]) => args.create);
    expect(agentCreates).toHaveLength(2);
    expect(agentCreates.map((create) => create.tenantId)).toEqual([tenantId, otherTenantId]);
    for (const create of agentCreates) {
      expect(create.slug).toBe('asesor-comercial');
      expect(create).not.toHaveProperty('id');
    }

    const topicCreates = prisma.aiTopic.upsert.mock.calls.map(([args]) => args.create);
    expect(topicCreates).toHaveLength(6);
    for (const create of topicCreates) {
      expect(create).not.toHaveProperty('id');
      expect([tenantId, otherTenantId]).toContain(create.tenantId);
    }
    const topicKeys = new Set(topicCreates.map((create) => `${create.tenantId}:${create.slug}`));
    expect(topicKeys.size).toBe(6);

    const linkCreates = prisma.aiTopicTool.upsert.mock.calls.map(([args]) => args.create);
    for (const link of linkCreates) {
      expect(link.topicId).toContain(`:${link.tenantId}:`);
    }

    // Ningún alta usa los UUID fijos históricos del seed anterior.
    const creates = JSON.stringify([
      agentCreates,
      topicCreates,
      prisma.aiPrompt.upsert.mock.calls.map(([args]) => args.create),
      linkCreates,
    ]);
    expect(creates).not.toContain('9d1f7d90');
  });

  it('persists the explicit tenant in raw audit SQL', async () => {
    const $executeRawUnsafe = jest.fn().mockResolvedValue(1);
    const audit = new AuditService({ $executeRawUnsafe });
    await runWithTenant(tenantId, () =>
      audit.log({
        tenantId,
        action: 'citizen.tag.assign',
        targetType: 'Citizen',
        targetId: 'contact-1',
      }),
    );
    expect($executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('tenant_id'),
      expect.any(String),
      null,
      'citizen.tag.assign',
      'Citizen',
      'contact-1',
      '{}',
      null,
      null,
      expect.any(Date),
      tenantId,
    );
  });
});
