import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantNotificationsController } from '../controllers/tenant-notifications.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

export interface TenantNotificationsRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
}

/**
 * Tenant-scoped ticket notification routes (Phase 2.5F).
 *
 *   JWT → TenantContext (active user/membership/tenant) → tickets capability →
 *   tenant.tickets.read|manage → controller → recipient+owner+revalidation
 *
 * This boundary is intentionally ticket-only. Reusing it for messaging or CRM
 * notifications would mix domains whose authorization is still separate.
 */
export function createTenantNotificationsRouter(
  options: TenantNotificationsRouterOptions,
): Router {
  const router = Router();
  const controller = new TenantNotificationsController(options.prisma);
  const read = requireTenantPermission([
    TENANT_TICKETS_READ_PERMISSION_SLUG,
    TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  ]);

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
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.tickets)
      .then(() => next())
      .catch(next);
  };

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  router.get('/', read, handle(controller.list));
  router.get('/unread-count', read, handle(controller.unreadCount));
  router.post('/read-all', read, handle(controller.markAllRead));
  router.post('/:notificationId/read', read, handle(controller.markRead));

  return router;
}
