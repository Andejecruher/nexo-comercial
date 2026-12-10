import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantCrmController } from '../controllers/tenant-crm.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import { AppError } from '../utils/app-error';

export interface TenantCrmRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
}

/**
 * Tenant-scoped CRM routes (Phase 2.3.2).
 *
 * Mounted separately from the legacy platform `/citizens`, `/admin/tags` and
 * `/admin/departments` routers: those keep their historical unassigned-row
 * scope, while every route here derives its repository scope from the
 * authorized `TenantContext`. Authorization chain:
 *
 *   JWT → TenantContext (membership/tenant status) → tenant permission →
 *   crm capability → controller → scoped repository
 *
 * `tenant.workspace.read` is required to resolve the context at all, but it
 * never grants CRM access: a CRM permission is always required as well, and the
 * capability is a separate module-availability gate (default deny). No
 * permission is granted automatically to the Owner role.
 */
export function createTenantCrmRouter(options: TenantCrmRouterOptions): Router {
  const router = Router();
  const controller = new TenantCrmController(options.prisma);
  const read = requireTenantPermission(TENANT_CRM_READ_PERMISSION_SLUG);
  const write = requireTenantPermission(TENANT_CRM_WRITE_PERMISSION_SLUG);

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
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.crm)
      .then(() => next())
      .catch(next);
  };

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  // Contacts
  router.get('/contacts', read, handle(controller.listContacts));
  router.get('/contacts/:id', read, handle(controller.getContact));
  router.get('/contacts/:id/profile', read, handle(controller.contactProfile));
  router.post('/contacts', write, handle(controller.createContact));
  router.patch('/contacts/:id', write, handle(controller.updateContact));
  router.delete('/contacts/:id', write, handle(controller.deleteContact));
  router.post('/contacts/bulk-tags', write, handle(controller.bulkTags));
  router.post('/contacts/:id/tags/:tagId', write, handle(controller.assignTag));
  router.delete('/contacts/:id/tags/:tagId', write, handle(controller.removeTag));

  // Tags
  router.get('/tags', read, handle(controller.listTags));
  router.post('/tags', write, handle(controller.createTag));
  router.patch('/tags/:id', write, handle(controller.updateTag));
  router.delete('/tags/:id', write, handle(controller.deleteTag));

  // Departments, schedules, intervals and exceptions
  router.get('/departments', read, handle(controller.listDepartments));
  router.get('/departments/availability', read, handle(controller.departmentAvailability));
  router.get('/departments/:id', read, handle(controller.getDepartment));
  router.post('/departments', write, handle(controller.createDepartment));
  router.patch('/departments/:id', write, handle(controller.updateDepartment));
  router.post('/departments/:id/deactivate', write, handle(controller.deactivateDepartment));

  // Shared geographic catalog: read-only for tenants, never mutable here.
  router.get('/neighborhoods', read, handle(controller.listNeighborhoods));

  return router;
}
