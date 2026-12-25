import 'dotenv/config';
import { seedTenantSlug } from '../prisma/seed/shared/utils';
import { ToolRegistry } from '../src/ai/registry/tool.registry';
import { ExternalToolRunner } from '../src/ai/runners/external-tool.runner';
import { ToolPolicy } from '../src/ai/security/tool-policy';
import { runWithTenant } from '../src/database/tenant-context';
import { PrismaService } from '../src/services/prisma.service';

async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'development') throw new Error('Development only');
  const db = new PrismaService();
  try {
    const tenant = await db.tenant.findUniqueOrThrow({ where: { slug: seedTenantSlug() } });
    await runWithTenant(tenant.id, async () => {
      const topic = await db.aiTopic.findUniqueOrThrow({
        where: { tenantId_slug: { tenantId: tenant.id, slug: 'ventas_y_pedidos' } },
      });
      const definitions = await new ToolRegistry(db).getToolsForTopic(topic.id);
      const tool = definitions.find(({ name }) => name === 'getExchangeRate');
      if (tool?.kind !== 'external' || tool.tenantId !== tenant.id) {
        throw new Error('Development exchange rate tool not found for the sales topic');
      }
      const result = await new ExternalToolRunner(new ToolPolicy()).execute(tool, {
        from: 'USD',
        to: 'MXN',
        amount: 100,
      });
      const rates = result.rates as Record<string, unknown> | undefined;
      if (
        result.base !== 'USD' ||
        result.amount !== 100 ||
        typeof result.date !== 'string' ||
        typeof rates?.MXN !== 'number' ||
        !Number.isFinite(rates.MXN) ||
        rates.MXN <= 0
      ) {
        throw new Error('Unexpected Frankfurter response');
      }
      console.log(JSON.stringify({ date: result.date, USD: 100, MXN: rates.MXN }));
    });
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
