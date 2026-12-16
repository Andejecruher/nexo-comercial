import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { QuotationService } from '../services/quotations/quotation.service';
import { TenantQuotationsController } from '../controllers/tenant-quotations.controller';

export interface TenantQuotationsRouterOptions {
  contexts: TenantContextService;
  service: QuotationService;
}

/**
 * Manual quotation case surface.
 *
 *   JWT -> active session -> TenantContext -> membership -> permissions
 *   -> ai_execution capability -> quotation gate -> own case -> valid state
 *   -> deterministic readiness -> durable request
 *
 * No route starts a workflow, calls a real provider or returns document text.
 */
export function createTenantQuotationsRouter(options: TenantQuotationsRouterOptions): Router {
  const router = Router();
  const controller = new TenantQuotationsController(options.service);
  const read = requireTenantPermission(TENANT_MESSAGING_READ_PERMISSION_SLUG);
  const execute = requireTenantPermission(TENANT_AI_EXECUTION_PERMISSION_SLUG);
  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.post('/', read, execute, handle(controller.create));
  router.get('/', read, execute, handle(controller.list));
  router.get('/requests/:requestId', read, execute, handle(controller.getRequest));
  router.get('/requests/:requestId/result', read, execute, handle(controller.getResult));
  router.post('/requests/:requestId/cancel', read, execute, handle(controller.cancelRequest));
  router.get('/:caseId', read, execute, handle(controller.get));
  router.get('/:caseId/missing-information', read, execute, handle(controller.missingInformation));
  router.post('/:caseId/documents', read, execute, handle(controller.linkDocument));
  router.post('/:caseId/fields/:fieldName', read, execute, handle(controller.updateField));
  router.post('/:caseId/requests', read, execute, handle(controller.requestQuotation));
  router.post('/:caseId/cancel', read, execute, handle(controller.cancelCase));

  return router;
}
