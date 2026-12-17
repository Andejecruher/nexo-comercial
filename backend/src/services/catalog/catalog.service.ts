import { randomUUID } from 'node:crypto';
import {
  CatalogItemStatus,
  CatalogOutOfStockBehavior,
  CatalogPriceVisibility,
  InventoryProductKind,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import { AppError } from '../../utils/app-error';
import {
  slugifyCatalogText,
  type CatalogItemListQuery,
  type CatalogVariantInput,
  type CreateCatalogItemInput,
  type PublicCatalogItemsQuery,
  type UpdateCatalogItemInput,
  type UpdateCatalogSettingsInput,
  type UpdateCatalogVariantInput,
} from './catalog.contract';
import {
  CATALOG_IMAGE_MIME_TYPE,
  catalogImageKey,
  type CatalogImageStorage,
} from './catalog-image.storage';
import { processCatalogImage } from './catalog-image.image';
import type { MultipartFilePart } from '../../utils/multipart';

/**
 * Commercial catalog service (Phase 6).
 *
 * Invariants:
 * - Inventory is the single source of stock: this service never writes
 *   InventoryBalance nor stores a second quantity. Availability is derived
 *   by summing balances per variant at read time.
 * - Every query is scoped by the tenantId from the authorized TenantContext
 *   (private) or re-derived from the public slug and re-authorized (public).
 * - Public DTOs are built by explicit allowlist; private DTOs are never
 *   returned by a public route.
 * - A publication is public only while tenant active + catalog active +
 *   `catalog` capability effective (global gate, row and commercial gate) +
 *   item published + variant published + product active.
 * - Prices are exact BigInt minor units; absence is never zero.
 */

export type CatalogAvailability = 'available' | 'out_of_stock' | 'on_request' | 'unavailable';

const notFound = (): AppError =>
  new AppError('Catálogo no disponible', 404, 'CATALOG_NOT_FOUND');
const itemNotFound = (): AppError =>
  new AppError('Publicación no encontrada', 404, 'CATALOG_ITEM_NOT_FOUND');
const conflict = (message: string, code: string) => new AppError(message, 409, code);
const badRequest = (message: string, code = 'CATALOG_VALIDATION_ERROR') =>
  new AppError(message, 400, code);

const itemInclude = {
  product: { select: { id: true, name: true, kind: true, currency: true, isActive: true } },
  category: { select: { id: true, name: true, slug: true } },
  variants: {
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    include: { variant: { select: { id: true, sku: true, attributes: true, isActive: true } } },
  },
  images: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
} satisfies Prisma.CatalogItemInclude;

type ItemRecord = Prisma.CatalogItemGetPayload<{ include: typeof itemInclude }>;

function priceMinorString(value: bigint | null): string | undefined {
  return value === null ? undefined : value.toString();
}

function attributesLabel(attributes: Prisma.JsonValue): string {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return '';
  const parts = Object.entries(attributes as Record<string, unknown>)
    .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
    .map(([key, value]) => `${key}: ${String(value)}`);
  return parts.join(' · ');
}

function availabilityForVariant(input: {
  productKind: InventoryProductKind;
  productActive: boolean;
  variantActive: boolean;
  priceConfigured: boolean;
  priceVisibility: CatalogPriceVisibility;
  totalQuantity: Prisma.Decimal;
}): CatalogAvailability {
  if (!input.productActive || !input.variantActive) return 'unavailable';
  if (input.productKind === InventoryProductKind.physical && input.totalQuantity.lte(0)) {
    return 'out_of_stock';
  }
  if (input.priceVisibility === 'on_request') return 'on_request';
  if (!input.priceConfigured && input.priceVisibility !== 'hidden') return 'on_request';
  return 'available';
}

function aggregateAvailability(states: readonly CatalogAvailability[]): CatalogAvailability {
  if (states.length === 0) return 'unavailable';
  if (states.includes('available')) return 'available';
  if (states.includes('on_request')) return 'on_request';
  if (states.includes('out_of_stock')) return 'out_of_stock';
  return 'unavailable';
}

// ── DTOs ────────────────────────────────────────────────────────────────────

export interface CatalogSettingsDto {
  id: string;
  name: string;
  description?: string;
  publicSlug: string;
  isActive: boolean;
  contactEmail?: string;
  contactPhone?: string;
  whatsappPhone?: string;
  showPrices: boolean;
  outOfStockBehavior: 'show_unavailable' | 'hide';
  sortOrder: number;
  publicPath: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CatalogVariantDto {
  id: string;
  variantId: string;
  sku: string;
  attributes: Record<string, unknown>;
  label: string;
  priceMinor?: string;
  currency: string;
  isPublished: boolean;
  sortOrder: number;
  availability: CatalogAvailability;
  /** Exact total across warehouses. Private view only. */
  totalQuantity: string;
}

export interface CatalogImageDto {
  id: string;
  url: string;
  mimeType: string;
  width: number;
  height: number;
  sortOrder: number;
  isPrimary: boolean;
  isPublished: boolean;
  createdAt: Date;
}

export interface CatalogItemDto {
  id: string;
  catalogId: string;
  productId: string;
  productName: string;
  productKind: InventoryProductKind;
  categoryId?: string;
  categoryName?: string;
  categorySlug?: string;
  slug: string;
  title: string;
  description?: string;
  status: CatalogItemStatus;
  priceVisibility: CatalogPriceVisibility;
  isFeatured: boolean;
  sortOrder: number;
  publishedAt?: Date;
  archivedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  availability: CatalogAvailability;
  variants: CatalogVariantDto[];
  images: CatalogImageDto[];
  minPriceMinor?: string;
  maxPriceMinor?: string;
  currency: string;
}

export interface InventoryProductOptionDto {
  id: string;
  name: string;
  kind: InventoryProductKind;
  currency: string;
  isActive: boolean;
  categoryId?: string;
  categoryName?: string;
  variants: Array<{
    id: string;
    sku: string;
    attributes: Record<string, unknown>;
    label: string;
    isDefault: boolean;
    isActive: boolean;
    totalQuantity: string;
    availability: CatalogAvailability;
  }>;
}

export interface PublicCatalogDto {
  slug: string;
  name: string;
  description?: string;
  branding: { primaryColor: string; secondaryColor: string; logoUrl?: string };
  contact: { email?: string; phone?: string; whatsappPhone?: string };
  showPrices: boolean;
  outOfStockBehavior: 'show_unavailable' | 'hide';
  currency: string;
  categories: Array<{ name: string; slug: string; count: number }>;
  updatedAt: Date;
}

export interface PublicVariantDto {
  label: string;
  attributes: Record<string, unknown>;
  priceMinor?: string;
  currency?: string;
  availability: CatalogAvailability;
}

export interface PublicCatalogItemDto {
  slug: string;
  title: string;
  description?: string;
  kind: InventoryProductKind;
  category?: { name: string; slug: string };
  priceMinor?: string;
  currency?: string;
  priceVisibility: CatalogPriceVisibility;
  availability: CatalogAvailability;
  isFeatured: boolean;
  images: Array<{ url: string; alt: string; isPrimary: boolean }>;
  variants: PublicVariantDto[];
}

export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: CatalogImageStorage,
    private readonly capabilities?: TenantCapabilityService,
  ) {}

  // ── Private: settings ──────────────────────────────────────────────────

  private settingsDto(row: {
    id: string;
    name: string;
    description: string | null;
    publicSlug: string;
    isActive: boolean;
    contactEmail: string | null;
    contactPhone: string | null;
    whatsappPhone: string | null;
    showPrices: boolean;
    outOfStockBehavior: CatalogOutOfStockBehavior;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  }): CatalogSettingsDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      publicSlug: row.publicSlug,
      isActive: row.isActive,
      contactEmail: row.contactEmail ?? undefined,
      contactPhone: row.contactPhone ?? undefined,
      whatsappPhone: row.whatsappPhone ?? undefined,
      showPrices: row.showPrices,
      outOfStockBehavior: row.outOfStockBehavior,
      sortOrder: row.sortOrder,
      publicPath: `/catalogo/${row.publicSlug}`,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async getSettings(tenantId: string): Promise<CatalogSettingsDto | undefined> {
    const row = await this.prisma.commercialCatalog.findUnique({ where: { tenantId } });
    return row ? this.settingsDto(row) : undefined;
  }

  async saveSettings(
    tenantId: string,
    input: UpdateCatalogSettingsInput,
  ): Promise<CatalogSettingsDto> {
    if (input.publicSlug !== undefined) {
      const taken = await this.prisma.commercialCatalog.findUnique({
        where: { publicSlug: input.publicSlug },
        select: { tenantId: true },
      });
      if (taken && taken.tenantId !== tenantId) {
        throw conflict('El slug público ya está en uso.', 'CATALOG_SLUG_TAKEN');
      }
    }
    const data = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.publicSlug !== undefined ? { publicSlug: input.publicSlug } : {}),
      ...(input.contactEmail !== undefined ? { contactEmail: input.contactEmail } : {}),
      ...(input.contactPhone !== undefined ? { contactPhone: input.contactPhone } : {}),
      ...(input.whatsappPhone !== undefined ? { whatsappPhone: input.whatsappPhone } : {}),
      ...(input.showPrices !== undefined ? { showPrices: input.showPrices } : {}),
      ...(input.outOfStockBehavior !== undefined
        ? { outOfStockBehavior: input.outOfStockBehavior }
        : {}),
    };
    const row = await this.prisma.commercialCatalog.upsert({
      where: { tenantId },
      update: data,
      create: {
        tenantId,
        name: input.name ?? 'Catálogo comercial',
        publicSlug: input.publicSlug ?? `catalogo-${tenantId.slice(0, 8)}`,
        description: input.description ?? null,
        contactEmail: input.contactEmail ?? null,
        contactPhone: input.contactPhone ?? null,
        whatsappPhone: input.whatsappPhone ?? null,
        showPrices: input.showPrices ?? true,
        outOfStockBehavior: input.outOfStockBehavior ?? 'show_unavailable',
        ...data,
      },
    });
    return this.settingsDto(row);
  }

  async setCatalogActive(tenantId: string, active: boolean): Promise<CatalogSettingsDto> {
    const row = await this.prisma.commercialCatalog.findUnique({ where: { tenantId } });
    if (!row) throw badRequest('Configurá el catálogo antes de activarlo.', 'CATALOG_NOT_CONFIGURED');
    const updated = await this.prisma.commercialCatalog.update({
      where: { tenantId },
      data: { isActive: active },
    });
    return this.settingsDto(updated);
  }

  async dashboard(tenantId: string) {
    const [catalog, grouped, totalImages] = await Promise.all([
      this.prisma.commercialCatalog.findUnique({ where: { tenantId } }),
      this.prisma.catalogItem.groupBy({
        by: ['status'],
        where: { tenantId },
        _count: { _all: true },
      }),
      this.prisma.catalogImage.count({ where: { tenantId } }),
    ]);
    const counts: Record<string, number> = { draft: 0, published: 0, unpublished: 0, archived: 0 };
    for (const row of grouped) counts[row.status] = row._count._all;
    return {
      catalog: catalog ? this.settingsDto(catalog) : undefined,
      counts,
      totalItems: Object.values(counts).reduce((sum, value) => sum + value, 0),
      totalImages,
    };
  }

  // ── Private: inventory selection ───────────────────────────────────────

  private async stockByVariant(
    tenantId: string,
    variantIds: readonly string[],
  ): Promise<Map<string, Prisma.Decimal>> {
    if (variantIds.length === 0) return new Map();
    const grouped = await this.prisma.inventoryBalance.groupBy({
      by: ['variantId'],
      where: { tenantId, variantId: { in: [...variantIds] } },
      _sum: { quantity: true },
    });
    return new Map(grouped.map((row) => [row.variantId, row._sum.quantity ?? new Prisma.Decimal(0)]));
  }

  async listInventoryProducts(
    tenantId: string,
    query: { search?: string; limit?: number } = {},
  ): Promise<InventoryProductOptionDto[]> {
    const products = await this.prisma.product.findMany({
      where: {
        tenantId,
        ...(query.search
          ? {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { variants: { some: { sku: { contains: query.search, mode: 'insensitive' } } } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: Math.min(query.limit ?? 100, 200),
      include: {
        category: { select: { id: true, name: true } },
        variants: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] },
      },
    });
    const stock = await this.stockByVariant(
      tenantId,
      products.flatMap((product) => product.variants.map((variant) => variant.id)),
    );
    return products.map((product) => ({
      id: product.id,
      name: product.name,
      kind: product.kind,
      currency: product.currency,
      isActive: product.isActive,
      categoryId: product.category?.id,
      categoryName: product.category?.name,
      variants: product.variants.map((variant) => {
        const total = stock.get(variant.id) ?? new Prisma.Decimal(0);
        return {
          id: variant.id,
          sku: variant.sku,
          attributes: variant.attributes as Record<string, unknown>,
          label: attributesLabel(variant.attributes) || variant.sku,
          isDefault: variant.isDefault,
          isActive: variant.isActive,
          totalQuantity: total.toString(),
          availability:
            product.kind === InventoryProductKind.service
              ? variant.isActive
                ? 'available'
                : 'unavailable'
              : variant.isActive && total.gt(0)
                ? 'available'
                : 'out_of_stock',
        } satisfies InventoryProductOptionDto['variants'][number];
      }),
    }));
  }

  async listInventoryCategories(tenantId: string) {
    const rows = await this.prisma.productCategory.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      isActive: row.isActive,
      productCount: row._count.products,
    }));
  }

  // ── Private: items ─────────────────────────────────────────────────────

  private async requireSettings(tenantId: string) {
    const catalog = await this.prisma.commercialCatalog.findUnique({ where: { tenantId } });
    if (!catalog) throw badRequest('Configurá el catálogo primero.', 'CATALOG_NOT_CONFIGURED');
    return catalog;
  }

  private async uniqueItemSlug(
    catalogId: string,
    base: string,
    exceptItemId?: string,
  ): Promise<string> {
    const root = slugifyCatalogText(base) || 'producto';
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = attempt === 0 ? root : `${root}-${attempt + 1}`;
      const existing = await this.prisma.catalogItem.findUnique({
        where: { catalogId_slug: { catalogId, slug: candidate } },
        select: { id: true },
      });
      if (!existing || existing.id === exceptItemId) return candidate;
    }
    return `${root}-${randomUUID().slice(0, 8)}`;
  }

  private async toItemDto(record: ItemRecord): Promise<CatalogItemDto> {
    const stock = await this.stockByVariant(
      record.tenantId,
      record.variants.map((variant) => variant.variantId),
    );
    const variants = record.variants.map((row) => {
      const total = stock.get(row.variantId) ?? new Prisma.Decimal(0);
      const availability = availabilityForVariant({
        productKind: record.product.kind,
        productActive: record.product.isActive,
        variantActive: row.variant.isActive && row.isPublished,
        priceConfigured: row.priceMinor !== null,
        priceVisibility: record.priceVisibility,
        totalQuantity: total,
      });
      return {
        id: row.id,
        variantId: row.variantId,
        sku: row.variant.sku,
        attributes: row.variant.attributes as Record<string, unknown>,
        label: attributesLabel(row.variant.attributes) || row.variant.sku,
        priceMinor: priceMinorString(row.priceMinor),
        currency: row.currency,
        isPublished: row.isPublished,
        sortOrder: row.sortOrder,
        availability,
        totalQuantity: total.toString(),
      } satisfies CatalogVariantDto;
    });
    const prices = variants
      .filter((variant) => variant.isPublished && variant.priceMinor !== undefined)
      .map((variant) => BigInt(variant.priceMinor as string));
    return {
      id: record.id,
      catalogId: record.catalogId,
      productId: record.productId,
      productName: record.product.name,
      productKind: record.product.kind,
      categoryId: record.category?.id,
      categoryName: record.category?.name,
      categorySlug: record.category?.slug,
      slug: record.slug,
      title: record.title,
      description: record.description ?? undefined,
      status: record.status,
      priceVisibility: record.priceVisibility,
      isFeatured: record.isFeatured,
      sortOrder: record.sortOrder,
      publishedAt: record.publishedAt ?? undefined,
      archivedAt: record.archivedAt ?? undefined,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      availability: aggregateAvailability(variants.map((variant) => variant.availability)),
      variants,
      images: record.images.map((image) => ({
        id: image.id,
        url: this.publicImageUrl(image.id),
        mimeType: image.mimeType,
        width: image.width,
        height: image.height,
        sortOrder: image.sortOrder,
        isPrimary: image.isPrimary,
        isPublished: image.isPublished,
        createdAt: image.createdAt,
      })),
      minPriceMinor:
        prices.length > 0 ? prices.reduce((a, b) => (a < b ? a : b)).toString() : undefined,
      maxPriceMinor:
        prices.length > 0 ? prices.reduce((a, b) => (a > b ? a : b)).toString() : undefined,
      currency: record.product.currency,
    };
  }

  async listItems(tenantId: string, query: CatalogItemListQuery) {
    const catalog = await this.requireSettings(tenantId);
    const where: Prisma.CatalogItemWhereInput = {
      tenantId,
      catalogId: catalog.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.featured !== undefined ? { isFeatured: query.featured } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { product: { name: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.catalogItem.findMany({
        where,
        include: itemInclude,
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.catalogItem.count({ where }),
    ]);
    return {
      items: await Promise.all(rows.map((row) => this.toItemDto(row))),
      meta: {
        nextCursor: undefined,
        prevCursor: undefined,
        hasNextPage: query.page * query.limit < total,
        count: rows.length,
        page: query.page,
        total,
      },
    };
  }

  async getItem(tenantId: string, itemId: string): Promise<CatalogItemDto> {
    const record = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      include: itemInclude,
    });
    if (!record) throw itemNotFound();
    return this.toItemDto(record);
  }

  /** What the item would look like publicly, without changing its state. */
  async previewItem(tenantId: string, itemId: string): Promise<PublicCatalogItemDto> {
    const record = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      include: itemInclude,
    });
    if (!record) throw itemNotFound();
    const stock = await this.stockByVariant(
      tenantId,
      record.variants.map((variant) => variant.variantId),
    );
    return this.publicItemDto(record, stock);
  }

  async createItem(
    tenantId: string,
    actorId: string,
    input: CreateCatalogItemInput,
  ): Promise<CatalogItemDto> {
    const catalog = await this.requireSettings(tenantId);
    const product = await this.prisma.product.findFirst({
      where: { tenantId, id: input.productId },
      include: { variants: true },
    });
    if (!product) throw itemNotFound();
    if (input.categoryId) {
      const category = await this.prisma.productCategory.findFirst({
        where: { tenantId, id: input.categoryId },
        select: { id: true },
      });
      if (!category) throw badRequest('Categoría no encontrada.', 'CATALOG_CATEGORY_NOT_FOUND');
    }
    const existing = await this.prisma.catalogItem.findUnique({
      where: { catalogId_productId: { catalogId: catalog.id, productId: product.id } },
      select: { id: true },
    });
    if (existing) {
      throw conflict(
        'El producto ya tiene una publicación en este catálogo.',
        'CATALOG_ITEM_ALREADY_EXISTS',
      );
    }

    const requested = input.variantIds ?? [];
    const allowed = new Map(product.variants.map((variant) => [variant.id, variant]));
    for (const variantId of requested) {
      if (!allowed.has(variantId)) {
        throw badRequest('La variante no pertenece al producto.', 'CATALOG_VARIANT_MISMATCH');
      }
    }
    const selected =
      requested.length > 0
        ? requested.map((id) => allowed.get(id)!)
        : [product.variants.find((variant) => variant.isDefault) ?? product.variants[0]].filter(
            (variant): variant is NonNullable<typeof variant> => variant !== undefined,
          );

    const slug = await this.uniqueItemSlug(catalog.id, input.title);
    const created = await this.prisma.$transaction(async (tx) => {
      const item = await tx.catalogItem.create({
        data: {
          tenantId,
          catalogId: catalog.id,
          productId: product.id,
          categoryId: input.categoryId ?? product.categoryId ?? null,
          slug,
          title: input.title,
          description: input.description ?? null,
          priceVisibility: input.priceVisibility ?? 'visible',
          isFeatured: input.isFeatured ?? false,
          sortOrder: input.sortOrder ?? 0,
          createdBy: actorId,
          updatedBy: actorId,
          variants: {
            create: selected.map((variant, index) => ({
              variantId: variant.id,
              currency: product.currency,
              sortOrder: index,
            })),
          },
        },
        include: itemInclude,
      });
      return item;
    });
    return this.toItemDto(created);
  }

  async updateItem(
    tenantId: string,
    actorId: string,
    itemId: string,
    input: UpdateCatalogItemInput,
  ): Promise<CatalogItemDto> {
    const item = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      select: { id: true, status: true, catalogId: true },
    });
    if (!item) throw itemNotFound();
    if (item.status === 'archived') {
      throw conflict('Una publicación archivada no se puede editar.', 'CATALOG_ITEM_ARCHIVED');
    }
    if (input.categoryId !== undefined && input.categoryId !== null) {
      const category = await this.prisma.productCategory.findFirst({
        where: { tenantId, id: input.categoryId },
        select: { id: true },
      });
      if (!category) throw badRequest('Categoría no encontrada.', 'CATALOG_CATEGORY_NOT_FOUND');
    }
    const updated = await this.prisma.catalogItem.update({
      where: { tenantId_id: { tenantId, id: itemId } },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.priceVisibility !== undefined
          ? { priceVisibility: input.priceVisibility }
          : {}),
        ...(input.isFeatured !== undefined ? { isFeatured: input.isFeatured } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        updatedBy: actorId,
      },
      include: itemInclude,
    });
    return this.toItemDto(updated);
  }

  async setItemVariants(
    tenantId: string,
    actorId: string,
    itemId: string,
    variants: readonly CatalogVariantInput[],
  ): Promise<CatalogItemDto> {
    const item = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      select: { id: true, productId: true, status: true, product: { select: { currency: true } } },
    });
    if (!item) throw itemNotFound();
    if (item.status === 'archived') {
      throw conflict('Una publicación archivada no se puede editar.', 'CATALOG_ITEM_ARCHIVED');
    }
    const allowed = await this.prisma.productVariant.findMany({
      where: { tenantId, productId: item.productId, id: { in: variants.map((v) => v.variantId) } },
      select: { id: true },
    });
    if (allowed.length !== new Set(variants.map((v) => v.variantId)).size) {
      throw badRequest('Alguna variante no pertenece al producto.', 'CATALOG_VARIANT_MISMATCH');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.catalogItemVariant.deleteMany({ where: { tenantId, catalogItemId: itemId } });
      for (const [index, variant] of variants.entries()) {
        await tx.catalogItemVariant.create({
          data: {
            tenantId,
            catalogItemId: itemId,
            variantId: variant.variantId,
            priceMinor: variant.priceMinor ?? null,
            currency: item.product.currency,
            isPublished: variant.isPublished ?? true,
            sortOrder: variant.sortOrder ?? index,
          },
        });
      }
      await tx.catalogItem.update({
        where: { tenantId_id: { tenantId, id: itemId } },
        data: { updatedBy: actorId },
      });
    });
    return this.getItem(tenantId, itemId);
  }

  async updateItemVariant(
    tenantId: string,
    actorId: string,
    itemId: string,
    variantRowId: string,
    input: UpdateCatalogVariantInput,
  ): Promise<CatalogItemDto> {
    const row = await this.prisma.catalogItemVariant.findFirst({
      where: {
        tenantId,
        id: variantRowId,
        catalogItemId: itemId,
        catalogItem: { status: { not: 'archived' } },
      },
      select: { id: true },
    });
    if (!row) throw itemNotFound();
    await this.prisma.catalogItemVariant.update({
      where: { tenantId_id: { tenantId, id: variantRowId } },
      data: {
        ...(input.priceMinor !== undefined ? { priceMinor: input.priceMinor } : {}),
        ...(input.isPublished !== undefined ? { isPublished: input.isPublished } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      },
    });
    await this.prisma.catalogItem.update({
      where: { tenantId_id: { tenantId, id: itemId } },
      data: { updatedBy: actorId },
    });
    return this.getItem(tenantId, itemId);
  }

  private async transitionItem(
    tenantId: string,
    actorId: string,
    itemId: string,
    action: 'publish' | 'unpublish' | 'archive',
  ): Promise<CatalogItemDto> {
    const item = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      select: {
        id: true,
        status: true,
        catalogId: true,
        _count: { select: { variants: true } },
      },
    });
    if (!item) throw itemNotFound();
    if (action === 'archive') {
      if (item.status === 'archived') return this.getItem(tenantId, itemId);
      await this.prisma.$transaction([
        this.prisma.catalogItem.update({
          where: { tenantId_id: { tenantId, id: itemId } },
          data: { status: 'archived', archivedAt: new Date(), updatedBy: actorId },
        }),
        this.prisma.catalogImage.updateMany({
          where: { tenantId, catalogItemId: itemId },
          data: { isPublished: false, isPrimary: false },
        }),
      ]);
      return this.getItem(tenantId, itemId);
    }
    if (action === 'publish') {
      if (item.status === 'archived') {
        throw conflict('Una publicación archivada no se puede publicar.', 'CATALOG_ITEM_ARCHIVED');
      }
      const publishedVariants = await this.prisma.catalogItemVariant.count({
        where: { tenantId, catalogItemId: itemId, isPublished: true },
      });
      if (publishedVariants === 0) {
        throw conflict(
          'Configurá al menos una variante publicable antes de publicar.',
          'CATALOG_ITEM_WITHOUT_VARIANTS',
        );
      }
      await this.prisma.$transaction([
        this.prisma.catalogItem.update({
          where: { tenantId_id: { tenantId, id: itemId } },
          data: { status: 'published', publishedAt: new Date(), archivedAt: null, updatedBy: actorId },
        }),
        this.prisma.catalogImage.updateMany({
          where: { tenantId, catalogItemId: itemId },
          data: { isPublished: true },
        }),
      ]);
      return this.getItem(tenantId, itemId);
    }
    await this.prisma.$transaction([
      this.prisma.catalogItem.update({
        where: { tenantId_id: { tenantId, id: itemId } },
        data: { status: 'unpublished', updatedBy: actorId },
      }),
      this.prisma.catalogImage.updateMany({
        where: { tenantId, catalogItemId: itemId },
        data: { isPublished: false, isPrimary: false },
      }),
    ]);
    return this.getItem(tenantId, itemId);
  }

  publishItem(tenantId: string, actorId: string, itemId: string) {
    return this.transitionItem(tenantId, actorId, itemId, 'publish');
  }
  unpublishItem(tenantId: string, actorId: string, itemId: string) {
    return this.transitionItem(tenantId, actorId, itemId, 'unpublish');
  }
  archiveItem(tenantId: string, actorId: string, itemId: string) {
    return this.transitionItem(tenantId, actorId, itemId, 'archive');
  }

  // ── Private: images ───────────────────────────────────────────────────

  async addImage(
    tenantId: string,
    itemId: string,
    file: MultipartFilePart,
  ): Promise<CatalogImageDto> {
    const item = await this.prisma.catalogItem.findFirst({
      where: { tenantId, id: itemId },
      select: { id: true, status: true },
    });
    if (!item) throw itemNotFound();
    if (item.status === 'archived') {
      throw conflict('Una publicación archivada no admite imágenes.', 'CATALOG_ITEM_ARCHIVED');
    }
    const processed = await processCatalogImage(file);
    const key = catalogImageKey(tenantId, itemId, randomUUID());
    try {
      await this.storage.put(key, processed.contents);
    } catch {
      await this.storage.delete(key).catch(() => undefined);
      throw new AppError('No se pudo almacenar la imagen.', 500, 'CATALOG_IMAGE_STORAGE_FAILED');
    }
    try {
      const last = await this.prisma.catalogImage.findFirst({
        where: { tenantId, catalogItemId: itemId },
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true },
      });
      const hasPrimary = await this.prisma.catalogImage.count({
        where: { tenantId, catalogItemId: itemId, isPrimary: true },
      });
      const created = await this.prisma.catalogImage.create({
        data: {
          tenantId,
          catalogItemId: itemId,
          storageKey: key,
          mimeType: CATALOG_IMAGE_MIME_TYPE,
          width: processed.width,
          height: processed.height,
          sortOrder: (last?.sortOrder ?? -1) + 1,
          isPrimary: hasPrimary === 0,
          isPublished: item.status === 'published',
        },
      });
      return this.imageDto(created);
    } catch (error) {
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  private imageDto(row: {
    id: string;
    storageKey: string;
    mimeType: string;
    width: number;
    height: number;
    sortOrder: number;
    isPrimary: boolean;
    isPublished: boolean;
    createdAt: Date;
  }): CatalogImageDto {
    return {
      id: row.id,
      url: this.publicImageUrl(row.id),
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      sortOrder: row.sortOrder,
      isPrimary: row.isPrimary,
      isPublished: row.isPublished,
      createdAt: row.createdAt,
    };
  }

  async updateImage(
    tenantId: string,
    itemId: string,
    imageId: string,
    input: { sortOrder?: number; isPrimary?: boolean; isPublished?: boolean },
  ): Promise<CatalogImageDto> {
    const image = await this.prisma.catalogImage.findFirst({
      where: {
        tenantId,
        id: imageId,
        catalogItemId: itemId,
        catalogItem: { status: { not: 'archived' } },
      },
    });
    if (!image) throw itemNotFound();
    if (input.isPrimary && !image.isPublished) {
      throw conflict(
        'Publicá la imagen antes de marcarla como principal.',
        'CATALOG_IMAGE_NOT_PUBLISHED',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.isPrimary === true) {
        await tx.catalogImage.updateMany({
          where: { tenantId, catalogItemId: itemId, isPrimary: true, id: { not: imageId } },
          data: { isPrimary: false },
        });
      }
      if (input.sortOrder !== undefined) {
        const rows = await tx.catalogImage.findMany({
          where: { tenantId, catalogItemId: itemId },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          select: { id: true },
        });
        const ids = rows.map((row) => row.id).filter((id) => id !== imageId);
        const target = Math.min(Math.max(input.sortOrder, 0), ids.length);
        ids.splice(target, 0, imageId);
        // Two-phase reorder avoids the (item, sort_order) unique collision.
        for (const [index, id] of ids.entries()) {
          await tx.catalogImage.update({
            where: { tenantId_id: { tenantId, id } },
            data: { sortOrder: -(index + 1) },
          });
        }
        for (const [index, id] of ids.entries()) {
          await tx.catalogImage.update({
            where: { tenantId_id: { tenantId, id } },
            data: { sortOrder: index },
          });
        }
      }
      return tx.catalogImage.update({
        where: { tenantId_id: { tenantId, id: imageId } },
        data: {
          ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
          ...(input.isPublished !== undefined ? { isPublished: input.isPublished } : {}),
        },
      });
    });
    return this.imageDto(updated);
  }

  async deleteImage(tenantId: string, itemId: string, imageId: string): Promise<void> {
    const image = await this.prisma.catalogImage.findFirst({
      where: { tenantId, id: imageId, catalogItemId: itemId },
      select: { id: true, storageKey: true },
    });
    if (!image) throw itemNotFound();
    await this.prisma.catalogImage.delete({ where: { tenantId_id: { tenantId, id: imageId } } });
    await this.storage.delete(image.storageKey).catch(() => undefined);
    if (image.storageKey) {
      const remaining = await this.prisma.catalogImage.findFirst({
        where: { tenantId, catalogItemId: itemId },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, isPrimary: true },
      });
      if (remaining && !remaining.isPrimary) {
        await this.prisma.catalogImage.update({
          where: { tenantId_id: { tenantId, id: remaining.id } },
          data: { isPrimary: true },
        });
      }
    }
  }

  // ── Public ────────────────────────────────────────────────────────────

  /**
   * Resolves a public slug into a catalog only when every visibility
   * condition holds. Any failure is the same generic 404 (no tenant
   * enumeration, no suspended-tenant detail).
   */
  private async resolvePublicCatalog(publicSlug: string) {
    const catalog = await this.prisma.commercialCatalog.findUnique({
      where: { publicSlug },
      include: {
        tenant: {
          select: {
            id: true,
            slug: true,
            status: true,
            branding: {
              select: { primaryColor: true, secondaryColor: true, logoStorageKey: true },
            },
          },
        },
      },
    });
    if (!catalog || !catalog.isActive || catalog.tenant.status !== 'active') throw notFound();
    // Fail closed: without the capability resolver nothing is public.
    if (
      !this.capabilities ||
      !(await this.capabilities.isEnabledForTenant(catalog.tenantId, TENANT_CAPABILITY.catalog))
    ) {
      throw notFound();
    }
    return catalog;
  }

  /**
   * Opaque public URL: only the random image id is exposed, never the tenant,
   * item, product or storage key. The route resolves it against the database
   * and re-checks publication before serving any byte.
   */
  private publicImageUrl(imageId: string): string {
    const base = (
      process.env.TENANT_LOGO_PUBLIC_ORIGIN ?? `http://localhost:${process.env.PORT ?? 8000}`
    ).replace(/\/+$/, '');
    return `${base}/api/v1/public/catalog-images/${imageId}.webp`;
  }

  async getPublicCatalog(publicSlug: string): Promise<PublicCatalogDto> {
    const catalog = await this.resolvePublicCatalog(publicSlug);
    const [items, tenant] = await Promise.all([
      this.prisma.catalogItem.findMany({
        where: { tenantId: catalog.tenantId, catalogId: catalog.id, status: 'published' },
        select: { categoryId: true, category: { select: { name: true, slug: true } } },
      }),
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: catalog.tenantId },
        select: {
          currency: true,
          branding: {
            select: { primaryColor: true, secondaryColor: true, logoStorageKey: true },
          },
        },
      }),
    ]);
    const categories = new Map<string, { name: string; slug: string; count: number }>();
    for (const item of items) {
      if (!item.category) continue;
      const entry = categories.get(item.category.slug) ?? {
        name: item.category.name,
        slug: item.category.slug,
        count: 0,
      };
      entry.count += 1;
      categories.set(item.category.slug, entry);
    }
    return {
      slug: catalog.publicSlug,
      name: catalog.name,
      description: catalog.description ?? undefined,
      branding: {
        primaryColor: tenant.branding?.primaryColor ?? '#2563EB',
        secondaryColor: tenant.branding?.secondaryColor ?? '#0F172A',
        logoUrl: tenant.branding?.logoStorageKey
          ? this.logoUrl(tenant.branding.logoStorageKey)
          : undefined,
      },
      contact: {
        email: catalog.contactEmail ?? undefined,
        phone: catalog.contactPhone ?? undefined,
        whatsappPhone: catalog.whatsappPhone ?? undefined,
      },
      showPrices: catalog.showPrices,
      outOfStockBehavior: catalog.outOfStockBehavior,
      currency: tenant.currency,
      categories: [...categories.values()].sort((a, b) => a.name.localeCompare(b.name)),
      updatedAt: catalog.updatedAt,
    };
  }

  private logoUrl(key: string): string {
    const base = process.env.TENANT_LOGO_PUBLIC_ORIGIN ?? `http://localhost:${process.env.PORT ?? 8000}`;
    return `${base.replace(/\/+$/, '')}/api/v1/public/tenant-logos/${key}`;
  }

  private publicItemDto(
    record: ItemRecord,
    stock: Map<string, Prisma.Decimal>,
    showPrices = true,
  ): PublicCatalogItemDto {
    const variants = record.variants
      .filter((row) => row.isPublished && row.variant.isActive)
      .map((row, index, rows) => {
        const total = stock.get(row.variantId) ?? new Prisma.Decimal(0);
        const availability = availabilityForVariant({
          productKind: record.product.kind,
          productActive: record.product.isActive,
          variantActive: row.variant.isActive,
          priceConfigured: row.priceMinor !== null,
          priceVisibility: record.priceVisibility,
          totalQuantity: total,
        });
        const showPrice =
          showPrices && record.priceVisibility === 'visible' && row.priceMinor !== null;
        return {
          // The inventory SKU and ids stay private: only a human label and
          // public attributes are exposed.
          label:
            attributesLabel(row.variant.attributes) ||
            (rows.length > 1 ? `Presentación ${index + 1}` : 'Presentación única'),
          attributes: row.variant.attributes as Record<string, unknown>,
          priceMinor: showPrice ? row.priceMinor!.toString() : undefined,
          currency: showPrice ? row.currency : undefined,
          availability,
        } satisfies PublicVariantDto;
      });
    const prices = variants
      .filter((variant) => variant.priceMinor !== undefined)
      .map((variant) => BigInt(variant.priceMinor as string));
    const primary = record.images.find((image) => image.isPrimary) ?? record.images[0];
    return {
      slug: record.slug,
      title: record.title,
      description: record.description ?? undefined,
      kind: record.product.kind,
      category:
        record.category !== null
          ? { name: record.category.name, slug: record.category.slug }
          : undefined,
      priceMinor:
        showPrices && prices.length > 0
          ? prices.reduce((a, b) => (a < b ? a : b)).toString()
          : undefined,
      currency: showPrices && prices.length > 0 ? record.product.currency : undefined,
      priceVisibility: record.priceVisibility,
      availability: aggregateAvailability(variants.map((variant) => variant.availability)),
      isFeatured: record.isFeatured,
      images: record.images
        .filter((image) => image.isPublished)
        .map((image) => ({
          url: this.publicImageUrl(image.id),
          alt: `${record.title}${image.id === primary?.id ? '' : ' (imagen)'}`,
          isPrimary: image.id === primary?.id,
        })),
      variants,
    };
  }

  async listPublicItems(
    publicSlug: string,
    query: PublicCatalogItemsQuery,
  ): Promise<{ items: PublicCatalogItemDto[]; meta: { page: number; limit: number; total: number; hasNextPage: boolean } }> {
    const catalog = await this.resolvePublicCatalog(publicSlug);
    let categoryId: string | undefined;
    if (query.category) {
      const category = await this.prisma.productCategory.findUnique({
        where: { tenantId_slug: { tenantId: catalog.tenantId, slug: query.category } },
        select: { id: true },
      });
      if (!category) return { items: [], meta: { page: query.page, limit: query.limit, total: 0, hasNextPage: false } };
      categoryId = category.id;
    }
    const rows = await this.prisma.catalogItem.findMany({
      where: {
        tenantId: catalog.tenantId,
        catalogId: catalog.id,
        status: 'published',
        ...(categoryId ? { categoryId } : {}),
        ...(query.search
          ? {
              OR: [
                { title: { contains: query.search, mode: 'insensitive' } },
                { description: { contains: query.search, mode: 'insensitive' } },
                { product: { name: { contains: query.search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      include: itemInclude,
      orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'desc' }],
      take: 500,
    });
    const stock = await this.stockByVariant(
      catalog.tenantId,
      rows.flatMap((row) => row.variants.map((variant) => variant.variantId)),
    );
    const filtered = rows
      .map((row) => this.publicItemDto(row, stock, catalog.showPrices))
      .filter((item) => item.availability !== 'unavailable')
      .filter(
        (item) =>
          !(catalog.outOfStockBehavior === 'hide' && item.availability === 'out_of_stock'),
      );
    const start = (query.page - 1) * query.limit;
    const items = filtered.slice(start, start + query.limit);
    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total: filtered.length,
        hasNextPage: start + items.length < filtered.length,
      },
    };
  }

  async getPublicItem(publicSlug: string, productSlug: string): Promise<PublicCatalogItemDto> {
    const catalog = await this.resolvePublicCatalog(publicSlug);
    const row = await this.prisma.catalogItem.findUnique({
      where: { catalogId_slug: { catalogId: catalog.id, slug: productSlug } },
      include: itemInclude,
    });
    if (!row || row.status !== 'published' || !row.product.isActive) throw notFound();
    const stock = await this.stockByVariant(
      catalog.tenantId,
      row.variants.map((variant) => variant.variantId),
    );
    const dto = this.publicItemDto(row, stock, catalog.showPrices);
    if (
      dto.availability === 'unavailable' ||
      (catalog.outOfStockBehavior === 'hide' && dto.availability === 'out_of_stock')
    ) {
      throw notFound();
    }
    return dto;
  }

  /** Public binary access: re-checks publication on every request. */
  async readPublicImage(imageId: string): Promise<Buffer | undefined> {
    const image = await this.prisma.catalogImage.findUnique({
      where: { id: imageId },
      include: {
        catalogItem: {
          include: { catalog: { include: { tenant: { select: { status: true } } } } },
        },
      },
    });
    if (
      !image ||
      !image.isPublished ||
      image.catalogItem.status !== 'published' ||
      !image.catalogItem.catalog.isActive ||
      image.catalogItem.catalog.tenant.status !== 'active'
    ) {
      return undefined;
    }
    if (
      !this.capabilities ||
      !(await this.capabilities.isEnabledForTenant(
        image.catalogItem.tenantId,
        TENANT_CAPABILITY.catalog,
      ))
    ) {
      return undefined;
    }
    return this.storage.read(image.storageKey);
  }
}
