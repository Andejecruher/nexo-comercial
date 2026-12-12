import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { TenantTicketsController } from '../controllers/tenant-tickets.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { GcsMediaStorage } from '../services/media/gcs-media-storage';
import type { PrismaService } from '../services/prisma.service';
import type { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

export interface TenantTicketsRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
  realtimeNotifier?: RealtimeNotifier;
  /** Injectable for tests; production uses GCS. */
  mediaStorage?: Pick<GcsMediaStorage, 'getSignedUrl'>;
}

/**
 * Tenant-scoped ticket routes (Phase 2.5D).
 *
 * Authorization chain:
 *
 *   JWT → TenantContext (membership/tenant status) → tickets capability →
 *   tenant.tickets.read | tenant.tickets.manage → controller → TicketService
 *   (branded scope) → TicketRepository (scope merged last)
 *
 * `tenant.workspace.read` resolves the context but never grants ticket access.
 * X-Tenant-ID is a context request, never authorization. Permissions are never
 * granted automatically to the Owner role, and the capability is default-deny.
 *
 * Operations that depend on assignment/transfer isolation (2.5E) or that have
 * no safe domain contract (physical delete, reopen) are explicitly blocked and
 * perform no write.
 */
export function createTenantTicketsRouter(options: TenantTicketsRouterOptions): Router {
  const router = Router();
  const controller = new TenantTicketsController(
    options.prisma,
    options.realtimeNotifier,
    options.capabilities,
    options.mediaStorage,
  );
  const read = requireTenantPermission([
    TENANT_TICKETS_READ_PERMISSION_SLUG,
    TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  ]);
  const manage = requireTenantPermission(TENANT_TICKETS_MANAGE_PERMISSION_SLUG);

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

  const blocked =
    (operation: string, blockedUntil: string): RequestHandler =>
    (_req, _res, next) => {
      next(
        new AppError(
          `Ticket operation not available: ${operation}`,
          409,
          'TICKET_OPERATION_BLOCKED',
          { operation, blockedUntil },
        ),
      );
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  // Reads: list, detail and the messages associated with an owned ticket.
  router.get('/', read, handle(controller.list));
  router.get('/:ticketId', read, handle(controller.get));
  router.get('/:ticketId/messages', read, handle(controller.messages));

  // Writes: creation, FSM status transition, close, assignment and transfer.
  router.post('/', manage, handle(controller.create));
  router.patch('/:ticketId/status', manage, handle(controller.updateStatus));
  router.post('/:ticketId/close', manage, handle(controller.close));
  router.post('/:ticketId/assign', manage, handle(controller.assign));
  router.post('/:ticketId/transfer', manage, handle(controller.transfer));

  // Explicitly blocked: no write, no existence disclosure, no fallback scope.
  router.post('/:ticketId/reopen', manage, blocked('reopen', 'not planned'));
  router.delete('/:ticketId', manage, blocked('delete', 'not planned'));

  return router;
}
