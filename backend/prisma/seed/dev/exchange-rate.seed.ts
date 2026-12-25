import type { Prisma } from '@prisma/client';
import { requireTenantId } from '../../../src/database/tenant-context';
import type { SeedPrisma } from '../shared/utils';

const tool = {
  name: 'getExchangeRate',
  description:
    'Consulta el tipo de cambio vigente entre dos monedas (por ejemplo USD a MXN o EUR a MXN) para dar equivalencias aproximadas al cliente.',
  kind: 'external',
  type: 'external',
  executionType: 'http',
  externalUrl: 'https://api.frankfurter.dev/v1/latest',
  externalMethod: 'GET',
  timeoutMs: 5000,
  allowlistDomains: ['api.frankfurter.dev'],
  config: { effectClass: 'verified_read' },
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['from', 'to'],
    properties: {
      from: { type: 'string', description: 'Código ISO 4217 de origen, por ejemplo USD.' },
      to: { type: 'string', description: 'Código ISO 4217 de destino, por ejemplo MXN.' },
      amount: { type: 'number', default: 1 },
    },
  },
  outputSchema: { type: 'object' },
  isActive: true,
} satisfies Prisma.AiToolUncheckedCreateInput;

export async function seedExchangeRate(prisma: SeedPrisma, topicId: string): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed the exchange rate tool in production.');
  }
  const tenantId = requireTenantId();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`seed:exchange-rate:${tenantId}`}, 0))`;
    const existing = await tx.aiTool.findFirst({
      where: { tenantId, name: tool.name, kind: tool.kind },
      select: { id: true },
    });
    const { id: toolId } = existing
      ? await tx.aiTool.update({ where: { id: existing.id, tenantId }, data: tool })
      : await tx.aiTool.create({ data: { ...tool, tenantId } });
    await tx.aiTopicTool.upsert({
      where: { topicId_toolId: { topicId, toolId } },
      update: { isActive: true },
      create: { topicId, toolId, tenantId, sortOrder: 100 },
    });
  });
}
