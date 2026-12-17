import { createHash } from 'node:crypto';
import { InventoryMovementType, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { AppError } from '../../utils/app-error';
import { normalizeTenantSlug } from '../tenants/tenant.contract';
import type {
  BalanceListQuery,
  CategoryListQuery,
  CreateMovementInput,
  CreateProductCategoryInput,
  CreateProductInput,
  CreateWarehouseInput,
  CreateWarehouseLocationInput,
  CreateProductVariantInput,
  MovementItemInput,
  MovementListQuery,
  ProductListQuery,
  ReverseMovementInput,
  UpdateProductCategoryInput,
  UpdateProductInput,
  UpdateProductVariantInput,
  UpdateWarehouseInput,
  UpdateWarehouseLocationInput,
  WarehouseListQuery,
} from './inventory.contract';

/**
 * Tenant inventory service (Phase 5).
 *
 * Invariants enforced here, inside PostgreSQL transactions:
 * - Balances change ONLY through movements; product/variant edits never
 *   touch stock.
 * - Every movement writes its items, the balance updates and an audit entry
 *   in the SAME transaction, with balance rows locked `FOR UPDATE` in a
 *   deterministic order (variant, warehouse, location) so concurrent
 *   outputs cannot produce negative stock and transfers cannot deadlock.
 * - Adjustments read the authoritative balance inside the transaction; the
 *   client never supplies the previous balance.
 * - An idempotency key is bound to a SHA-256 hash of the canonical payload:
 *   replay with the same payload returns the original movement, replay with
 *   a different payload is rejected (409).
 * - Confirmed movements are immutable: no update/delete path exists.
 *   Corrections are `reversal` movements that invert the original items.
 * - Services (kind=service) never generate stock.
 *
 * Every query is scoped by tenantId from the authorized TenantContext.
 * Composite FKs in PostgreSQL make cross-tenant references impossible even
 * if a check here were missed.
 */

type Tx = Prisma.TransactionClient;

export function formatQuantity(value: Prisma.Decimal | string | number): string {
  // Pure string normalization: Prisma Decimal copies do not all expose
  // toFixed (jest runtime), and quantities are bounded (scale 3), so plain
  // decimal notation with exponent expansion is exact and sufficient.
  let text = String(value).trim();
  if (/e/i.test(text)) {
    const [mantissa, exponentText] = text.toLowerCase().split('e');
    const exponent = Number.parseInt(exponentText, 10);
    const negative = mantissa.startsWith('-');
    const unsigned = mantissa.replace(/^-/, '').replace('.', '');
    const point = (mantissa.replace(/^-/, '').split('.')[0]?.length ?? 1) + exponent;
    if (point <= 0) text = `${negative ? '-' : ''}0.${'0'.repeat(-point)}${unsigned}`;
    else if (point >= unsigned.length) text = `${negative ? '-' : ''}${unsigned}${'0'.repeat(point - unsigned.length)}`;
    else text = `${negative ? '-' : ''}${unsigned.slice(0, point)}.${unsigned.slice(point)}`;
  }
  if (text.includes('.')) text = text.replace(/\.?0+$/, '');
  return text === '-0' ? '0' : text;
}

const dec = (value: string): Prisma.Decimal => new Prisma.Decimal(value);

const conflict = (message: string, code: string) => new AppError(message, 409, code);
const notFound = (message: string) => new AppError(message, 404, 'INVENTORY_NOT_FOUND');
const badRequest = (message: string, code = 'INVENTORY_VALIDATION_ERROR') =>
  new AppError(message, 400, code);

function canonicalHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function pageOf(query: { page: number; limit: number }) {
  return { skip: (query.page - 1) * query.limit, take: query.limit };
}

function paginationMeta(page: number, limit: number, total: number) {
  return {
    nextCursor: undefined as string | undefined,
    prevCursor: undefined as string | undefined,
    hasNextPage: page * limit < total,
    count: limit,
    page,
    total,
  };
}

// ── DTOs ────────────────────────────────────────────────────────────────────

export interface ProductCategoryDto {
  id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductVariantDto {
  id: string;
  tenantId: string;
  productId: string;
  sku: string;
  barcode?: string;
  attributes: Record<string, string | number | boolean>;
  isDefault: boolean;
  isActive: boolean;
  minStock: string;
  referencePriceMinor?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductDto {
  id: string;
  tenantId: string;
  categoryId?: string;
  name: string;
  description?: string;
  kind: 'physical' | 'service';
  unit: string;
  currency: string;
  isActive: boolean;
  variants: ProductVariantDto[];
  createdAt: Date;
  updatedAt: Date;
}

export interface WarehouseDto {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  address?: string;
  isActive: boolean;
  locations: WarehouseLocationDto[];
  createdAt: Date;
  updatedAt: Date;
}

export interface WarehouseLocationDto {
  id: string;
  tenantId: string;
  warehouseId: string;
  name: string;
  code: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface InventoryBalanceDto {
  id: string;
  tenantId: string;
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  warehouseId: string;
  warehouseName: string;
  locationId: string;
  locationName: string;
  quantity: string;
  updatedAt: Date;
}

export interface InventoryMovementItemDto {
  id: string;
  variantId: string;
  sku: string;
  quantity: string;
  previousBalance?: string;
  sourceWarehouseId?: string;
  sourceLocationId?: string;
  destinationWarehouseId?: string;
  destinationLocationId?: string;
}

export interface InventoryMovementDto {
  id: string;
  tenantId: string;
  type: string;
  actorId: string;
  reference?: string;
  reason?: string;
  reversesMovementId?: string;
  hasIdempotencyKey: boolean;
  items: InventoryMovementItemDto[];
  createdAt: Date;
}

export interface InventoryAlertDto {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  totalQuantity: string;
  minStock: string;
  unit: string;
}

export interface InventoryDashboardDto {
  products: { total: number; active: number; physical: number; service: number };
  warehouses: { total: number; active: number };
  stockTotals: Array<{ warehouseId: string; warehouseName: string; quantity: string; variantCount: number }>;
  outOfStock: InventoryAlertDto[];
  lowStock: InventoryAlertDto[];
  recentMovements: InventoryMovementDto[];
}

// ── Mappers ─────────────────────────────────────────────────────────────────

type CategoryRow = {
  id: string; tenantId: string; name: string; slug: string; description: string | null;
  isActive: boolean; createdAt: Date; updatedAt: Date;
};
const toCategory = (r: CategoryRow): ProductCategoryDto => ({
  id: r.id, tenantId: r.tenantId, name: r.name, slug: r.slug,
  ...(r.description !== null ? { description: r.description } : {}),
  isActive: r.isActive, createdAt: r.createdAt, updatedAt: r.updatedAt,
});

type VariantRow = {
  id: string; tenantId: string; productId: string; sku: string; barcode: string | null;
  attributes: Prisma.JsonValue; isDefault: boolean; isActive: boolean;
  minStock: Prisma.Decimal; referencePriceMinor: bigint | null; createdAt: Date; updatedAt: Date;
};
const toVariant = (r: VariantRow): ProductVariantDto => ({
  id: r.id, tenantId: r.tenantId, productId: r.productId, sku: r.sku,
  ...(r.barcode !== null ? { barcode: r.barcode } : {}),
  attributes: (r.attributes ?? {}) as Record<string, string | number | boolean>,
  isDefault: r.isDefault, isActive: r.isActive,
  minStock: formatQuantity(r.minStock),
  ...(r.referencePriceMinor !== null ? { referencePriceMinor: r.referencePriceMinor.toString() } : {}),
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

type ProductRow = {
  id: string; tenantId: string; name: string;
  categoryId: string | null; description: string | null; kind: 'physical' | 'service';
  unit: string; currency: string; isActive: boolean;
  createdAt: Date; updatedAt: Date; variants?: VariantRow[];
};
const toProduct = (r: ProductRow): ProductDto => ({
  id: r.id, tenantId: r.tenantId,
  ...(r.categoryId !== null ? { categoryId: r.categoryId } : {}),
  name: r.name,
  ...(r.description !== null ? { description: r.description } : {}),
  kind: r.kind, unit: r.unit, currency: r.currency, isActive: r.isActive,
  variants: (r.variants ?? []).map(toVariant),
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

type WarehouseRow = {
  id: string; tenantId: string; name: string; code: string; address: string | null;
  isActive: boolean; createdAt: Date; updatedAt: Date;
  locations?: Array<Omit<WarehouseLocationDto, 'tenantId'> & { tenantId: string }>;
};
const toLocation = (r: WarehouseLocationDto): WarehouseLocationDto => r;
const toWarehouse = (r: WarehouseRow): WarehouseDto => ({
  id: r.id, tenantId: r.tenantId, name: r.name, code: r.code,
  ...(r.address !== null ? { address: r.address } : {}),
  isActive: r.isActive,
  locations: (r.locations ?? []).map((l) => toLocation(l as WarehouseLocationDto)),
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

// ── Service ─────────────────────────────────────────────────────────────────

export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(
    tx: Tx,
    actorId: string,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: { actorId, action, targetType, targetId, metadata: metadata as Prisma.InputJsonValue },
    });
  }

  // ── Categories ────────────────────────────────────────────────────────────

  async listCategories(tenantId: string, query: CategoryListQuery) {
    const where: Prisma.ProductCategoryWhereInput = {
      tenantId,
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? { OR: [{ name: { contains: query.search, mode: 'insensitive' } }, { slug: { contains: query.search, mode: 'insensitive' } }] }
        : {}),
    };
    const { skip, take } = pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.productCategory.findMany({ where, orderBy: [{ name: 'asc' }], skip, take }),
      this.prisma.productCategory.count({ where }),
    ]);
    return { items: rows.map(toCategory), meta: paginationMeta(query.page, query.limit, total) };
  }

  async createCategory(tenantId: string, actorId: string, input: CreateProductCategoryInput) {
    const slug = input.slug ?? normalizeTenantSlug(input.name);
    if (!slug) throw badRequest('Category slug is required.');
    return this.prisma.$transaction(async (tx) => {
      try {
        const created = await tx.productCategory.create({
          data: {
            tenantId, name: input.name, slug,
            ...(input.description !== undefined ? { description: input.description } : {}),
          },
        });
        await this.audit(tx, actorId, 'inventory.category.create', 'ProductCategory', created.id, { tenantId, slug });
        return toCategory(created);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A category with that slug already exists in this tenant.', 'INVENTORY_CATEGORY_SLUG_TAKEN');
        throw error;
      }
    });
  }

  async updateCategory(tenantId: string, actorId: string, id: string, input: UpdateProductCategoryInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.productCategory.findFirst({ where: { tenantId, id } });
      if (!existing) throw notFound('Category not found.');
      const updated = await tx.productCategory.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await this.audit(tx, actorId, 'inventory.category.update', 'ProductCategory', id, { tenantId, isActive: updated.isActive });
      return toCategory(updated);
    });
  }

  // ── Products & variants ───────────────────────────────────────────────────

  async listProducts(tenantId: string, query: ProductListQuery) {
    const where: Prisma.ProductWhereInput = {
      tenantId,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { variants: { some: { OR: [
                { sku: { contains: query.search, mode: 'insensitive' } },
                { barcode: { contains: query.search, mode: 'insensitive' } },
              ] } } },
            ],
          }
        : {}),
    };
    const { skip, take } = pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: { variants: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } },
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        skip, take,
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items: rows.map(toProduct), meta: paginationMeta(query.page, query.limit, total) };
  }

  async getProduct(tenantId: string, id: string): Promise<ProductDto> {
    const row = await this.prisma.product.findFirst({
      where: { tenantId, id },
      include: { variants: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } },
    });
    if (!row) throw notFound('Product not found.');
    return toProduct(row);
  }

  async createProduct(tenantId: string, actorId: string, input: CreateProductInput) {
    const variants: CreateProductVariantInput[] = [...(input.variants ?? [])];
    if (variants.length === 0) {
      if (!input.sku) throw badRequest('A product needs at least one variant (sku or variants[]).');
      variants.push({ sku: input.sku });
    }
    const flagged = variants.filter((v) => v.isDefault).length;
    if (flagged > 1) throw badRequest('Only one variant can be the default.');

    return this.prisma.$transaction(async (tx) => {
      if (input.categoryId) {
        const category = await tx.productCategory.findFirst({ where: { tenantId, id: input.categoryId } });
        if (!category) throw notFound('Category not found.');
        if (!category.isActive) throw conflict('Category is inactive.', 'INVENTORY_CATEGORY_INACTIVE');
      }
      const product = await tx.product.create({
        data: {
          tenantId, name: input.name, currency: input.currency,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.unit !== undefined ? { unit: input.unit } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      const skus = new Set<string>();
      for (const [index, variant] of variants.entries()) {
        if (skus.has(variant.sku)) throw conflict(`Duplicate SKU in payload: ${variant.sku}`, 'INVENTORY_SKU_TAKEN');
        skus.add(variant.sku);
        try {
          await tx.productVariant.create({
            data: {
              tenantId, productId: product.id, sku: variant.sku,
              isDefault: flagged === 0 ? index === 0 : variant.isDefault === true,
              ...(variant.barcode !== undefined ? { barcode: variant.barcode } : {}),
              ...(variant.attributes !== undefined ? { attributes: variant.attributes as Prisma.InputJsonValue } : {}),
              ...(variant.minStock !== undefined ? { minStock: dec(variant.minStock) } : {}),
              ...(variant.referencePriceMinor !== undefined ? { referencePriceMinor: BigInt(variant.referencePriceMinor) } : {}),
            },
          });
        } catch (error) {
          if (isUniqueViolation(error)) throw conflict('SKU or barcode already exists in this tenant.', 'INVENTORY_SKU_TAKEN');
          throw error;
        }
      }
      await this.audit(tx, actorId, 'inventory.product.create', 'Product', product.id, { tenantId, kind: product.kind, variantCount: variants.length });
      return this.loadProduct(tx, tenantId, product.id);
    });
  }

  private async loadProduct(tx: Tx, tenantId: string, id: string): Promise<ProductDto> {
    const row = await tx.product.findFirstOrThrow({
      where: { tenantId, id },
      include: { variants: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } },
    });
    return toProduct(row);
  }

  async updateProduct(tenantId: string, actorId: string, id: string, input: UpdateProductInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.product.findFirst({ where: { tenantId, id } });
      if (!existing) throw notFound('Product not found.');
      if (input.categoryId) {
        const category = await tx.productCategory.findFirst({ where: { tenantId, id: input.categoryId } });
        if (!category) throw notFound('Category not found.');
        if (!category.isActive) throw conflict('Category is inactive.', 'INVENTORY_CATEGORY_INACTIVE');
      }
      const hasPhysicalStock = existing.kind === 'physical'
        ? await tx.inventoryBalance.count({ where: { tenantId, quantity: { gt: 0 }, variant: { productId: id } } }) > 0
        : false;
      if (input.kind !== undefined && input.kind !== existing.kind && hasPhysicalStock) {
        throw conflict('Cannot change the kind of a product with stock; turn it into a service only after stock reaches zero through movements.', 'INVENTORY_PRODUCT_KIND_LOCKED');
      }
      const updated = await tx.product.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.unit !== undefined ? { unit: input.unit } : {}),
          ...(input.currency !== undefined ? { currency: input.currency } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await this.audit(tx, actorId, 'inventory.product.update', 'Product', id, { tenantId, kind: updated.kind, isActive: updated.isActive });
      return this.loadProduct(tx, tenantId, id);
    });
  }

  async addVariant(tenantId: string, actorId: string, productId: string, input: CreateProductVariantInput) {
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { tenantId, id: productId } });
      if (!product) throw notFound('Product not found.');
      const count = await tx.productVariant.count({ where: { tenantId, productId } });
      try {
        const created = await tx.productVariant.create({
          data: {
            tenantId, productId, sku: input.sku,
            isDefault: count === 0 ? true : input.isDefault === true,
            ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
            ...(input.attributes !== undefined ? { attributes: input.attributes as Prisma.InputJsonValue } : {}),
            ...(input.minStock !== undefined ? { minStock: dec(input.minStock) } : {}),
            ...(input.referencePriceMinor !== undefined ? { referencePriceMinor: BigInt(input.referencePriceMinor) } : {}),
          },
        });
        await this.audit(tx, actorId, 'inventory.variant.create', 'ProductVariant', created.id, { tenantId, productId, sku: input.sku });
        return toVariant(created);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('SKU or barcode already exists in this tenant.', 'INVENTORY_SKU_TAKEN');
        throw error;
      }
    });
  }

  async updateVariant(tenantId: string, actorId: string, id: string, input: UpdateProductVariantInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findFirst({ where: { tenantId, id } });
      if (!existing) throw notFound('Variant not found.');
      try {
        const updated = await tx.productVariant.update({
          where: { id },
          data: {
            ...(input.sku !== undefined ? { sku: input.sku } : {}),
            ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
            ...(input.attributes !== undefined ? { attributes: input.attributes as Prisma.InputJsonValue } : {}),
            ...(input.minStock !== undefined ? { minStock: dec(input.minStock) } : {}),
            ...(input.referencePriceMinor !== undefined ? { referencePriceMinor: input.referencePriceMinor === null ? null : BigInt(input.referencePriceMinor) } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          },
        });
        await this.audit(tx, actorId, 'inventory.variant.update', 'ProductVariant', id, { tenantId, productId: existing.productId, isActive: updated.isActive });
        return toVariant(updated);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('SKU or barcode already exists in this tenant.', 'INVENTORY_SKU_TAKEN');
        throw error;
      }
    });
  }

  // ── Warehouses & locations ────────────────────────────────────────────────

  async listWarehouses(tenantId: string, query: WarehouseListQuery) {
    const where: Prisma.WarehouseWhereInput = {
      tenantId,
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? { OR: [{ name: { contains: query.search, mode: 'insensitive' } }, { code: { contains: query.search, mode: 'insensitive' } }] }
        : {}),
    };
    const { skip, take } = pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.warehouse.findMany({ where, include: { locations: { orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] } }, orderBy: [{ name: 'asc' }], skip, take }),
      this.prisma.warehouse.count({ where }),
    ]);
    return { items: rows.map(toWarehouse), meta: paginationMeta(query.page, query.limit, total) };
  }

  async createWarehouse(tenantId: string, actorId: string, input: CreateWarehouseInput) {
    return this.prisma.$transaction(async (tx) => {
      try {
        const warehouse = await tx.warehouse.create({
          data: {
            tenantId, name: input.name, code: input.code,
            ...(input.address !== undefined ? { address: input.address } : {}),
          },
        });
        // Every warehouse starts with a default location so balances always
        // have a concrete point and movements may omit locationId.
        await tx.warehouseLocation.create({
          data: { tenantId, warehouseId: warehouse.id, name: 'Principal', code: 'MAIN', isDefault: true },
        });
        await this.audit(tx, actorId, 'inventory.warehouse.create', 'Warehouse', warehouse.id, { tenantId, code: input.code });
        const row = await tx.warehouse.findFirstOrThrow({ where: { id: warehouse.id }, include: { locations: true } });
        return toWarehouse(row);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A warehouse with that code already exists in this tenant.', 'INVENTORY_WAREHOUSE_CODE_TAKEN');
        throw error;
      }
    });
  }

  async updateWarehouse(tenantId: string, actorId: string, id: string, input: UpdateWarehouseInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.warehouse.findFirst({ where: { tenantId, id } });
      if (!existing) throw notFound('Warehouse not found.');
      if (input.isActive === false) {
        const stocked = await tx.inventoryBalance.count({ where: { tenantId, warehouseId: id, quantity: { gt: 0 } } });
        if (stocked > 0) throw conflict('Warehouse has stock and cannot be deactivated; move or adjust it to zero first.', 'INVENTORY_WAREHOUSE_HAS_STOCK');
      }
      try {
        const updated = await tx.warehouse.update({
          where: { id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.code !== undefined ? { code: input.code } : {}),
            ...(input.address !== undefined ? { address: input.address } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          },
        });
        await this.audit(tx, actorId, 'inventory.warehouse.update', 'Warehouse', id, { tenantId, isActive: updated.isActive });
        const row = await tx.warehouse.findFirstOrThrow({ where: { id }, include: { locations: true } });
        return toWarehouse(row);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A warehouse with that code already exists in this tenant.', 'INVENTORY_WAREHOUSE_CODE_TAKEN');
        throw error;
      }
    });
  }

  async listLocations(tenantId: string, warehouseId: string) {
    const warehouse = await this.prisma.warehouse.findFirst({ where: { tenantId, id: warehouseId }, select: { id: true } });
    if (!warehouse) throw notFound('Warehouse not found.');
    const rows = await this.prisma.warehouseLocation.findMany({
      where: { tenantId, warehouseId },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
    return rows.map((r) => toLocation(r as unknown as WarehouseLocationDto));
  }

  async createLocation(tenantId: string, actorId: string, warehouseId: string, input: CreateWarehouseLocationInput) {
    return this.prisma.$transaction(async (tx) => {
      const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: warehouseId } });
      if (!warehouse) throw notFound('Warehouse not found.');
      try {
        const created = await tx.warehouseLocation.create({
          data: { tenantId, warehouseId, name: input.name, code: input.code },
        });
        await this.audit(tx, actorId, 'inventory.warehouse_location.create', 'WarehouseLocation', created.id, { tenantId, warehouseId, code: input.code });
        return toLocation(created as unknown as WarehouseLocationDto);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A location with that code already exists in this warehouse.', 'INVENTORY_LOCATION_CODE_TAKEN');
        throw error;
      }
    });
  }

  async updateLocation(tenantId: string, actorId: string, id: string, input: UpdateWarehouseLocationInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.warehouseLocation.findFirst({ where: { tenantId, id } });
      if (!existing) throw notFound('Location not found.');
      if (input.isActive === false) {
        if (existing.isDefault) throw conflict('The default location cannot be deactivated.', 'INVENTORY_LOCATION_IS_DEFAULT');
        const stocked = await tx.inventoryBalance.count({ where: { tenantId, locationId: id, quantity: { gt: 0 } } });
        if (stocked > 0) throw conflict('Location has stock and cannot be deactivated until it reaches zero.', 'INVENTORY_LOCATION_HAS_STOCK');
      }
      try {
        const updated = await tx.warehouseLocation.update({
          where: { id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.code !== undefined ? { code: input.code } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          },
        });
        await this.audit(tx, actorId, 'inventory.warehouse_location.update', 'WarehouseLocation', id, { tenantId, isActive: updated.isActive });
        return toLocation(updated as unknown as WarehouseLocationDto);
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A location with that code already exists in this warehouse.', 'INVENTORY_LOCATION_CODE_TAKEN');
        throw error;
      }
    });
  }

  // ── Balances & alerts (read) ──────────────────────────────────────────────

  async listBalances(tenantId: string, query: BalanceListQuery) {
    const where: Prisma.InventoryBalanceWhereInput = {
      tenantId,
      ...(query.variantId ? { variantId: query.variantId } : {}),
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query.locationId ? { locationId: query.locationId } : {}),
      ...(query.productId ? { variant: { productId: query.productId } } : {}),
      ...(query.search
        ? { variant: { OR: [
            { sku: { contains: query.search, mode: 'insensitive' } },
            { product: { name: { contains: query.search, mode: 'insensitive' } } },
          ] } }
        : {}),
    };
    const { skip, take } = pageOf(query);
    const [balances, total] = await Promise.all([
      this.prisma.inventoryBalance.findMany({
        where,
        include: {
          variant: { include: { product: { select: { id: true, name: true } } } },
          warehouse: { select: { name: true } },
          location: { select: { name: true } },
        },
        orderBy: [{ warehouseId: 'asc' }, { variantId: 'asc' }],
        skip, take,
      }),
      this.prisma.inventoryBalance.count({ where }),
    ]);
    const items: InventoryBalanceDto[] = balances.map((b) => ({
      id: b.id, tenantId: b.tenantId, variantId: b.variantId,
      productId: b.variant.product.id, sku: b.variant.sku, productName: b.variant.product.name,
      warehouseId: b.warehouseId, warehouseName: b.warehouse.name,
      locationId: b.locationId, locationName: b.location.name,
      quantity: formatQuantity(b.quantity), updatedAt: b.updatedAt,
    }));
    return { items, meta: paginationMeta(query.page, query.limit, total) };
  }

  private async variantTotals(tenantId: string) {
    const grouped = await this.prisma.inventoryBalance.groupBy({
      by: ['variantId'],
      where: { tenantId },
      _sum: { quantity: true },
    });
    return new Map(grouped.map((g) => [g.variantId, g._sum.quantity ?? new Prisma.Decimal(0)]));
  }

  private async stockAlerts(tenantId: string): Promise<{ outOfStock: InventoryAlertDto[]; lowStock: InventoryAlertDto[] }> {
    const variants = await this.prisma.productVariant.findMany({
      where: {
        tenantId, isActive: true,
        product: { isActive: true, kind: 'physical' },
      },
      include: { product: { select: { id: true, name: true, unit: true } } },
      orderBy: [{ sku: 'asc' }],
    });
    const totals = await this.variantTotals(tenantId);
    const outOfStock: InventoryAlertDto[] = [];
    const lowStock: InventoryAlertDto[] = [];
    for (const variant of variants) {
      const total = totals.get(variant.id) ?? new Prisma.Decimal(0);
      const dto: InventoryAlertDto = {
        variantId: variant.id, productId: variant.product.id, productName: variant.product.name,
        sku: variant.sku, totalQuantity: formatQuantity(total),
        minStock: formatQuantity(variant.minStock), unit: variant.product.unit,
      };
      if (total.isZero()) outOfStock.push(dto);
      else if (variant.minStock.gt(0) && total.lt(variant.minStock)) lowStock.push(dto);
    }
    return { outOfStock, lowStock };
  }

  async dashboard(tenantId: string): Promise<InventoryDashboardDto> {
    const [activeProducts, physical, service, allProducts, activeWarehouses, allWarehouses, grouped, alerts, recent] =
      await Promise.all([
        this.prisma.product.count({ where: { tenantId, isActive: true } }),
        this.prisma.product.count({ where: { tenantId, kind: 'physical' } }),
        this.prisma.product.count({ where: { tenantId, kind: 'service' } }),
        this.prisma.product.count({ where: { tenantId } }),
        this.prisma.warehouse.count({ where: { tenantId, isActive: true } }),
        this.prisma.warehouse.count({ where: { tenantId } }),
        this.prisma.inventoryBalance.groupBy({
          by: ['warehouseId'],
          where: { tenantId },
          _sum: { quantity: true },
          _count: { _all: true },
        }),
        this.stockAlerts(tenantId),
        this.listMovements(tenantId, { page: 1, limit: 10 }),
      ]);
    const warehouses = grouped.length
      ? await this.prisma.warehouse.findMany({ where: { tenantId, id: { in: grouped.map((g) => g.warehouseId) } }, select: { id: true, name: true } })
      : [];
    const names = new Map(warehouses.map((w) => [w.id, w.name]));
    return {
      products: { total: allProducts, active: activeProducts, physical, service },
      warehouses: { total: allWarehouses, active: activeWarehouses },
      stockTotals: grouped.map((g) => ({
        warehouseId: g.warehouseId,
        warehouseName: names.get(g.warehouseId) ?? g.warehouseId,
        quantity: formatQuantity(g._sum.quantity ?? new Prisma.Decimal(0)),
        variantCount: g._count._all,
      })),
      outOfStock: alerts.outOfStock,
      lowStock: alerts.lowStock,
      recentMovements: recent.items,
    };
  }

  // ── Movements (read) ──────────────────────────────────────────────────────

  private toMovement(row: {
    id: string; tenantId: string; type: string; actorId: string; reference: string | null;
    reason: string | null; idempotencyKey: string | null; reversesMovementId: string | null;
    createdAt: Date;
    items: Array<{
      id: string; variantId: string; quantity: Prisma.Decimal; previousBalance: Prisma.Decimal | null;
      sourceWarehouseId: string | null; sourceLocationId: string | null;
      destinationWarehouseId: string | null; destinationLocationId: string | null;
      variant?: { sku: string } | null;
    }>;
  }): InventoryMovementDto {
    return {
      id: row.id, tenantId: row.tenantId, type: row.type, actorId: row.actorId,
      ...(row.reference !== null ? { reference: row.reference } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(row.reversesMovementId !== null ? { reversesMovementId: row.reversesMovementId } : {}),
      hasIdempotencyKey: row.idempotencyKey !== null,
      items: row.items.map((item) => ({
        id: item.id, variantId: item.variantId,
        sku: item.variant?.sku ?? '',
        quantity: formatQuantity(item.quantity),
        ...(item.previousBalance !== null ? { previousBalance: formatQuantity(item.previousBalance) } : {}),
        ...(item.sourceWarehouseId !== null ? { sourceWarehouseId: item.sourceWarehouseId } : {}),
        ...(item.sourceLocationId !== null ? { sourceLocationId: item.sourceLocationId } : {}),
        ...(item.destinationWarehouseId !== null ? { destinationWarehouseId: item.destinationWarehouseId } : {}),
        ...(item.destinationLocationId !== null ? { destinationLocationId: item.destinationLocationId } : {}),
      })),
      createdAt: row.createdAt,
    };
  }

  async listMovements(tenantId: string, query: MovementListQuery) {
    const where: Prisma.InventoryMovementWhereInput = {
      tenantId,
      ...(query.type ? { type: query.type } : {}),
      ...(query.variantId ? { items: { some: { variantId: query.variantId } } } : {}),
      ...(query.warehouseId
        ? { items: { some: { OR: [{ sourceWarehouseId: query.warehouseId }, { destinationWarehouseId: query.warehouseId }] } } }
        : {}),
    };
    const { skip, take } = pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.inventoryMovement.findMany({
        where,
        include: { items: { include: { variant: { select: { sku: true } } }, orderBy: [{ createdAt: 'asc' }] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip, take,
      }),
      this.prisma.inventoryMovement.count({ where }),
    ]);
    return { items: rows.map((r) => this.toMovement(r)), meta: paginationMeta(query.page, query.limit, total) };
  }

  async getMovement(tenantId: string, id: string): Promise<InventoryMovementDto> {
    const row = await this.prisma.inventoryMovement.findFirst({
      where: { tenantId, id },
      include: { items: { include: { variant: { select: { sku: true } } }, orderBy: [{ createdAt: 'asc' }] } },
    });
    if (!row) throw notFound('Movement not found.');
    return this.toMovement(row);
  }

  // ── Movement engine ───────────────────────────────────────────────────────

  private balanceKey(variantId: string, warehouseId: string, locationId: string): string {
    return `${variantId}|${warehouseId}|${locationId}`;
  }

  private async resolvePoint(
    tx: Tx,
    tenantId: string,
    warehouseId: string | undefined,
    locationId: string | undefined,
    label: string,
  ): Promise<{ warehouseId: string; locationId: string }> {
    if (!warehouseId) throw badRequest(`Movement item is missing ${label} warehouse.`);
    const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: warehouseId }, select: { id: true, isActive: true } });
    if (!warehouse) throw notFound(`${label} warehouse not found in this tenant.`);
    if (!warehouse.isActive) throw conflict(`${label} warehouse is inactive.`, 'INVENTORY_WAREHOUSE_INACTIVE');
    if (locationId) {
      const location = await tx.warehouseLocation.findFirst({
        where: { tenantId, warehouseId, id: locationId },
        select: { id: true, isActive: true },
      });
      if (!location) throw notFound(`${label} location does not belong to that warehouse.`);
      if (!location.isActive) throw conflict(`${label} location is inactive.`, 'INVENTORY_LOCATION_INACTIVE');
      return { warehouseId, locationId };
    }
    const fallback = await tx.warehouseLocation.findFirst({
      where: { tenantId, warehouseId, isDefault: true, isActive: true },
      select: { id: true },
    });
    if (!fallback) throw conflict(`${label} warehouse has no active default location.`, 'INVENTORY_NO_DEFAULT_LOCATION');
    return { warehouseId, locationId: fallback.id };
  }

  private async ensureAndLockBalances(
    tx: Tx,
    tenantId: string,
    keys: Array<{ variantId: string; warehouseId: string; locationId: string }>,
  ): Promise<Map<string, { id: string; quantity: Prisma.Decimal }>> {
    const unique = new Map<string, { variantId: string; warehouseId: string; locationId: string }>();
    for (const key of keys) unique.set(this.balanceKey(key.variantId, key.warehouseId, key.locationId), key);
    for (const key of unique.values()) {
      await tx.$executeRaw`
        INSERT INTO "inventory_balances" ("id", "tenant_id", "variant_id", "warehouse_id", "location_id", "quantity", "created_at", "updated_at")
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${key.variantId}::uuid, ${key.warehouseId}::uuid, ${key.locationId}::uuid, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT ("tenant_id", "variant_id", "warehouse_id", "location_id") DO NOTHING`;
    }
    const variantIds = [...new Set([...unique.values()].map((k) => k.variantId))];
    if (variantIds.length === 0) return new Map();
    const rows = await tx.$queryRaw<Array<{ id: string; variant_id: string; warehouse_id: string; location_id: string; quantity: Prisma.Decimal }>>`
      SELECT "id", "variant_id", "warehouse_id", "location_id", "quantity"
      FROM "inventory_balances"
      WHERE "tenant_id" = ${tenantId}::uuid AND "variant_id" = ANY(${variantIds}::uuid[])
      ORDER BY "variant_id", "warehouse_id", "location_id"
      FOR UPDATE`;
    const locked = new Map<string, { id: string; quantity: Prisma.Decimal }>();
    for (const row of rows) {
      const key = this.balanceKey(row.variant_id, row.warehouse_id, row.location_id);
      if (unique.has(key)) locked.set(key, { id: row.id, quantity: new Prisma.Decimal(row.quantity) });
    }
    return locked;
  }

  private async applyDelta(
    tx: Tx,
    locked: Map<string, { id: string; quantity: Prisma.Decimal }>,
    key: string,
    delta: Prisma.Decimal,
    sku: string,
  ): Promise<Prisma.Decimal> {
    const row = locked.get(key);
    if (!row) throw new AppError('Inventory balance row missing inside transaction.', 500, 'INVENTORY_INTERNAL');
    const next = row.quantity.plus(delta);
    if (next.isNegative()) {
      throw conflict(`Insufficient stock for SKU ${sku}.`, 'INVENTORY_INSUFFICIENT_STOCK');
    }
    await tx.inventoryBalance.update({ where: { id: row.id }, data: { quantity: next } });
    row.quantity = next;
    return next;
  }

  private async loadMovementItems(
    tx: Tx,
    tenantId: string,
    movementId: string,
  ): Promise<InventoryMovementDto> {
    const row = await tx.inventoryMovement.findFirstOrThrow({
      where: { tenantId, id: movementId },
      include: { items: { include: { variant: { select: { sku: true } } }, orderBy: [{ createdAt: 'asc' }] } },
    });
    return this.toMovement(row);
  }

  private movementHash(type: string, reference: string | undefined, reason: string | undefined, items: unknown): string {
    return canonicalHash({ type, reference: reference ?? null, reason: reason ?? null, items });
  }

  private normalizeItemsForHash(items: MovementItemInput[]): unknown {
    return items
      .map((item) => ({ ...item }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }

  async registerMovement(tenantId: string, actorId: string, input: CreateMovementInput, headerKey?: string) {
    const idempotencyKey = headerKey ?? input.idempotencyKey;
    const requestHash = this.movementHash(input.type, input.reference, input.reason, this.normalizeItemsForHash(input.items));
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (idempotencyKey) {
          const existing = await tx.inventoryMovement.findUnique({
            where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
            select: { id: true, requestHash: true },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw conflict('Idempotency key was already used with a different payload.', 'INVENTORY_IDEMPOTENCY_KEY_CONFLICT');
            }
            return this.loadMovementItems(tx, tenantId, existing.id);
          }
        }
        return this.executeMovement(tx, tenantId, actorId, input, idempotencyKey, requestHash);
      }, { maxWait: 5_000, timeout: 20_000 });
    } catch (error) {
      // Lost the create race on the idempotency unique: replay the winner.
      if (idempotencyKey && isUniqueViolation(error)) {
        const existing = await this.prisma.inventoryMovement.findUnique({
          where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
          select: { id: true, requestHash: true },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('Idempotency key was already used with a different payload.', 'INVENTORY_IDEMPOTENCY_KEY_CONFLICT');
          }
          return this.getMovement(tenantId, existing.id);
        }
      }
      throw error;
    }
  }

  private async validateMovableVariants(tx: Tx, tenantId: string, variantIds: string[]) {
    const variants = await tx.productVariant.findMany({
      where: { tenantId, id: { in: variantIds } },
      include: { product: { select: { kind: true, isActive: true } } },
    });
    const byId = new Map(variants.map((v) => [v.id, v]));
    for (const variantId of variantIds) {
      const variant = byId.get(variantId);
      if (!variant) throw notFound(`Variant ${variantId} not found in this tenant.`);
      if (variant.product.kind === 'service') {
        throw conflict(`SKU ${variant.sku} belongs to a service and cannot move stock.`, 'INVENTORY_SERVICE_NO_STOCK');
      }
      if (!variant.isActive || !variant.product.isActive) {
        throw conflict(`SKU ${variant.sku} is inactive and cannot move stock.`, 'INVENTORY_VARIANT_INACTIVE');
      }
    }
    return byId;
  }

  private async executeMovement(
    tx: Tx,
    tenantId: string,
    actorId: string,
    input: CreateMovementInput,
    idempotencyKey: string | undefined,
    requestHash: string,
  ): Promise<InventoryMovementDto> {
    const variantIds = [...new Set(input.items.map((i) => i.variantId))];
    const byId = await this.validateMovableVariants(tx, tenantId, variantIds);

    interface PlannedItem {
      variantId: string;
      sku: string;
      quantity: Prisma.Decimal;
      debits: Array<{ key: string; amount: Prisma.Decimal }>;
      credits: Array<{ key: string; amount: Prisma.Decimal }>;
      sourceWarehouseId?: string; sourceLocationId?: string;
      destinationWarehouseId?: string; destinationLocationId?: string;
      adjustmentPointKey?: string;
      delta?: Prisma.Decimal;
    }
    const planned: PlannedItem[] = [];
    const keys: Array<{ variantId: string; warehouseId: string; locationId: string }> = [];
    const pointKey = (variantId: string, p: { warehouseId: string; locationId: string }) => {
      keys.push({ variantId, warehouseId: p.warehouseId, locationId: p.locationId });
      return this.balanceKey(variantId, p.warehouseId, p.locationId);
    };

    {
      for (const item of input.items) {
        const sku = byId.get(item.variantId)!.sku;
        if (input.type === 'input') {
          if (!item.quantity) throw badRequest('Input item requires quantity.');
          const dest = await this.resolvePoint(tx, tenantId, item.warehouseId ?? item.toWarehouseId, item.locationId ?? item.toLocationId, 'Destination');
          planned.push({
            variantId: item.variantId, sku, quantity: dec(item.quantity),
            debits: [], credits: [{ key: pointKey(item.variantId, dest), amount: dec(item.quantity) }],
            destinationWarehouseId: dest.warehouseId, destinationLocationId: dest.locationId,
          });
        } else if (input.type === 'output') {
          if (!item.quantity) throw badRequest('Output item requires quantity.');
          const source = await this.resolvePoint(tx, tenantId, item.warehouseId ?? item.fromWarehouseId, item.locationId ?? item.fromLocationId, 'Source');
          planned.push({
            variantId: item.variantId, sku, quantity: dec(item.quantity),
            debits: [{ key: pointKey(item.variantId, source), amount: dec(item.quantity) }], credits: [],
            sourceWarehouseId: source.warehouseId, sourceLocationId: source.locationId,
          });
        } else if (input.type === 'adjustment') {
          if (!item.delta) throw badRequest('Adjustment item requires a signed delta.');
          const point = await this.resolvePoint(tx, tenantId, item.warehouseId, item.locationId, 'Adjustment');
          const key = pointKey(item.variantId, point);
          planned.push({
            variantId: item.variantId, sku, quantity: dec(item.delta),
            debits: [], credits: [], adjustmentPointKey: key, delta: dec(item.delta),
            // Adjustments record only the affected point (source); the
            // distinct-points CHECK governs transfers, not adjustments.
            sourceWarehouseId: point.warehouseId, sourceLocationId: point.locationId,
          });
        } else {
          // transfer
          if (!item.quantity) throw badRequest('Transfer item requires quantity.');
          const source = await this.resolvePoint(tx, tenantId, item.fromWarehouseId, item.fromLocationId, 'Source');
          const dest = await this.resolvePoint(tx, tenantId, item.toWarehouseId, item.toLocationId, 'Destination');
          if (source.warehouseId === dest.warehouseId && source.locationId === dest.locationId) {
            throw badRequest('Transfer source and destination must be different points.', 'INVENTORY_TRANSFER_SAME_POINT');
          }
          planned.push({
            variantId: item.variantId, sku, quantity: dec(item.quantity),
            debits: [{ key: pointKey(item.variantId, source), amount: dec(item.quantity) }],
            credits: [{ key: pointKey(item.variantId, dest), amount: dec(item.quantity) }],
            sourceWarehouseId: source.warehouseId, sourceLocationId: source.locationId,
            destinationWarehouseId: dest.warehouseId, destinationLocationId: dest.locationId,
          });
        }
      }
    }

    return this.finalizeMovement(tx, tenantId, actorId, {
      type: InventoryMovementType[input.type],
      planned, keys, requestHash,
      ...(input.reference !== undefined ? { reference: input.reference } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    });
  }

  private async finalizeMovement(
    tx: Tx,
    tenantId: string,
    actorId: string,
    args: {
      type: InventoryMovementType;
      planned: Array<{
        variantId: string; sku: string; quantity: Prisma.Decimal;
        debits: Array<{ key: string; amount: Prisma.Decimal }>;
        credits: Array<{ key: string; amount: Prisma.Decimal }>;
        sourceWarehouseId?: string; sourceLocationId?: string;
        destinationWarehouseId?: string; destinationLocationId?: string;
        adjustmentPointKey?: string; delta?: Prisma.Decimal;
      }>;
      keys: Array<{ variantId: string; warehouseId: string; locationId: string }>;
      requestHash: string;
      reference?: string; reason?: string; idempotencyKey?: string;
      reversesMovementId?: string;
    },
  ): Promise<InventoryMovementDto> {
    const locked = await this.ensureAndLockBalances(tx, tenantId, args.keys);
    const movement = await tx.inventoryMovement.create({
      data: {
        tenantId, actorId, type: args.type, requestHash: args.requestHash,
        ...(args.reference !== undefined ? { reference: args.reference } : {}),
        ...(args.reason !== undefined ? { reason: args.reason } : {}),
        ...(args.idempotencyKey !== undefined ? { idempotencyKey: args.idempotencyKey } : {}),
        ...(args.reversesMovementId !== undefined ? { reversesMovementId: args.reversesMovementId } : {}),
      },
    });

    for (const item of args.planned) {
      let previousBalance: Prisma.Decimal | undefined;
      if (item.adjustmentPointKey) {
        const row = locked.get(item.adjustmentPointKey);
        previousBalance = row ? row.quantity : new Prisma.Decimal(0);
        await this.applyDelta(tx, locked, item.adjustmentPointKey, item.delta!, item.sku);
      }
      for (const debit of item.debits) {
        await this.applyDelta(tx, locked, debit.key, debit.amount.negated(), item.sku);
      }
      for (const credit of item.credits) {
        await this.applyDelta(tx, locked, credit.key, credit.amount, item.sku);
      }
      await tx.inventoryMovementItem.create({
        data: {
          tenantId, movementId: movement.id, variantId: item.variantId, quantity: item.quantity,
          ...(previousBalance !== undefined ? { previousBalance } : {}),
          ...(item.sourceWarehouseId !== undefined ? { sourceWarehouseId: item.sourceWarehouseId } : {}),
          ...(item.sourceLocationId !== undefined ? { sourceLocationId: item.sourceLocationId } : {}),
          ...(item.destinationWarehouseId !== undefined ? { destinationWarehouseId: item.destinationWarehouseId } : {}),
          ...(item.destinationLocationId !== undefined ? { destinationLocationId: item.destinationLocationId } : {}),
        },
      });
    }

    await this.audit(tx, actorId, `inventory.movement.${args.type}`, 'InventoryMovement', movement.id, {
      tenantId, type: args.type, reference: args.reference ?? null,
      reversesMovementId: args.reversesMovementId ?? null,
      itemCount: args.planned.length,
    });
    return this.loadMovementItems(tx, tenantId, movement.id);
  }

  async reverseMovement(tenantId: string, actorId: string, movementId: string, input: ReverseMovementInput, headerKey?: string) {
    const idempotencyKey = headerKey ?? input.idempotencyKey;
    const requestHash = this.movementHash('reversal', undefined, input.reason, { reversesMovementId: movementId });
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (idempotencyKey) {
          const existing = await tx.inventoryMovement.findUnique({
            where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
            select: { id: true, requestHash: true },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw conflict('Idempotency key was already used with a different payload.', 'INVENTORY_IDEMPOTENCY_KEY_CONFLICT');
            }
            return this.loadMovementItems(tx, tenantId, existing.id);
          }
        }

        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "inventory_movements" WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${movementId}::uuid FOR UPDATE`;
        if (lockedRows.length === 0) throw notFound('Movement not found.');
        const original = await tx.inventoryMovement.findFirstOrThrow({
          where: { tenantId, id: movementId },
          include: { items: true },
        });
        if (original.type === 'reversal') {
          throw conflict('A compensating reversal cannot itself be reversed.', 'INVENTORY_REVERSAL_NOT_REVERSIBLE');
        }
        const already = await tx.inventoryMovement.findFirst({
          where: { tenantId, reversesMovementId: movementId },
          select: { id: true },
        });
        if (already) throw conflict('This movement has already been reversed.', 'INVENTORY_ALREADY_REVERSED');

        const variantIds = [...new Set(original.items.map((i) => i.variantId))];
        const byId = await this.validateMovableVariants(tx, tenantId, variantIds);
        const keys: Array<{ variantId: string; warehouseId: string; locationId: string }> = [];
        const pointKey = (variantId: string, warehouseId: string, locationId: string) => {
          keys.push({ variantId, warehouseId, locationId });
          return this.balanceKey(variantId, warehouseId, locationId);
        };
        const planned = original.items.map((item) => {
          const sku = byId.get(item.variantId)!.sku;
          const base = { variantId: item.variantId, sku };
          if (original.type === 'adjustment') {
            // Stored quantity is the signed delta; the reversal applies its
            // negation at the same point and records the balance before it.
            const warehouseId = item.sourceWarehouseId!;
            const locationId = item.sourceLocationId!;
            return {
              ...base, quantity: item.quantity.negated(),
              debits: [], credits: [],
              adjustmentPointKey: pointKey(item.variantId, warehouseId, locationId),
              delta: item.quantity.negated(),
              sourceWarehouseId: warehouseId, sourceLocationId: locationId,
            };
          }
          if (original.type === 'input') {
            return {
              ...base, quantity: item.quantity,
              debits: [{ key: pointKey(item.variantId, item.destinationWarehouseId!, item.destinationLocationId!), amount: item.quantity }],
              credits: [],
              sourceWarehouseId: item.destinationWarehouseId ?? undefined,
              sourceLocationId: item.destinationLocationId ?? undefined,
            };
          }
          if (original.type === 'output') {
            return {
              ...base, quantity: item.quantity,
              debits: [],
              credits: [{ key: pointKey(item.variantId, item.sourceWarehouseId!, item.sourceLocationId!), amount: item.quantity }],
              destinationWarehouseId: item.sourceWarehouseId ?? undefined,
              destinationLocationId: item.sourceLocationId ?? undefined,
            };
          }
          // transfer: debit the original destination, credit the original source.
          return {
            ...base, quantity: item.quantity,
            debits: [{ key: pointKey(item.variantId, item.destinationWarehouseId!, item.destinationLocationId!), amount: item.quantity }],
            credits: [{ key: pointKey(item.variantId, item.sourceWarehouseId!, item.sourceLocationId!), amount: item.quantity }],
            sourceWarehouseId: item.destinationWarehouseId ?? undefined,
            sourceLocationId: item.destinationLocationId ?? undefined,
            destinationWarehouseId: item.sourceWarehouseId ?? undefined,
            destinationLocationId: item.sourceLocationId ?? undefined,
          };
        });

        return this.finalizeMovement(tx, tenantId, actorId, {
          type: InventoryMovementType.reversal,
          planned, keys, requestHash, reversesMovementId: movementId,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        });
      }, { maxWait: 5_000, timeout: 20_000 });
    } catch (error) {
      if (idempotencyKey && isUniqueViolation(error)) {
        const existing = await this.prisma.inventoryMovement.findUnique({
          where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
          select: { id: true, requestHash: true },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('Idempotency key was already used with a different payload.', 'INVENTORY_IDEMPOTENCY_KEY_CONFLICT');
          }
          return this.getMovement(tenantId, existing.id);
        }
      }
      throw error;
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null &&
    ((error as { code?: string }).code === 'P2002' ||
      (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'))
  );
}
