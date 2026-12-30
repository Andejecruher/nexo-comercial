import { Decimal } from '@prisma/client/runtime/library';
import {
  Prisma,
  type PrismaClient,
  type Contact,
  type Product,
  type Order,
  type OrderItem,
  type StockMovement,
  type StockReason,
} from '@prisma/client';
import { requireTenantId } from '../../database/tenant-context';
import { AppError } from '../../utils/app-error';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import {
  adjustStockSchema,
  contactSchema,
  createOrderSchema,
  idSchema,
  listSchema,
  newProductSchema,
  orderListSchema,
  parse,
  productSchema,
  searchProductsSchema,
  productDetailSchema,
  searchContactsSchema,
  createToolContactSchema,
  listToolOrdersSchema,
  orderDetailSchema,
} from './commerce.schemas';

type Tx = Prisma.TransactionClient;
const Money = Decimal.clone({ precision: 40 });
const contactSelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  customFields: true,
} satisfies Prisma.ContactSelect;
const productSelect = {
  id: true,
  sku: true,
  name: true,
  price: true,
  stock: true,
  trackInventory: true,
  customFields: true,
} satisfies Prisma.ProductSelect;
const publicContact = (contact: Pick<Contact, keyof typeof contactSelect>) => ({
  id: contact.id,
  name: contact.name,
  phone: contact.phone,
  email: contact.email,
  custom_fields: contact.customFields,
});
const publicProduct = (product: Pick<Product, keyof typeof productSelect>) => ({
  id: product.id,
  sku: product.sku,
  name: product.name,
  price: product.price.toFixed(2),
  stock: product.stock,
  track_inventory: product.trackInventory,
  custom_fields: product.customFields,
});
const phoneIdentities = (phone: string) => {
  const canonical = normalizePhoneForStorage(phone);
  if (!canonical) throw AppError.badRequest('El teléfono debe contener dígitos.');
  return [...new Set([phone, canonical, `+${canonical}`])];
};
const catalogTextFilter = (q?: string) =>
  q
    ? {
        AND: q.split(/\s+/).map((term) => ({
          searchText: { contains: term, mode: 'insensitive' as const },
        })),
      }
    : {};
export interface OrderSummary {
  id: string;
  status: Order['status'];
  subtotal: string;
  tax: string;
  total: string;
  created_at: string;
  items_count: number;
  contact_name: string;
}
export type OrderDetail = Omit<OrderSummary, 'items_count'> & {
  notes: Order['notes'];
  items: {
    product_name: string;
    sku: string;
    quantity: number;
    unit_price: string;
    line_total: string;
  }[];
};

function active() {
  return { tenantId: requireTenantId(), deletedAt: null };
}

function activeRecord(id: string) {
  return { ...active(), id: parse(idSchema, id) };
}

// Los identificadores son fragmentos SQL estáticos; solo los valores provienen del cliente.
async function searchCatalog(
  db: PrismaClient,
  table: 'contacts' | 'products',
  query: unknown,
): Promise<{
  where: ReturnType<typeof active> & { id?: { in: string[] } };
  take?: number;
  skip?: number;
}> {
  const { q, limit, offset } = parse(listSchema, query);
  if (!q) return { where: active(), take: limit, skip: offset };
  const source = table === 'contacts' ? Prisma.sql`contacts` : Prisma.sql`products`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM ${source}
    WHERE tenant_id = ${requireTenantId()}::uuid AND deleted_at IS NULL
      AND (to_tsvector('simple',search_text) @@ plainto_tsquery('simple',${q})
        OR strpos(lower(search_text), lower(${q})) > 0)
    ORDER BY name, id LIMIT ${limit} OFFSET ${offset}
  `);
  return { where: { ...active(), id: { in: rows.map((row) => row.id) } } };
}

async function lockProduct(tx: Tx, productId: string, includeDeleted = false) {
  const tenantId = requireTenantId();
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM products WHERE tenant_id = ${tenantId}::uuid AND id = ${productId}::uuid
    AND (${includeDeleted} OR deleted_at IS NULL) FOR UPDATE`;
  if (!rows.length) throw AppError.notFound('Producto no encontrado.');
  return tx.product.findUniqueOrThrow({ where: { id: productId, tenantId } });
}

async function move(
  tx: Tx,
  productId: string,
  delta: number,
  reason: StockReason,
  createdBy: string,
  notes?: string,
  orderId?: string,
) {
  const tenantId = requireTenantId();
  const product = await lockProduct(tx, productId, reason === 'cancellation');
  if (!product.trackInventory && reason !== 'cancellation')
    throw AppError.badRequest('El servicio no controla inventario.');
  const stock = product.stock + delta;
  if (stock < 0)
    throw AppError.conflict(
      `Stock insuficiente para ${product.name}. Disponible: ${product.stock}.`,
    );
  if (stock > 2147483647) throw AppError.conflict('El stock supera el máximo permitido.');
  await tx.product.update({ where: { tenantId, id: productId }, data: { stock } });
  return tx.stockMovement.create({
    data: { tenantId, productId, orderId, delta, reason, createdBy, notes },
  });
}

export class CommerceService {
  constructor(private readonly db: PrismaClient) {}

  async searchProducts(input: unknown = {}): Promise<ReturnType<typeof publicProduct>[]> {
    const { q, in_stock_only, limit, offset } = parse(searchProductsSchema, input);
    const rows = await this.db.product.findMany({
      where: {
        ...active(),
        ...catalogTextFilter(q),
        ...(in_stock_only ? { OR: [{ trackInventory: false }, { stock: { gt: 0 } }] } : {}),
      },
      select: productSelect,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    });
    return rows.map(publicProduct);
  }

  async getProductDetail(
    input: unknown,
  ): Promise<ReturnType<typeof publicProduct> & { description: Product['description'] }> {
    const { product_id, sku } = parse(productDetailSchema, input);
    const product = await this.db.product.findFirstOrThrow({
      where: { ...active(), id: product_id, sku },
      select: { ...productSelect, description: true },
    });
    return { ...publicProduct(product), description: product.description };
  }

  async searchContacts(
    input: unknown = {},
    trustedContactId?: string,
  ): Promise<ReturnType<typeof publicContact>[]> {
    const { q, phone, email, limit, offset } = parse(searchContactsSchema, input);
    const rows = await this.db.contact.findMany({
      where: {
        ...active(),
        id: trustedContactId ? parse(idSchema, trustedContactId) : undefined,
        ...catalogTextFilter(q),
        phone: phone ? { in: phoneIdentities(phone) } : undefined,
        email: email ? { equals: email, mode: 'insensitive' } : undefined,
      },
      select: contactSelect,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    });
    return rows.map(publicContact);
  }

  async findOrCreateContact(
    input: unknown,
  ): Promise<ReturnType<typeof publicContact> & { already_existed: boolean }> {
    const { name, phone, email, custom_fields } = parse(createToolContactSchema, input);
    const tenantId = requireTenantId();
    return this.db.$transaction(async (tx) => {
      // Serializa altas de IA por tenant: también protege coincidencias por teléfono O correo.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`commerce:contacts:${tenantId}`}, 0))`;
      const identities: Prisma.ContactWhereInput[] = [
        ...(phone ? [{ phone: { in: phoneIdentities(phone) } }] : []),
        ...(email ? [{ email: { equals: email, mode: 'insensitive' as const } }] : []),
      ];
      const existing = identities.length
        ? await tx.contact.findFirst({
            where: { ...active(), OR: identities },
            select: contactSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          })
        : undefined;
      if (existing) return { ...publicContact(existing), already_existed: true };
      const contact = await tx.contact.create({
        data: {
          tenantId,
          name,
          phone: phone ? normalizePhoneForStorage(phone) : undefined,
          email: email?.toLowerCase(),
          customFields: custom_fields,
        },
        select: contactSelect,
      });
      return { ...publicContact(contact), already_existed: false };
    });
  }

  async listOrderSummaries(input: unknown = {}): Promise<OrderSummary[]> {
    const { contact_id, status, limit, offset } = parse(listToolOrdersSchema, input);
    const rows = await this.db.order.findMany({
      where: { ...active(), contactId: contact_id, status },
      select: {
        id: true,
        status: true,
        subtotal: true,
        tax: true,
        total: true,
        createdAt: true,
        contact: { select: { name: true } },
        _count: { select: { items: { where: active() } } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: offset,
    });
    return rows.map((order) => ({
      id: order.id,
      status: order.status,
      subtotal: order.subtotal.toFixed(2),
      tax: order.tax.toFixed(2),
      total: order.total.toFixed(2),
      created_at: order.createdAt.toISOString(),
      items_count: order._count.items,
      contact_name: order.contact.name,
    }));
  }

  async getOrderDetail(input: unknown, trustedContactId?: string): Promise<OrderDetail> {
    const { order_id } = parse(orderDetailSchema, input);
    const order = await this.db.order.findFirstOrThrow({
      where: { ...active(), id: order_id, contactId: trustedContactId },
      include: {
        contact: { select: { name: true } },
        items: {
          where: active(),
          orderBy: { id: 'asc' },
          include: { product: { select: { name: true, sku: true } } },
        },
      },
    });
    return {
      id: order.id,
      status: order.status,
      subtotal: order.subtotal.toFixed(2),
      tax: order.tax.toFixed(2),
      total: order.total.toFixed(2),
      created_at: order.createdAt.toISOString(),
      contact_name: order.contact.name,
      notes: order.notes,
      items: order.items.map((item) => ({
        product_name: item.product.name,
        sku: item.product.sku,
        quantity: item.quantity,
        unit_price: item.unitPrice.toFixed(2),
        line_total: item.lineTotal.toFixed(2),
      })),
    };
  }

  /** Actor histórico de la automatización; nunca se obtiene de argumentos del modelo. */
  async resolveSalesActor(): Promise<string> {
    const tenantId = requireTenantId();
    const tenant = await this.db.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { ownerId: true },
    });
    const member = tenant.ownerId
      ? await this.db.tenantMembership.findFirst({
          where: { tenantId, userId: tenant.ownerId, status: 'active', user: { isActive: true } },
          select: { userId: true },
        })
      : undefined;
    if (!member)
      throw AppError.forbidden('La automatización requiere un responsable activo del tenant.');
    return member.userId;
  }

  async listContacts(query: unknown = {}): Promise<Contact[]> {
    return this.db.contact.findMany({
      ...(await searchCatalog(this.db, 'contacts', query)),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  getContact(id: string): Promise<Contact> {
    return this.db.contact.findFirstOrThrow({ where: activeRecord(id) });
  }
  createContact(input: unknown): Promise<Contact> {
    return this.db.contact.create({
      data: { ...parse(contactSchema, input), tenantId: requireTenantId() },
    });
  }
  updateContact(id: string, input: unknown): Promise<Contact> {
    return this.db.contact.update({
      where: activeRecord(id),
      data: parse(contactSchema.partial(), input),
    });
  }
  deleteContact(id: string): Promise<Contact> {
    return this.db.contact.update({
      where: activeRecord(id),
      data: { deletedAt: new Date() },
    });
  }
  async listProducts(query: unknown = {}): Promise<Product[]> {
    return this.db.product.findMany({
      ...(await searchCatalog(this.db, 'products', query)),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  getProduct(id: string): Promise<Product> {
    return this.db.product.findFirstOrThrow({ where: activeRecord(id) });
  }
  createProduct(input: unknown, actor: string): Promise<Product> {
    const { stock, ...data } = parse(newProductSchema, input);
    const tenantId = requireTenantId();
    return this.db.$transaction(async (tx) => {
      const product = await tx.product.create({ data: { ...data, tenantId } });
      if (!stock) return product;
      await move(tx, product.id, stock, 'restock', actor, 'Inventario inicial');
      return tx.product.findUniqueOrThrow({ where: { id: product.id, tenantId } });
    });
  }
  updateProduct(id: string, input: unknown): Promise<Product> {
    return this.db.product.update({
      where: activeRecord(id),
      data: parse(productSchema.partial(), input),
    });
  }
  deleteProduct(id: string): Promise<Product> {
    return this.db.product.update({
      where: activeRecord(id),
      data: { deletedAt: new Date() },
    });
  }
  async listMovements(id: string, query: unknown = {}): Promise<StockMovement[]> {
    const { limit, offset } = parse(listSchema, query);
    await this.getProduct(id);
    return this.db.stockMovement.findMany({
      where: { ...active(), productId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: offset,
    });
  }
  adjustStock(input: unknown, actor: string): Promise<StockMovement> {
    const { productId, delta, reason, notes } = parse(adjustStockSchema, input);
    return this.db.$transaction((tx) => move(tx, productId, delta, reason, actor, notes));
  }

  listOrders(query: unknown = {}): Promise<(Order & { contact: Pick<Contact, 'id' | 'name'> })[]> {
    const { status, limit, offset } = parse(orderListSchema, query);
    return this.db.order.findMany({
      where: { ...active(), status },
      include: { contact: { select: { id: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: offset,
    });
  }
  getOrder(id: string): Promise<
    Order & {
      contact: Pick<Contact, 'id' | 'name'>;
      items: (OrderItem & { product: Pick<Product, 'id' | 'name' | 'sku'> })[];
    }
  > {
    return this.db.order.findFirstOrThrow({
      where: activeRecord(id),
      include: {
        contact: { select: { id: true, name: true } },
        items: {
          where: active(),
          include: { product: { select: { id: true, sku: true, name: true } } },
        },
      },
    });
  }
  createOrder(input: unknown, actor: string): Promise<Order & { items: OrderItem[] }> {
    const { contactId, items, notes } = parse(createOrderSchema, input);
    const tenantId = requireTenantId();
    return this.db.$transaction(async (tx) => {
      const contacts = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM contacts WHERE tenant_id = ${tenantId}::uuid AND id = ${contactId}::uuid AND deleted_at IS NULL FOR SHARE`;
      if (!contacts.length) throw AppError.notFound('Contacto no encontrado.');
      const lines = [];
      let subtotal = new Money(0);
      for (const item of items.sort((a, b) => a.productId.localeCompare(b.productId))) {
        const product = await lockProduct(tx, item.productId);
        const lineTotal = new Money(product.price.toString()).mul(item.quantity);
        subtotal = subtotal.plus(lineTotal);
        lines.push({
          ...item,
          lineTotal,
          unitPrice: product.price,
          tracked: product.trackInventory,
        });
      }
      const order = await tx.order.create({
        data: { tenantId, contactId, subtotal, total: subtotal, notes },
      });
      for (const { tracked, ...line } of lines) {
        await tx.orderItem.create({ data: { ...line, tenantId, orderId: order.id } });
        if (tracked)
          await move(tx, line.productId, -line.quantity, 'sale', actor, undefined, order.id);
      }
      return tx.order.findUniqueOrThrow({
        where: { id: order.id, tenantId },
        include: { items: { where: active() } },
      });
    });
  }
  cancelOrder(id: string, actor: string): Promise<Order & { items: OrderItem[] }> {
    const orderId = parse(idSchema, id);
    const tenantId = requireTenantId();
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { status: string }[]
      >`SELECT status FROM orders WHERE tenant_id = ${tenantId}::uuid AND id = ${orderId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!rows.length) throw AppError.notFound('Pedido no encontrado.');
      if (rows[0].status !== 'cancelled') {
        const sales = await tx.stockMovement.findMany({
          where: { ...active(), orderId, reason: 'sale' },
          orderBy: { productId: 'asc' },
        });
        for (const sale of sales)
          await move(tx, sale.productId, -sale.delta, 'cancellation', actor, undefined, orderId);
        await tx.order.update({ where: { tenantId, id: orderId }, data: { status: 'cancelled' } });
      }
      return tx.order.findUniqueOrThrow({
        where: { id: orderId, tenantId },
        include: { items: { where: active() } },
      });
    });
  }
}
