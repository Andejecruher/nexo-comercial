import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantInventoryController } from '../controllers/tenant-inventory.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_INVENTORY_MOVEMENTS_MANAGE_PERMISSION_SLUG,
  TENANT_INVENTORY_PRODUCTS_MANAGE_PERMISSION_SLUG,
  TENANT_INVENTORY_READ_PERMISSION_SLUG,
  TENANT_INVENTORY_WAREHOUSES_MANAGE_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import { AppError } from '../utils/app-error';

export interface TenantInventoryRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
}

/**
 * Tenant-scoped inventory routes (Phase 5), mounted at
 * `/api/v1/tenant/inventory`.
 *
 * Authorization chain:
 *   JWT → TenantContext (membership/tenant status) → `inventory` capability
 *   (global gate + tenant row + commercial gate: usable subscription whose
 *   plan includes the inventory capability/module) → tenant permission →
 *   controller → tenant-scoped service.
 *
 * A capability is availability, never authorization: every write additionally
 * requires its specific manage permission, and movements additionally
 * require `tenant.inventory.movements.manage` — the only stock writer.
 * No global inventory routes exist for tenant users.
 */
export function createTenantInventoryRouter(options: TenantInventoryRouterOptions): Router {
  const router = Router();
  const controller = new TenantInventoryController(options.prisma);
  const read = requireTenantPermission(TENANT_INVENTORY_READ_PERMISSION_SLUG);
  const products = requireTenantPermission(TENANT_INVENTORY_PRODUCTS_MANAGE_PERMISSION_SLUG);
  const warehouses = requireTenantPermission(TENANT_INVENTORY_WAREHOUSES_MANAGE_PERMISSION_SLUG);
  const movements = requireTenantPermission(TENANT_INVENTORY_MOVEMENTS_MANAGE_PERMISSION_SLUG);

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
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.inventory)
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

  // Categories
  router.get('/categories', read, handle(controller.listCategories));
  router.post('/categories', products, handle(controller.createCategory));
  router.patch('/categories/:id', products, handle(controller.updateCategory));

  // Products & variants
  router.get('/products', read, handle(controller.listProducts));
  router.get('/products/:id', read, handle(controller.getProduct));
  router.post('/products', products, handle(controller.createProduct));
  router.patch('/products/:id', products, handle(controller.updateProduct));
  router.post('/products/:id/variants', products, handle(controller.addVariant));
  router.patch('/variants/:id', products, handle(controller.updateVariant));

  // Warehouses & locations
  router.get('/warehouses', read, handle(controller.listWarehouses));
  router.post('/warehouses', warehouses, handle(controller.createWarehouse));
  router.patch('/warehouses/:id', warehouses, handle(controller.updateWarehouse));
  router.get('/warehouses/:id/locations', read, handle(controller.listLocations));
  router.post('/warehouses/:id/locations', warehouses, handle(controller.createLocation));
  router.patch('/locations/:id', warehouses, handle(controller.updateLocation));

  // Balances (read-only; stock changes only through movements)
  router.get('/balances', read, handle(controller.listBalances));

  // Movements (immutable; corrections are reversals)
  router.get('/movements', read, handle(controller.listMovements));
  router.get('/movements/:id', read, handle(controller.getMovement));
  router.post('/movements', movements, handle(controller.createMovement));
  router.post('/movements/input', movements, handle(controller.createTypedMovement('input')));
  router.post('/movements/output', movements, handle(controller.createTypedMovement('output')));
  router.post('/movements/adjustment', movements, handle(controller.createTypedMovement('adjustment')));
  router.post('/movements/transfer', movements, handle(controller.createTypedMovement('transfer')));
  router.post('/movements/:id/reverse', movements, handle(controller.reverseMovement));

  return router;
}
