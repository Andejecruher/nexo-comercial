import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { requireTenantId } from '../database/tenant-context';

export interface CatalogSearchParams {
  query: string;
  category?: string;
  maxPrice?: number;
  onlyInStock?: boolean;
  limit?: number;
}

export interface CatalogSearchItem {
  id: string;
  sku: string;
  name: string;
  category: string;
  price: Prisma.Decimal;
  promoPrice: Prisma.Decimal | null;
  inStock: boolean;
  shortDescription: string;
  currency: string;
}

export interface CatalogSearchResult {
  items: CatalogSearchItem[];
  totalMatches: number;
}

/**
 * Repositorio del catálogo comercial. El aislamiento multi-tenant es explícito:
 * toda lectura filtra por `tenantId: requireTenantId()`.
 */
export class CatalogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async searchActive(params: CatalogSearchParams): Promise<CatalogSearchResult> {
    const tenantId = requireTenantId();
    const query = params.query.trim();
    const limit = params.limit ?? 5;

    const search = { contains: query, mode: 'insensitive' as const };
    const where: Prisma.CatalogItemWhereInput = {
      tenantId,
      isActive: true,
      ...(params.onlyInStock === true ? { inStock: true } : {}),
      ...(params.category !== undefined ? { category: params.category } : {}),
      AND: [
        // El precio efectivo es promoPrice ?? price: se acepta si el precio
        // promocional (cuando existe) no excede el tope, o si no hay promo y
        // el precio base no lo excede.
        ...(params.maxPrice !== undefined
          ? [
              {
                OR: [
                  { promoPrice: { lte: params.maxPrice } },
                  { promoPrice: null, price: { lte: params.maxPrice } },
                ],
              },
            ]
          : []),
        {
          OR: [
            { sku: search },
            { name: search },
            { category: search },
            { shortDescription: search },
          ],
        },
      ],
    };

    const [items, totalMatches] = await Promise.all([
      this.prisma.catalogItem.findMany({
        where,
        take: limit,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          sku: true,
          name: true,
          category: true,
          price: true,
          promoPrice: true,
          inStock: true,
          shortDescription: true,
          currency: true,
        },
      }),
      this.prisma.catalogItem.count({ where }),
    ]);

    return { items, totalMatches };
  }

  async findByIds(ids: string[]): Promise<Array<{ id: string; sku: string; name: string }>> {
    const tenantId = requireTenantId();
    if (ids.length === 0) return [];
    return this.prisma.catalogItem.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, sku: true, name: true },
    });
  }
}
