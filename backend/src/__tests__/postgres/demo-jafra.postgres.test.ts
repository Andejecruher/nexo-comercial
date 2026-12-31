import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { seedJafraCommerce, jafraSeedId } from '../../../prisma/seed/dev/jafra-commerce.seed';
import { createSeedPrismaClient } from '../../../prisma/seed/shared/utils';
import { seedTenantDemoData } from '../../../prisma/seed/dev/tenant-demo.seed';
import { runWithTenant } from '../../database/tenant-context';
import { CommerceService } from '../../services/commerce/commerce.service';
import { BoardsService } from '../../services/boards/boards.service';
import { createCommerceToolRegistry } from '../../ai/registry/commerce-tool.registry';
import { InternalToolRunner } from '../../ai/runners/internal-tool.runner';
import { ToolRegistry } from '../../ai/registry/tool.registry';
import { ensureGlobalInternalTools } from '../../ai/templates/global-internal-tools';
import { applyDefaultCommercialAiTemplate } from '../../ai/templates/default-commercial-ai.template';
import { runAsSystem } from '../../database/tenant-context';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { createPostgresTestTenant } from './support/test-tenant';

jest.setTimeout(30000);

describe('Jafra demo, commercial tools and PostgreSQL isolation', () => {
  const admin = new PrismaClient();
  const database = 'jafra_' + randomUUID().replaceAll('-', '');
  let db: PrismaClient;
  let seedDb: ReturnType<typeof createSeedPrismaClient>;
  let commerce: CommerceService;
  let boards: BoardsService;
  let tenant: { id: string; slug: string; name: string };
  let other: typeof tenant;
  let actor: string;
  const counts = async (tenantId: string) => ({
    products: await db.product.count({ where: { tenantId } }),
    contacts: await db.contact.count({ where: { tenantId } }),
    orders: await db.order.count({ where: { tenantId } }),
    items: await db.orderItem.count({ where: { tenantId } }),
    movements: await db.stockMovement.count({ where: { tenantId } }),
    boards: await db.board.count({ where: { tenantId } }),
    columns: await db.boardColumn.count({ where: { tenantId } }),
    rows: await db.boardItem.count({ where: { tenantId } }),
    views: await db.boardView.count({ where: { tenantId } }),
  });
  beforeAll(async () => {
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasourceUrl: url.toString() });
    seedDb = db.$extends(tenantIsolationExtension);
    commerce = new CommerceService(seedDb as unknown as PrismaClient);
    boards = new BoardsService(seedDb as unknown as PrismaClient);
    tenant = { ...(await createPostgresTestTenant(db, 'jafra')), name: 'Belleza Jafra' };
    other = { ...(await createPostgresTestTenant(db, 'jafra-other')), name: 'Otra empresa' };
    actor = (
      await db.user.create({ data: { email: 'jafra-owner@example.test', hashedPassword: 'test' } })
    ).id;
    for (const t of [tenant, other]) {
      await db.tenantMembership.create({ data: { tenantId: t.id, userId: actor } });
      await db.tenant.update({ where: { id: t.id }, data: { ownerId: actor } });
    }
  }, 90000);
  afterAll(async () => {
    await db?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });

  it('seeds twice with exact counts, stable IDs and no cross-tenant collisions', async () => {
    const citizen = await db.citizen.create({
      data: { tenantId: tenant.id, name: 'Demo anterior', phone: '+525500009001' },
    });
    const legacy = await db.conversation.create({
      data: {
        id: '7d3f2c10-1a2b-4c3d-8e4f-5a6b7c8d9e01',
        tenantId: tenant.id,
        citizenId: citizen.id,
      },
    });
    await seedTenantDemoData(seedDb, tenant);
    const snapshot = await counts(tenant.id);
    const ids = await db.order.findMany({
      where: { tenantId: tenant.id },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    await seedTenantDemoData(seedDb, tenant);
    expect(await counts(tenant.id)).toEqual(snapshot);
    expect(
      await db.conversation.findMany({
        where: { tenantId: tenant.id },
        select: { id: true },
      }),
    ).toEqual([{ id: legacy.id }]);
    expect(await db.ticket.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect(await db.event.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect(snapshot).toEqual({
      products: 11,
      contacts: 4,
      orders: 3,
      items: 4,
      movements: 14,
      boards: 2,
      columns: 7,
      rows: 6,
      views: 2,
    });
    expect(
      await db.order.findMany({
        where: { tenantId: tenant.id },
        orderBy: { id: 'asc' },
        select: { id: true },
      }),
    ).toEqual(ids);
    await seedJafraCommerce(seedDb, other);
    expect(await counts(other.id)).toEqual(snapshot);
    expect(jafraSeedId(tenant.id, 'JAFRA-DEMO-001')).not.toEqual(
      jafraSeedId(other.id, 'JAFRA-DEMO-001'),
    );
  });

  it('keeps exact totals, a balanced stock ledger and cancellation traceability', async () => {
    const products = await db.product.findMany({ where: { tenantId: tenant.id } });
    for (const product of products) {
      const ledger = await db.stockMovement.aggregate({
        where: { tenantId: tenant.id, productId: product.id },
        _sum: { delta: true },
      });
      expect(product.stock).toBe(ledger._sum.delta ?? 0);
      expect(product.searchText).toContain(product.name);
      expect(product.searchText).toContain(
        String((product.customFields as { linea: string }).linea),
      );
    }
    expect(products.find((p) => p.sku === 'JAF-ALM-CREMA')?.stock).toBe(2);
    expect(products.find((p) => p.sku === 'JAF-DN-CRAZY')?.stock).toBe(0);
    expect(products.find((p) => p.sku === 'JAF-SRV-FACIAL')).toMatchObject({
      trackInventory: false,
      stock: 0,
    });
    const orders = await db.order.findMany({
      where: { tenantId: tenant.id },
      include: { items: true, movements: true },
    });
    for (const order of orders) {
      expect(order.subtotal.toFixed(2)).toBe(order.total.toFixed(2));
      expect(order.items.reduce((sum, line) => sum + Number(line.lineTotal), 0)).toBe(
        Number(order.total),
      );
      for (const line of order.items) {
        expect(line.lineTotal.toFixed(2)).toBe(line.unitPrice.mul(line.quantity).toFixed(2));
        expect(line.unitPrice.toFixed(2)).toBe(
          products.find((p) => p.id === line.productId)?.price.toFixed(2),
        );
      }
    }
    const cancelled = orders.find((order) => order.status === 'cancelled')!;
    expect(cancelled.movements.map(({ reason }) => reason).sort()).toEqual([
      'cancellation',
      'sale',
    ]);
    expect(cancelled.movements.reduce((sum, movement) => sum + movement.delta, 0)).toBe(0);
  });

  it('expands real inventory and contact relations on all three campaign rows', () =>
    runWithTenant(tenant.id, async () => {
      const boardId = jafraSeedId(tenant.id, 'campaign-board');
      const schema = await boards.getBoardSchema(boardId);
      expect(schema.board.name).toBe('Campañas y Seguimiento Jafra');
      expect(schema.columns.map((column) => column.type)).toEqual([
        'enum',
        'number',
        'date',
        'product_single',
        'contact_single',
        'relation_single',
      ]);
      expect(await boards.listViews(boardId)).toMatchObject([
        { name: 'Vista general', isDefault: true },
      ]);
      const result = await boards.listItems(boardId, { expand_relations: true });
      expect(result.items).toHaveLength(3);
      expect(result.included.channel.map(({ label }) => label)).toEqual([
        'WhatsApp',
        'Catálogo',
        'Seguimiento personal',
      ]);
      for (const item of result.items) {
        const values = item.values as Record<string, string>;
        expect(
          await db.product.count({
            where: { tenantId: tenant.id, id: values.product },
          }),
        ).toBe(1);
        expect(
          await db.contact.count({
            where: { tenantId: tenant.id, id: values.contact },
          }),
        ).toBe(1);
        expect(item).toMatchObject({
          relations: { product: { id: values.product }, contact: { id: values.contact } },
        });
      }
    }));

  it('searches custom fields, applies stock filters before paging and returns public product details', () =>
    runWithTenant(tenant.id, async () => {
      const tools = createCommerceToolRegistry(boards, commerce, actor);
      const facial = await tools.search_products.execute({ q: 'madura' });
      expect(facial).toHaveLength(1);
      expect(await tools.search_products.execute({ q: 'Royal madura' })).toHaveLength(1);
      expect(facial[0]).toMatchObject({
        sku: 'JAF-ROY-SUERO',
        track_inventory: true,
        price: '899.00',
      });
      expect(Object.keys(facial[0]).sort()).toEqual(
        ['id', 'sku', 'name', 'price', 'stock', 'track_inventory', 'custom_fields'].sort(),
      );
      const stocked = await tools.search_products.execute({ in_stock_only: true, limit: 25 });
      expect(stocked).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ sku: 'JAF-DN-CRAZY' })]),
      );
      expect(stocked).toEqual(
        expect.arrayContaining([expect.objectContaining({ sku: 'JAF-SRV-FACIAL' })]),
      );
      const page1 = await tools.search_products.execute({ in_stock_only: true, limit: 1 });
      const page2 = await tools.search_products.execute({
        in_stock_only: true,
        limit: 1,
        offset: 1,
      });
      expect(page1[0].id).not.toBe(page2[0].id);
      const detail = await tools.get_product_detail.execute({ sku: 'JAF-ROY-SUERO' });
      expect(detail).toHaveProperty('description');
      expect(detail).not.toHaveProperty('cost');
      await expect(
        tools.get_product_detail.execute({ product_id: jafraSeedId(other.id, 'JAF-ROY-SUERO') }),
      ).rejects.toThrow();
    }));

  it('searches contacts by q, phone/email and never reads or writes outside tenant context', () =>
    runWithTenant(tenant.id, async () => {
      expect(await commerce.searchContacts({ q: 'VIP' })).toHaveLength(1);
      expect(await commerce.searchContacts({ q: 'María VIP' })).toHaveLength(1);
      expect(await commerce.searchContacts({ phone: '525500009001' })).toHaveLength(1);
      expect(await commerce.searchContacts({ email: 'MARIA.FERNANDA@example.test' })).toHaveLength(
        1,
      );
      expect(await commerce.searchContacts({ q: 'María', limit: 1 })).toHaveLength(1);
      const local = await commerce.findOrCreateContact({
        name: 'Local',
        email: 'same@example.test',
      });
      const foreign = await runWithTenant(other.id, () =>
        commerce.findOrCreateContact({ name: 'Other', email: 'same@example.test' }),
      );
      expect(local.id).not.toBe(foreign.id);
      expect(foreign.already_existed).toBe(false);
    }));

  it('deduplicates active phone OR email atomically and ignores deleted contacts', () =>
    runWithTenant(tenant.id, async () => {
      const existing = await commerce.findOrCreateContact({ name: 'María', phone: '525500009001' });
      expect(existing.already_existed).toBe(true);
      const results = await Promise.all(
        Array.from({ length: 3 }, () =>
          commerce.findOrCreateContact({
            name: 'Concurrente',
            email: 'concurrent@example.test',
            phone: '+52 55 0000 9999',
          }),
        ),
      );
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(results.filter((r) => !r.already_existed)).toHaveLength(1);
      expect(
        (
          await commerce.findOrCreateContact({
            name: 'Duplicado',
            email: 'CONCURRENT@example.test',
          })
        ).already_existed,
      ).toBe(true);
      await commerce.deleteContact(results[0].id);
      expect(await commerce.searchContacts({ email: 'concurrent@example.test' })).toEqual([]);
      const replaced = await commerce.findOrCreateContact({
        name: 'Nuevo',
        email: 'concurrent@example.test',
      });
      expect(replaced.already_existed).toBe(false);
      expect(replaced.id).not.toBe(results[0].id);
    }));

  it('returns order summaries/details scoped to the session contact and rejects foreign orders', () =>
    runWithTenant(tenant.id, async () => {
      const tools = createCommerceToolRegistry(boards, commerce, actor, {
        profile: 'customer',
        phone: '525500009001',
      });
      const orders = await tools.list_orders.execute({});
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({
        status: 'pending',
        total: '899.00',
        items_count: 1,
        contact_name: 'María Fernanda López',
      });
      const detail = await tools.get_order_detail.execute({ order_id: orders[0].id });
      expect(detail.items[0]).toMatchObject({
        sku: 'JAF-ROY-SUERO',
        quantity: 1,
        unit_price: '899.00',
        line_total: '899.00',
      });
      await expect(
        tools.get_order_detail.execute({ order_id: jafraSeedId(tenant.id, 'JAFRA-DEMO-001') }),
      ).rejects.toThrow();
      await expect(
        tools.get_order_detail.execute({ order_id: jafraSeedId(other.id, 'JAFRA-DEMO-002') }),
      ).rejects.toThrow();
      expect(await commerce.listOrderSummaries({ status: 'cancelled' })).toHaveLength(1);
      expect(await commerce.listOrderSummaries({ limit: 1, offset: 1 })).toHaveLength(1);
    }));

  it('excludes soft-deleted products from both searches and detail', () =>
    runWithTenant(tenant.id, async () => {
      const product = await commerce.createProduct(
        { name: 'Retirado', sku: 'DELETED', price: '1' },
        actor,
      );
      await commerce.deleteProduct(product.id);
      expect(await commerce.searchProducts({ q: 'Retirado' })).toEqual([]);
      await expect(commerce.getProductDetail({ sku: 'DELETED' })).rejects.toThrow();
    }));

  it('seeds canonical contracts and executes real read/order tools through the existing runner', async () => {
    await runAsSystem(() => db.$transaction(ensureGlobalInternalTools), 'test:global-tools');
    await runWithTenant(tenant.id, async () => {
      const applied = await applyDefaultCommercialAiTemplate(db, tenant.id, { jafraDemo: true });
      const topicId = applied.topics.find((t) => t.slug === 'ventas_y_pedidos')!.topicId;
      const registry = new ToolRegistry(seedDb as unknown as PrismaService);
      const definitions = await registry.getToolsForTopic(topicId);
      expect(definitions.map((t) => t.internalKey)).toEqual(
        expect.arrayContaining(['search_products', 'create_order', 'list_orders']),
      );
      expect(definitions.map((t) => t.internalKey)).not.toContain('adjust_stock');
      const runner = new InternalToolRunner({ prisma: seedDb } as unknown as ConstructorParameters<
        typeof InternalToolRunner
      >[0]);
      const context = {
        tenantId: tenant.id,
        conversationId: randomUUID(),
        phone: '525500009001',
        topicId,
      };
      const productResult = await runner.execute(
        'search_products',
        { q: 'JAF-ROY-SUERO' },
        context,
      );
      expect(productResult.items).toHaveLength(1);
      const contact = (await commerce.searchContacts({ phone: context.phone }))[0];
      const created = await runner.execute(
        'create_order',
        {
          contactId: contact.id,
          items: [{ productId: jafraSeedId(tenant.id, 'JAF-ROY-SUERO'), quantity: 1 }],
        },
        context,
      );
      expect(created).toHaveProperty('id');
      await expect(runner.execute('adjust_stock', {}, context)).rejects.toThrow('perfil interno');
      await db.tenantMembership.update({
        where: { tenantId_userId: { tenantId: tenant.id, userId: actor } },
        data: { status: 'inactive' },
      });
      await expect(commerce.resolveSalesActor()).rejects.toThrow('responsable activo');
    });
  });
});
