import {
  createCommerceToolRegistry,
  CUSTOMER_SALES_TOOLS,
  INTERNAL_ADMIN_TOOLS,
  isCommerceToolAllowed,
  COMMERCE_TOOL_SCHEMAS,
} from '../../ai/registry/commerce-tool.registry';
import { INTERNAL_TOOL_CATALOG } from '../../ai/registry/internal-tool.catalog';
import { ToolRegistry } from '../../ai/registry/tool.registry';
import { InternalToolRunner } from '../../ai/runners/internal-tool.runner';
import { CommerceService } from '../../services/commerce/commerce.service';
import type { BoardsService } from '../../services/boards/boards.service';
import type { PrismaService } from '../../services/prisma.service';
import { runWithTenant } from '../../database/tenant-context';
import { classifyToolEffect } from '../../ai/security/tool-effect-classification';

const tenant = '11111111-1111-4111-8111-111111111111';
const contactId = '22222222-2222-4222-8222-222222222222';
const otherId = '33333333-3333-4333-8333-333333333333';
const phone = '+525500009001';
const contact = { id: contactId, name: 'María', phone, email: 'm@example.test', custom_fields: {} };

function fixture(profile: 'customer' | 'admin' = 'customer') {
  const commerce = {
    searchProducts: jest.fn().mockResolvedValue([{ sku: 'ROYAL', stock: 2 }]),
    getProductDetail: jest.fn().mockResolvedValue({ sku: 'ROYAL', description: 'Facial' }),
    searchContacts: jest.fn().mockResolvedValue([contact]),
    findOrCreateContact: jest.fn().mockResolvedValue({ ...contact, already_existed: true }),
    listOrderSummaries: jest.fn().mockResolvedValue([{ id: otherId, total: '20.00' }]),
    getOrderDetail: jest.fn().mockResolvedValue({ id: otherId, items: [] }),
    createOrder: jest.fn().mockResolvedValue({ id: otherId }),
    adjustStock: jest.fn(),
    cancelOrder: jest.fn(),
  };
  const boards = {
    getBoardSchema: jest.fn(),
    listItems: jest.fn(),
    createItem: jest.fn(),
    updateItem: jest.fn(),
    deleteItem: jest.fn(),
  };
  const tools = createCommerceToolRegistry(
    boards as unknown as BoardsService,
    commerce as unknown as CommerceService,
    otherId,
    profile === 'customer' ? { profile, phone } : { profile },
  );
  return { commerce, boards, tools };
}

describe('commerce registry permissions and canonical contracts', () => {
  it('registers all schemas globally without editable session identity', () => {
    for (const name of INTERNAL_ADMIN_TOOLS) {
      expect(INTERNAL_TOOL_CATALOG[name].inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
      expect(COMMERCE_TOOL_SCHEMAS[name].safeParse({ tenant_id: otherId }).success).toBe(false);
      expect(isCommerceToolAllowed(name, 'admin')).toBe(true);
    }
    expect(CUSTOMER_SALES_TOOLS).not.toContain('adjust_stock');
    expect(CUSTOMER_SALES_TOOLS).not.toContain('cancel_order');
    expect(CUSTOMER_SALES_TOOLS).not.toContain('create_board_item');
    expect(INTERNAL_TOOL_CATALOG.get_product_detail.inputSchema.anyOf).toEqual([
      { required: ['product_id'] },
      { required: ['sku'] },
    ]);
  });

  it('dispatches all six new tools and injects the conversation contact filter', () =>
    runWithTenant(tenant, async () => {
      const { tools, commerce } = fixture();
      await expect(tools.search_products.execute({ q: 'seca' })).resolves.toEqual([
        { sku: 'ROYAL', stock: 2 },
      ]);
      await tools.get_product_detail.execute({ sku: 'ROYAL' });
      await tools.search_contacts.execute({});
      await expect(tools.create_contact.execute({ name: 'María' })).resolves.toMatchObject({
        already_existed: true,
      });
      await tools.list_orders.execute({});
      await tools.get_order_detail.execute({ order_id: otherId });
      expect(commerce.searchProducts).toHaveBeenCalledWith({
        q: 'seca',
        in_stock_only: false,
        limit: 10,
        offset: 0,
      });
      expect(commerce.searchContacts).toHaveBeenCalledWith({ limit: 10, offset: 0 }, contactId);
      expect(commerce.findOrCreateContact).toHaveBeenCalledWith({ name: 'María', phone });
      expect(commerce.listOrderSummaries).toHaveBeenCalledWith({
        contact_id: contactId,
        limit: 10,
        offset: 0,
      });
      expect(commerce.getOrderDetail).toHaveBeenCalledWith({ order_id: otherId }, contactId);
    }));

  it('denies stock/board/cancellation operations even when called directly', () =>
    runWithTenant(tenant, async () => {
      const { tools, commerce, boards } = fixture();
      for (const name of INTERNAL_ADMIN_TOOLS.filter(
        (key) => !isCommerceToolAllowed(key, 'customer'),
      )) {
        expect(() => tools[name].execute({})).toThrow('perfil interno');
      }
      expect(commerce.adjustStock).not.toHaveBeenCalled();
      expect(boards.createItem).not.toHaveBeenCalled();
      const admin = fixture('admin');
      await admin.tools.adjust_stock.execute({ productId: otherId, delta: 1, reason: 'restock' });
      expect(admin.commerce.adjustStock).toHaveBeenCalled();
    }));

  it('fails closed for foreign contacts, duplicate email ownership and missing session contact', () =>
    runWithTenant(tenant, async () => {
      const { tools, commerce } = fixture();
      await expect(tools.list_orders.execute({ contact_id: otherId })).rejects.toThrow(
        'tus pedidos',
      );
      await expect(
        tools.create_order.execute({
          contactId: otherId,
          items: [{ productId: otherId, quantity: 1 }],
        }),
      ).rejects.toThrow('tu contacto');
      await expect(tools.create_contact.execute({ name: 'x', phone: '999' })).rejects.toThrow(
        'teléfono',
      );
      commerce.findOrCreateContact.mockResolvedValueOnce({
        ...contact,
        phone: '999',
        already_existed: true,
      });
      await expect(
        tools.create_contact.execute({ name: 'x', email: 'm@example.test' }),
      ).rejects.toThrow('otro contacto');
      commerce.searchContacts.mockResolvedValue([]);
      await expect(tools.search_contacts.execute({})).resolves.toEqual([]);
      await expect(tools.list_orders.execute({})).rejects.toThrow('Registra primero');
      await expect(tools.get_order_detail.execute({ order_id: otherId })).rejects.toThrow(
        'Registra primero',
      );
      expect(commerce.createOrder).not.toHaveBeenCalled();
    }));

  it('accepts a national Mexican phone without treating the same suffix in another country as the session', () =>
    runWithTenant(tenant, async () => {
      const { tools, commerce } = fixture();
      await expect(
        tools.create_contact.execute({ name: 'Client', phone: '5500009001' }),
      ).resolves.toMatchObject({ id: contactId, contact_id: contactId });
      expect(commerce.findOrCreateContact).toHaveBeenLastCalledWith({ name: 'Client', phone });

      await expect(
        tools.create_contact.execute({ name: 'Client', phone: '+15500009001' }),
      ).rejects.toThrow('teléfono');
      expect(commerce.findOrCreateContact).toHaveBeenCalledTimes(1);

      commerce.findOrCreateContact.mockResolvedValueOnce({ ...contact, phone: '+15500009001' });
      await expect(tools.create_contact.execute({ name: 'Client' })).rejects.toThrow(
        'otro contacto',
      );
    }));

  it('pins registry instances to their tenant and rejects injected parameters', async () => {
    const { tools } = runWithTenant(tenant, () => fixture());
    expect(() => tools.search_products.execute({})).toThrow();
    expect(() => runWithTenant(otherId, () => tools.search_products.execute({}))).toThrow(
      'otro tenant',
    );
    expect(() =>
      runWithTenant(tenant, () => tools.search_products.execute({ tenantId: otherId })),
    ).toThrow();
  });

  it('filters privileged links for public topics but preserves them for trusted admin callers', async () => {
    const registry = new ToolRegistry({
      aiTopicTool: {
        findMany: jest.fn().mockResolvedValue(
          INTERNAL_ADMIN_TOOLS.map((key) => ({
            tool: {
              id: key,
              tenantId: null,
              name: key,
              internalKey: key,
              kind: 'internal',
              config: {},
              timeoutMs: 8000,
              allowlistDomains: [],
            },
          })),
        ),
      },
    } as unknown as PrismaService);
    const customer = await runWithTenant(tenant, () => registry.getToolsForTopic(otherId));
    expect(customer.map((tool) => tool.internalKey)).toEqual(CUSTOMER_SALES_TOOLS);
    const admin = await runWithTenant(tenant, () => registry.getToolsForTopic(otherId, 'admin'));
    expect(admin).toHaveLength(INTERNAL_ADMIN_TOOLS.length);
    for (const key of [
      'search_products',
      'get_product_detail',
      'search_contacts',
      'list_orders',
      'get_order_detail',
    ]) {
      expect(
        classifyToolEffect({ kind: 'internal', internalKey: key } as Parameters<
          typeof classifyToolEffect
        >[0]),
      ).toBe('verified_read');
    }
  });

  it('connects canonical commerce keys to the existing internal executor', async () => {
    const search = jest.spyOn(CommerceService.prototype, 'searchProducts').mockResolvedValue([]);
    try {
      const runner = new InternalToolRunner({ prisma: {} } as ConstructorParameters<
        typeof InternalToolRunner
      >[0]);
      await expect(
        runWithTenant(tenant, () =>
          runner.execute(
            'search_products',
            {},
            {
              tenantId: tenant,
              conversationId: otherId,
              phone,
            },
          ),
        ),
      ).resolves.toEqual({ items: [] });
      await expect(
        runWithTenant(tenant, () =>
          runner.execute(
            'adjust_stock',
            { profile: 'admin' },
            {
              tenantId: tenant,
              conversationId: otherId,
              phone,
            },
          ),
        ),
      ).rejects.toThrow('perfil interno');
      expect(search).toHaveBeenCalled();
    } finally {
      search.mockRestore();
    }
  });
});
