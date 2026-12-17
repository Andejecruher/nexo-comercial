import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import type { CatalogService } from '../services/catalog/catalog.service';
import {
  PublicCatalogItemsQuerySchema,
  PublicCatalogParamsSchema,
  PublicProductParamsSchema,
} from '../services/catalog/catalog.contract';
import { ValidationError } from '../utils/app-error';
import { ok } from '../utils/api-response';

function parse<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Datos inválidos',
        error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    }
    throw error;
  }
}

/**
 * Unauthenticated storefront boundary. Only explicitly allowlisted public
 * DTOs leave this controller; every request re-evaluates tenant status,
 * catalog state, capability/commercial availability and item publication.
 */
export class PublicCatalogController {
  constructor(private readonly service: CatalogService) {}

  getCatalog = async (req: Request, res: Response): Promise<void> => {
    const { slug } = parse(PublicCatalogParamsSchema, req.params);
    res.json(ok(await this.service.getPublicCatalog(slug)));
  };

  listItems = async (req: Request, res: Response): Promise<void> => {
    const { slug } = parse(PublicCatalogParamsSchema, req.params);
    const query = parse(PublicCatalogItemsQuerySchema, req.query);
    const { items, meta } = await this.service.listPublicItems(slug, query);
    res.json(ok({ items }, { ...meta, nextCursor: undefined, prevCursor: undefined, count: items.length }));
  };

  getItem = async (req: Request, res: Response): Promise<void> => {
    const { slug, productSlug } = parse(PublicProductParamsSchema, req.params);
    res.json(ok(await this.service.getPublicItem(slug, productSlug)));
  };
}
