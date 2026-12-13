import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantBulkActionsController } from '../controllers/tenant-bulk-actions.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { TenantBulkActionService } from '../services/bulk/tenant-bulk-action.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';

export interface TenantBulkRouterOptions {
  contexts: TenantContextService;
  service: TenantBulkActionService;
}

/**
 * Tenant-scoped bulk routes (Phase 2.7F).
 *
 *   JWT → active session → TenantContext → domain permission → service
 *   (operation permission + capability + per-item revalidation) → domain
 *   service → Outbox / ticket FSM.
 *
 * X-Tenant-ID is context, never authorization. There is no fallback to the
 * historical `/conversations/bulk-action` route.
 */
export function createTenantBulkRouter(options: TenantBulkRouterOptions): Router {
  const router = Router();
  const controller = new TenantBulkActionsController(options.service);
  const read = requireTenantPermission([
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
    TENANT_TICKETS_READ_PERMISSION_SLUG,
    TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  ]);
  // The specific operation permission and capability are enforced by the
  // service, which knows which operation the payload requests.
  const create = requireTenantPermission([
    TENANT_MESSAGING_SEND_PERMISSION_SLUG,
    TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  ]);

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.post('/', create, handle(controller.enqueue));
  router.get('/', read, handle(controller.list));
  router.get('/:jobId', read, handle(controller.get));
  router.get('/:jobId/items', read, handle(controller.items));

  return router;
}
