import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { raw } from 'express';
import { TenantCatalogController } from '../controllers/tenant-catalog.controller';
import { CatalogService } from '../services/catalog/catalog.service';
import type { CatalogImageStorage } from '../services/catalog/catalog-image.storage';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_CATALOG_MANAGE_PERMISSION_SLUG,
  TENANT_CATALOG_PUBLISH_PERMISSION_SLUG,
  TENANT_CATALOG_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import { AppError } from '../utils/app-error';

export interface TenantCatalogRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  storage: CatalogImageStorage;
  capabilities?: TenantCapabilityService;
}

/** Multipart envelope limit: image budget plus headroom for the part headers. */
const IMAGE_MULTIPART_LIMIT = '6mb';

/**
 * Tenant-scoped commercial catalog routes (Phase 6), mounted at
 * `/api/v1/tenant/catalog`.
 *
 * Authorization chain:
 *   JWT → TenantContext (membership/tenant status) → `catalog` capability
 *   (global gate + tenant row + commercial gate: usable subscription whose
 *   plan includes the catalog capability/module) → tenant permission →
 *   controller → tenant-scoped service.
 *
 * Editing drafts requires `tenant.catalog.manage`; public exposure
 * (publish/unpublish/archive, opening the storefront) additionally requires
 * `tenant.catalog.publish`. No global catalog route exists for tenant users.
 */
export function createTenantCatalogRouter(options: TenantCatalogRouterOptions): Router {
  const router = Router();
  const service = new CatalogService(options.prisma, options.storage, options.capabilities);
  const controller = new TenantCatalogController(service);
  const read = requireTenantPermission(TENANT_CATALOG_READ_PERMISSION_SLUG);
  const manage = requireTenantPermission(TENANT_CATALOG_MANAGE_PERMISSION_SLUG);
  const publish = requireTenantPermission(TENANT_CATALOG_PUBLISH_PERMISSION_SLUG);

  const requireCapability: RequestHandler = (req, _res, next) => {
    const context = req.tenantContext;
    if (!context) {
      next(new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED'));
      return;
    }
    if (!options.capabilities) {
      next(new AppError('Tenant capability is not enabled', 403, 'TENANT_CAPABILITY_DISABLED'));
      return;
    }
    void options.capabilities
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.catalog)
      .then(() => next())
      .catch(next);
  };

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next).catch(next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  router.get('/dashboard', read, handle(controller.dashboard));
  router.get('/settings', read, handle(controller.settings));
  router.put('/settings', manage, handle(controller.saveSettings));
  router.post('/settings/activate', publish, handle(controller.activate));
  router.post('/settings/deactivate', publish, handle(controller.deactivate));

  router.get('/categories', read, handle(controller.categories));
  router.get('/products', read, handle(controller.products));

  router.get('/items', read, handle(controller.listItems));
  router.post('/items', manage, handle(controller.createItem));
  router.get('/items/:id', read, handle(controller.getItem));
  router.patch('/items/:id', manage, handle(controller.updateItem));
  router.get('/items/:id/preview', read, handle(controller.preview));
  router.put('/items/:id/variants', manage, handle(controller.setVariants));
  router.patch('/items/:id/variants/:variantId', manage, handle(controller.updateVariant));
  router.post('/items/:id/publish', publish, handle(controller.publish));
  router.post('/items/:id/unpublish', publish, handle(controller.unpublish));
  router.post('/items/:id/archive', publish, handle(controller.archive));

  router.post(
    '/items/:id/images',
    manage,
    raw({ type: 'multipart/form-data', limit: IMAGE_MULTIPART_LIMIT }),
    handle(controller.uploadImage),
  );
  router.patch('/items/:id/images/:imageId', manage, handle(controller.updateImage));
  router.delete('/items/:id/images/:imageId', manage, handle(controller.deleteImage));

  // Multipart envelope errors become explicit 413/415 responses.
  router.use(
    (
      err: unknown,
      _req: Request,
      _res: Response,
      next: NextFunction,
    ) => {
      const type = (err as { type?: string; status?: number })?.type;
      if (type === 'entity.too.large') {
        next(new AppError('La imagen supera el límite permitido.', 413, 'CATALOG_IMAGE_TOO_LARGE'));
        return;
      }
      if ((err as { status?: number })?.status === 415) {
        next(new AppError('Formato de imagen no admitido.', 415, 'CATALOG_IMAGE_UNSUPPORTED_TYPE'));
        return;
      }
      next(err);
    },
  );

  return router;
}
