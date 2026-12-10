import { Router } from 'express';
import { TenantContextController } from '../controllers/tenant-context.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import { TENANT_WORKSPACE_PERMISSION_SLUG } from '../repositories/tenant-membership.repository';
import type { TenantContextService } from '../services/tenants/tenant-context.service';

export function createTenantContextRouter(contexts: TenantContextService): Router {
  const router = Router();
  const controller = new TenantContextController(contexts);
  router.get('/tenants', authMiddleware, controller.list);
  router.post('/tenant/select', authMiddleware, controller.select);
  router.get(
    '/tenant/context',
    authMiddleware,
    resolveTenantContext(contexts),
    requireTenantPermission(TENANT_WORKSPACE_PERMISSION_SLUG),
    controller.current,
  );
  return router;
}
