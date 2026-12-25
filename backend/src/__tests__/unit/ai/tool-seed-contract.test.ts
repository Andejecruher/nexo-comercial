import { seedAiModule } from '../../../../prisma/seed/dev/ai-module.seed';
import { INTERNAL_TOOL_CATALOG } from '../../../ai/registry/internal-tool.catalog';
import { SeedTenant } from '../../../../prisma/seed/core/tenant.seed';
import { SeedPrisma } from '../../../../prisma/seed/shared/utils';
import { AuditService } from '../../../services/audit.service';
import { runWithTenant } from '../../../database/tenant-context';

jest.mock('../../../utils/crypto', () => ({ encrypt: (value: string) => `encrypted:${value}` }));

const tenantId = '11111111-1111-4111-8111-111111111111';

describe('AI tool seed and runtime contracts', () => {
  it('seeds only implemented tools with no model-owned identity and correct topic links', async () => {
    const model = () => ({
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique: jest.fn().mockResolvedValue(undefined),
      findMany: jest.fn().mockResolvedValue([]),
    });
    const prisma = {
      aiAgent: model(),
      aiTopic: model(),
      aiPrompt: model(),
      aiTool: model(),
      aiAgentTopic: model(),
      aiTopicTool: model(),
      communicationLine: model(),
      department: model(),
    };
    await seedAiModule(prisma as unknown as SeedPrisma, { id: tenantId } as SeedTenant);
    const tools = prisma.aiTool.upsert.mock.calls.map(([args]) => args.create);
    expect(tools.map((tool) => tool.internalKey).sort()).toEqual(
      Object.keys(INTERNAL_TOOL_CATALOG).sort(),
    );
    for (const tool of tools) {
      expect(tool.tenantId).toBeNull(); // Catálogo del sistema, no datos de contacto.
      expect(Object.keys(tool.inputSchema.properties ?? {})).not.toEqual(
        expect.arrayContaining(['conversationId']),
      );
      for (const key of [
        'conversationId',
        'citizenId',
        'contactId',
        'phone',
        'tenantId',
        'source',
        'ticketId',
      ]) {
        expect(tool.inputSchema.properties).not.toHaveProperty(key);
      }
    }
    const topicBySlug = new Map(
      prisma.aiTopic.upsert.mock.calls.map(([args]) => [args.create.slug, args.create.id]),
    );
    const toolByKey = new Map(tools.map((tool) => [tool.internalKey, tool.id]));
    const links = prisma.aiTopicTool.upsert.mock.calls.map(([args]) => args.create);
    const supportLinks = links.filter((link) => link.topicId === topicBySlug.get('soporte_humano'));
    expect(supportLinks.map((link) => link.toolId)).toEqual(
      expect.arrayContaining([
        toolByKey.get('escalateToHuman'),
        toolByKey.get('closeTicket'),
        toolByKey.get('tagContact'),
      ]),
    );
    const addressLinks = links.filter(
      (link) => link.toolId === toolByKey.get('validateNeighborhood'),
    );
    expect(addressLinks).toEqual([
      expect.objectContaining({
        topicId: topicBySlug.get('reclutamiento_jafra'),
        isRequired: false,
        tenantId,
      }),
    ]);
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
