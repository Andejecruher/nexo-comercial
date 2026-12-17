import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { PublicCatalogController } from '../controllers/public-catalog.controller';
import type { CatalogService } from '../services/catalog/catalog.service';
import { createIpWindowRateLimitMiddleware } from '../middlewares/public-ip-rate-limit.middleware';
import type { PostgresRateLimiter } from '../services/postgres-rate-limiter.service';
import { AppError } from '../utils/app-error';

const handle =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res).catch(next);
  };

/**
 * Public storefront routes (Phase 6), mounted at `/api/v1/public/catalogs`.
 *
 * Unauthenticated by design: the tenant is selected by the public slug and
 * every visibility condition is re-evaluated per request. Responses are
 * allowlisted public DTOs; drafts, archived items, private identifiers,
 * stock quantities, costs, warehouses and owner data never leave the server.
 * Rate limiting reuses the existing PostgreSQL limiter.
 */
export function createPublicCatalogRouter(options: {
  service: CatalogService;
  rateLimiter?: PostgresRateLimiter;
}): Router {
  const router = Router();
  const controller = new PublicCatalogController(options.service);

  // Publication is revocable: no shared or browser cache may outlive it.
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  if (options.rateLimiter) {
    router.use(
      createIpWindowRateLimitMiddleware(options.rateLimiter, {
        scope: 'public_catalog',
        windowSeconds: 60,
        max: 120,
      }),
    );
  }

  router.get('/:slug', handle(controller.getCatalog));
  router.get('/:slug/items', handle(controller.listItems));
  router.get('/:slug/items/:productSlug', handle(controller.getItem));

  return router;
}

const ImageParamsSchema = z.object({ imageId: z.string().uuid() });

/**
 * Public binary image route, mounted at `/api/v1/public/catalog-images`.
 *
 * The opaque image id is never authoritative: the service resolves it in
 * PostgreSQL and re-checks that the image is published and its publication,
 * catalog and tenant are currently public. Revoked links return the same
 * generic 404 as an unknown image.
 */
export function createPublicCatalogImageRouter(options: {
  service: CatalogService;
  rateLimiter?: PostgresRateLimiter;
}): Router {
  const router = Router();
  if (options.rateLimiter) {
    router.use(
      createIpWindowRateLimitMiddleware(options.rateLimiter, {
        scope: 'public_catalog_image',
        windowSeconds: 60,
        max: 240,
      }),
    );
  }
  router.get('/:imageId.webp', (req, res, next) => {
    const parsed = ImageParamsSchema.safeParse(req.params);
    if (!parsed.success) {
      next(AppError.notFound('Imagen no disponible'));
      return;
    }
    void options.service
      .readPublicImage(parsed.data.imageId)
      .then((bytes) => {
        if (bytes === undefined) throw AppError.notFound('Imagen no disponible');
        res
          .set('Cache-Control', 'no-store')
          .set('X-Content-Type-Options', 'nosniff')
          // The public storefront is served by the Next app on another origin.
          // Helmet's default `same-origin` would block every embedded image.
          .set('Cross-Origin-Resource-Policy', 'cross-origin')
          .type('image/webp')
          .send(bytes);
      })
      .catch(next);
  });
  return router;
}
