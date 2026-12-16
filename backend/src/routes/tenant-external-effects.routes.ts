import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_EXTERNAL_EFFECT_APPROVE_PERMISSION_SLUG,
  TENANT_EXTERNAL_EFFECT_READ_PERMISSION_SLUG,
  TENANT_EXTERNAL_EFFECT_RECONCILE_PERMISSION_SLUG,
  TENANT_EXTERNAL_EFFECT_REQUEST_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { ExternalEffectReconciliationService } from '../services/external/external-effect-reconciliation.service';
import type { ExternalOperationApprovalService } from '../services/external/external-operation-approval.service';
import { TenantExternalEffectsController } from '../controllers/tenant-external-effects.controller';

export interface TenantExternalEffectsRouterOptions {
  contexts: TenantContextService;
  reconciliation: ExternalEffectReconciliationService;
  approvals: ExternalOperationApprovalService;
}

/**
 * Phase 2.8F.4 tenant surface.
 *
 *   JWT -> active session -> TenantContext -> membership -> dedicated
 *   permission -> module gate -> capability -> own tenant -> durable state
 *
 * Every route is read-only with respect to provider execution. None of them
 * starts a dispatch, re-sends a request, retries, compensates, enables a
 * capability or returns a credential.
 */
export function createTenantExternalEffectsRouter(
  options: TenantExternalEffectsRouterOptions,
): Router {
  const router = Router();
  const controller = new TenantExternalEffectsController(options.reconciliation, options.approvals);
  const read = requireTenantPermission(TENANT_EXTERNAL_EFFECT_READ_PERMISSION_SLUG);
  const request = requireTenantPermission(TENANT_EXTERNAL_EFFECT_REQUEST_PERMISSION_SLUG);
  const approve = requireTenantPermission(TENANT_EXTERNAL_EFFECT_APPROVE_PERMISSION_SLUG);
  const reconcile = requireTenantPermission(TENANT_EXTERNAL_EFFECT_RECONCILE_PERMISSION_SLUG);
  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.get('/', read, handle(controller.listUncertain));

  router.get('/approvals', read, handle(controller.listApprovals));
  router.post('/approvals', read, request, handle(controller.requestApproval));
  router.get('/approvals/:approvalId', read, handle(controller.getApproval));
  router.post('/approvals/:approvalId/decide', read, approve, handle(controller.decideApproval));
  router.post('/approvals/:approvalId/revoke', read, approve, handle(controller.revokeApproval));

  router.get(
    '/reconciliations/:reconciliationId',
    read,
    handle(controller.getReconciliation),
  );
  router.get(
    '/reconciliations/:reconciliationId/evidence',
    read,
    handle(controller.listEvidence),
  );
  router.post(
    '/reconciliations/:reconciliationId/evidence',
    read,
    reconcile,
    handle(controller.attachEvidence),
  );
  router.post(
    '/reconciliations/:reconciliationId/decide',
    read,
    reconcile,
    handle(controller.decideReconciliation),
  );
  router.post(
    '/reconciliations/:reconciliationId/cancel',
    read,
    request,
    handle(controller.cancelReconciliation),
  );

  router.get('/:bindingId', read, handle(controller.getBinding));
  router.post('/:bindingId/reconciliations', read, request, handle(controller.requestReconciliation));

  return router;
}
