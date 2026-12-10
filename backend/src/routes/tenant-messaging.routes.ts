import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantMessagingController } from '../controllers/tenant-messaging.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { TenantOutboundMessagingService } from '../services/tenants/tenant-outbound-messaging.service';
import type { TenantOutboundMessagingGate } from '../services/tenants/tenant-messaging-availability';

export interface TenantMessagingRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  outbound?: {
    gate: TenantOutboundMessagingGate;
    service: TenantOutboundMessagingService;
  };
}

/**
 * Tenant-scoped messaging routes (Phase 2.4D).
 *
 * Mounted separately from the legacy platform `/conversations` router: those
 * handlers keep their historical platform scope, while every route here derives
 * its repository scope from the authorized `TenantContext`.
 *
 * Read endpoints require `tenant.messaging.read`; conversation mutations require
 * `tenant.conversations.manage`; outbound send requires `tenant.messaging.send`
 * AND the server-side operational availability gate. None of these permissions
 * is granted automatically to the Owner role.
 */
export function createTenantMessagingRouter(options: TenantMessagingRouterOptions): Router {
  const router = Router();
  const controller = new TenantMessagingController(
    options.prisma,
    options.outbound?.service,
    options.outbound?.gate,
  );
  const read = requireTenantPermission(TENANT_MESSAGING_READ_PERMISSION_SLUG);
  const manage = requireTenantPermission(TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG);
  const send = requireTenantPermission(TENANT_MESSAGING_SEND_PERMISSION_SLUG);

  // Controllers report failures through next(); Express expects a void return.
  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.get('/conversations', read, handle(controller.list));
  router.get('/conversations/:id', read, handle(controller.get));
  router.get('/conversations/:id/messages', read, handle(controller.listMessages));

  // Permission reaches the handler; the server-owned module gate still decides
  // whether the capability is operationally available (disabled by default).
  router.post('/conversations/:id/messages', send, handle(controller.send));

  router.post('/conversations/:id/read', manage, handle(controller.markRead));
  router.post('/conversations/:id/status', manage, handle(controller.updateStatus));
  router.post('/conversations/:id/assign', manage, handle(controller.assign));
  router.post('/conversations/:id/transfer', manage, handle(controller.transfer));

  return router;
}
