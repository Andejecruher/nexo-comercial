import { SearchCatalogTool } from '../../../ai/tools/search-catalog.tool';
import { ToolExecutionContext } from '../../../ai/core/tool-execution-context';
import { CatalogRepository } from '../../../repositories/catalog.repository';
import { PrismaService } from '../../../services/prisma.service';
import { runWithTenant } from '../../../database/tenant-context';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const session: ToolExecutionContext = {
  tenantId: TENANT_A,
  conversationId: 'conv-a',
  citizenId: 'cit-a',
  phone: '525512345678',
};

type ItemRow = {
  id: string;
  sku: string;
  name: string;
  category: string;
  price: { toString(): string };
  promoPrice: { toString(): string } | null;
  inStock: boolean;
  shortDescription: string;
  currency: string;
};

function price(value: number) {
  return { toString: () => String(value) };
}

function item(overrides: Partial<ItemRow> & { id: string }): ItemRow {
  return {
    sku: 'SKU-1',
    name: 'Producto',
    category: 'Fragancias',
    price: price(100),
    promoPrice: null,
    inStock: true,
    shortDescription: 'Descripción',
    currency: 'MXN',
    ...overrides,
  };
}

function fixture(tenantRows: Record<string, ItemRow[]>) {
  const findMany = jest.fn().mockImplementation(
    (args: { where: { tenantId?: string; inStock?: boolean }; take?: number }) => {
      const tenantId = args.where?.tenantId;
      let pool = tenantRows[tenantId ?? ''] ?? [];
      if (args.where?.inStock === true) pool = pool.filter((r) => r.inStock);
      return Promise.resolve(pool.slice(0, args.take ?? pool.length));
    },
  );
  const count = jest.fn().mockImplementation((args: { where: { tenantId?: string } }) => {
    const tenantId = args.where?.tenantId;
    return Promise.resolve((tenantRows[tenantId ?? ''] ?? []).length);
  });
  const prisma = { catalogItem: { findMany, count } };
  const repo = new CatalogRepository(prisma as unknown as PrismaService);
  const tool = new SearchCatalogTool(repo);
  return { tool, findMany, count, prisma };
}

describe('SearchCatalogTool', () => {
  it('aplica onlyInStock, devuelve totalMatches y convierte precios a número', async () => {
    const { tool } = fixture({
      [TENANT_A]: [
        item({ id: 'i-1', name: 'Perfume A', price: price(580), inStock: true }),
        item({ id: 'i-2', name: 'Perfume B', price: price(690), inStock: false }),
      ],
    });

    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'perfume', onlyInStock: true }, session),
    )) as {
      found: boolean;
      currency: string;
      totalMatches: number;
      items: Array<{ id: string; price: number; promoPrice: number | null; inStock: boolean }>;
    };

    expect(result.found).toBe(true);
    expect(result.currency).toBe('MXN');
    expect(result.totalMatches).toBe(2);
    expect(result.items.map((i) => i.id)).toEqual(['i-1']);
    expect(result.items[0].price).toBe(580);
    expect(result.items[0].promoPrice).toBe(null);
  });

  it('aplica el filtro de maxPrice considerando promoPrice ?? price', async () => {
    const { tool, findMany } = fixture({
      [TENANT_A]: [
        item({ id: 'i-1', price: price(1000), promoPrice: null }),
        item({ id: 'i-2', price: price(1000), promoPrice: price(400) }),
        item({ id: 'i-3', price: price(300), promoPrice: null }),
      ],
    });

    await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'prod', maxPrice: 500 }, session),
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT_A);
    expect(where.AND[0].OR).toEqual([
      { promoPrice: { lte: 500 } },
      { promoPrice: null, price: { lte: 500 } },
    ]);
  });

  it('aísla entre Tenant A y Tenant B', async () => {
    const { tool } = fixture({
      [TENANT_A]: [item({ id: 'i-a', name: 'Perfume A', price: price(100) })],
      [TENANT_B]: [item({ id: 'i-b', name: 'Perfume B', price: price(100) })],
    });

    const resultA = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'perfume' }, session),
    )) as { items: Array<{ id: string }> };
    const resultB = (await runWithTenant(TENANT_B, () =>
      tool.execute({ query: 'perfume' }, { ...session, tenantId: TENANT_B }),
    )) as { items: Array<{ id: string }> };

    expect(resultA.items.map((i) => i.id)).toEqual(['i-a']);
    expect(resultB.items.map((i) => i.id)).toEqual(['i-b']);
  });

  it('devuelve found false y totalMatches 0 sin resultados', async () => {
    const { tool } = fixture({ [TENANT_A]: [] });
    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'inexistente' }, session),
    )) as { found: boolean; totalMatches: number; items: unknown[] };
    expect(result.found).toBe(false);
    expect(result.totalMatches).toBe(0);
    expect(result.items).toEqual([]);
  });
});
