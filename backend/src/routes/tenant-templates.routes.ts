import { Router, raw, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantTemplatesController } from '../controllers/tenant-templates.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
  TENANT_TEMPLATES_READ_PERMISSION_SLUG,
} from '../repositories/template-scope';
import type { PrismaService } from '../services/prisma.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

export interface TenantTemplatesRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
}

/**
 * Tenant-scoped template administration (Phase 2.6E).
 *
 * Authorization chain:
 *
 *   JWT → TenantContext (membership/tenant status) → templates capability →
 *   tenant.templates.read | tenant.templates.manage → controller →
 *   TemplateManagementService (branded scope) → TemplateRepository.
 *
 * The SSE status stream stays explicitly blocked for private contexts: an
 * initial authorized HTTP subscription does not prove authorization for the
 * whole connection, and no verifiable revalidation strategy exists yet (2.6G).
 */
export function createTenantTemplatesRouter(options: TenantTemplatesRouterOptions): Router {
  const router = Router();
  const controller = new TenantTemplatesController(options.prisma);
  const read = requireTenantPermission([
    TENANT_TEMPLATES_READ_PERMISSION_SLUG,
    TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
  ]);
  const manage = requireTenantPermission(TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG);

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
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.templates)
      .then(() => next())
      .catch(next);
  };

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next).catch(next);
    };

  const blockedStream: RequestHandler = (_req, _res, next) => {
    next(
      new AppError(
        'Template operation not available: private status stream',
        409,
        'TEMPLATE_OPERATION_BLOCKED',
        { operation: 'stream', blockedUntil: '2.6G' },
      ),
    );
  };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  router.get('/lines', read, handle(controller.lines));
  router.get('/stream', read, blockedStream);
  router.post(
    '/:lineId/samples',
    manage,
    raw({ type: 'multipart/form-data', limit: '17mb' }),
    handle(controller.uploadSample),
  );
  router.get('/:lineId', read, handle(controller.list));
  router.post('/:lineId', manage, handle(controller.create));
  router.delete('/:lineId', manage, handle(controller.remove));
  router.get('/:lineId/:templateId/analytics', read, handle(controller.analytics));
  router.post('/:lineId/:templateId', manage, handle(controller.edit));

  return router;
}
