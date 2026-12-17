import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { CatalogService } from '../services/catalog/catalog.service';
import {
  CatalogItemListQuerySchema,
  CreateCatalogItemSchema,
  ItemImageParamsSchema,
  ItemParamsSchema,
  ItemVariantParamsSchema,
  SetCatalogItemVariantsSchema,
  UpdateCatalogImageSchema,
  UpdateCatalogItemSchema,
  UpdateCatalogSettingsSchema,
  UpdateCatalogVariantSchema,
} from '../services/catalog/catalog.contract';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import { parseMultipartForm } from '../utils/multipart';
import { AppError, ValidationError } from '../utils/app-error';
import { ok } from '../utils/api-response';

function parse<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Datos inválidos',
        error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}

/**
 * Tenant catalog HTTP boundary (Phase 6).
 *
 * The tenant id always comes from the resolved TenantContext; it is never
 * read from the URL, query string or body (strict schemas reject `tenantId`).
 * Authorization chain per route: JWT → TenantContext → capability `catalog`
 * (incl. commercial gate) → tenant permission → this controller.
 */
export class TenantCatalogController {
  constructor(private readonly service: CatalogService) {}

  private context(req: Request): Extract<TenantContext, { kind: 'tenant' }> {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context;
  }

  private actor(req: Request): string {
    if (!req.user) throw AppError.unauthorized();
    return req.user.id;
  }

  dashboard = async (req: Request, res: Response): Promise<void> => {
    res.json(ok(await this.service.dashboard(this.context(req).tenantId)));
  };

  settings = async (req: Request, res: Response): Promise<void> => {
    const settings = await this.service.getSettings(this.context(req).tenantId);
    res.json(ok({ catalog: settings }));
  };

  saveSettings = async (req: Request, res: Response): Promise<void> => {
    const input = parse(UpdateCatalogSettingsSchema, req.body);
    res.json(ok(await this.service.saveSettings(this.context(req).tenantId, input)));
  };

  activate = async (req: Request, res: Response): Promise<void> => {
    res.json(ok(await this.service.setCatalogActive(this.context(req).tenantId, true)));
  };

  deactivate = async (req: Request, res: Response): Promise<void> => {
    res.json(ok(await this.service.setCatalogActive(this.context(req).tenantId, false)));
  };

  categories = async (req: Request, res: Response): Promise<void> => {
    res.json(ok({ items: await this.service.listInventoryCategories(this.context(req).tenantId) }));
  };

  products = async (req: Request, res: Response): Promise<void> => {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    res.json(
      ok({
        items: await this.service.listInventoryProducts(this.context(req).tenantId, { search }),
      }),
    );
  };

  listItems = async (req: Request, res: Response): Promise<void> => {
    const query = parse(CatalogItemListQuerySchema, req.query);
    const { items, meta } = await this.service.listItems(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  getItem = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    res.json(ok(await this.service.getItem(this.context(req).tenantId, id)));
  };

  createItem = async (req: Request, res: Response): Promise<void> => {
    const input = parse(CreateCatalogItemSchema, req.body);
    res
      .status(201)
      .json(ok(await this.service.createItem(this.context(req).tenantId, this.actor(req), input)));
  };

  updateItem = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    const input = parse(UpdateCatalogItemSchema, req.body);
    res.json(
      ok(await this.service.updateItem(this.context(req).tenantId, this.actor(req), id, input)),
    );
  };

  setVariants = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    const input = parse(SetCatalogItemVariantsSchema, req.body);
    res.json(
      ok(
        await this.service.setItemVariants(
          this.context(req).tenantId,
          this.actor(req),
          id,
          input.variants,
        ),
      ),
    );
  };

  updateVariant = async (req: Request, res: Response): Promise<void> => {
    const { id, variantId } = parse(ItemVariantParamsSchema, req.params);
    const input = parse(UpdateCatalogVariantSchema, req.body);
    res.json(
      ok(
        await this.service.updateItemVariant(
          this.context(req).tenantId,
          this.actor(req),
          id,
          variantId,
          input,
        ),
      ),
    );
  };

  publish = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    res.json(ok(await this.service.publishItem(this.context(req).tenantId, this.actor(req), id)));
  };

  unpublish = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    res.json(ok(await this.service.unpublishItem(this.context(req).tenantId, this.actor(req), id)));
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    res.json(ok(await this.service.archiveItem(this.context(req).tenantId, this.actor(req), id)));
  };

  preview = async (req: Request, res: Response): Promise<void> => {
    const { id } = parse(ItemParamsSchema, req.params);
    res.json(ok(await this.service.previewItem(this.context(req).tenantId, id)));
  };

  uploadImage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = parse(ItemParamsSchema, req.params);
      const form = parseMultipartForm(req, { maxParts: 2 });
      const names = Object.keys(form.files);
      if (names.length !== 1 || names[0] !== 'image') {
        throw AppError.badRequest('Adjuntá exactamente un archivo "image".');
      }
      const image = await this.service.addImage(this.context(req).tenantId, id, form.files.image);
      res.status(201).json(ok(image));
    } catch (error) {
      next(error);
    }
  };

  updateImage = async (req: Request, res: Response): Promise<void> => {
    const { id, imageId } = parse(ItemImageParamsSchema, req.params);
    const input = parse(UpdateCatalogImageSchema, req.body);
    res.json(ok(await this.service.updateImage(this.context(req).tenantId, id, imageId, input)));
  };

  deleteImage = async (req: Request, res: Response): Promise<void> => {
    const { id, imageId } = parse(ItemImageParamsSchema, req.params);
    await this.service.deleteImage(this.context(req).tenantId, id, imageId);
    res.status(204).send();
  };
}
