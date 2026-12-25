/**
 * SearchCatalogTool — internal AI tool (Fase 3).
 *
 * Busca productos/servicios activos del catálogo comercial para consultar
 * precios, descripciones, promociones o disponibilidad. El tenant se resuelve
 * del contexto de sesión del servidor.
 *
 * Contrato: execute(input: unknown, context?): Promise<unknown>
 * No lanza — devuelve error estructurado { error } o el resultado de la búsqueda.
 */
import { z } from 'zod';
import { CatalogRepository } from '../../repositories/catalog.repository';
import { requireToolExecutionContext, ToolExecutionContext } from '../core/tool-execution-context';

export const searchCatalogSchema = z.object({
  query: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100).optional(),
  maxPrice: z.number().positive().optional(),
  onlyInStock: z.boolean().default(true),
  limit: z.number().int().min(1).max(8).default(5),
});

export type SearchCatalogInput = z.infer<typeof searchCatalogSchema>;

function toNumber(value: { toString(): string }): number {
  return Number(value.toString());
}

export class SearchCatalogTool {
  readonly key = 'searchCatalog';

  constructor(private readonly catalog: CatalogRepository) {}

  async execute(input: unknown, context?: ToolExecutionContext): Promise<unknown> {
    // Fail-closed: valida el contexto de sesión del servidor antes de leer.
    requireToolExecutionContext(context);
    const parsed = searchCatalogSchema.safeParse(input);
    if (!parsed.success) {
      return { error: 'INVALID_INPUT', details: parsed.error.issues };
    }

    const { query, category, maxPrice, onlyInStock, limit } = parsed.data;

    try {
      const { items, totalMatches } = await this.catalog.searchActive({
        query,
        limit,
        ...(category !== undefined ? { category } : {}),
        ...(maxPrice !== undefined ? { maxPrice } : {}),
        ...(onlyInStock !== undefined ? { onlyInStock } : {}),
      });

      const currency = items[0]?.currency ?? 'MXN';

      return {
        found: items.length > 0,
        currency,
        items: items.map((item) => ({
          id: item.id,
          sku: item.sku,
          name: item.name,
          category: item.category,
          price: toNumber(item.price),
          promoPrice: item.promoPrice !== null ? toNumber(item.promoPrice) : null,
          inStock: item.inStock,
          shortDescription: item.shortDescription,
        })),
        totalMatches,
        guidance:
          'Muestra precios, promociones y disponibilidad tal como los devuelve el catálogo. No inventes productos ni precios; si no hay resultados, indícalo.',
      };
    } catch (error) {
      return {
        error: 'CATALOG_SEARCH_FAILED',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
