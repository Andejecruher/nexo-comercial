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
} from './commerce.schemas';

type Tx = Prisma.TransactionClient;
const Money = Decimal.clone({ precision: 40 });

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
