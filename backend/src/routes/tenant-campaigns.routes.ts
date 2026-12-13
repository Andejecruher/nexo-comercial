import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { raw } from 'express';
import { TenantCampaignsController, type CampaignAttachmentPersist } from '../controllers/tenant-campaigns.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
} from '../repositories/campaign-scope';
import type { PrivateMediaStorage } from '../services/media/private-tenant-media.store';
import type { PrismaService } from '../services/prisma.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { TenantOutboundMessagingGate } from '../services/tenants/tenant-messaging-availability';
import type { OutboxAdmissionService } from '../services/events/outbox-admission.service';
import { AppError } from '../utils/app-error';

export interface TenantCampaignsRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
  /** Injectable for tests; production uses the configured private bucket. */
  mediaStorage?: PrivateMediaStorage;
  /** Injectable fault seam for compensation tests. */
  persistAttachment?: CampaignAttachmentPersist;
  /** Global outbound gate; execution requires it to be enabled. */
  outboundGate?: TenantOutboundMessagingGate;
  /** Shared technical queue admission for outbound intents. */
  outboxAdmission?: OutboxAdmissionService;
}

/**
 * Tenant-scoped campaign routes (Phase 2.6E).
 *
 * Authorization chain:
 *
 *   JWT → TenantContext (membership/tenant status) → campaigns capability →
 *   tenant.campaigns.read | tenant.campaigns.manage → controller →
 *   CampaignService (branded scope) → scoped repositories.
 *
 * X-Tenant-ID is a context request, never authorization. `execute` is
 * catalogued but not wired: no route in this phase launches a campaign.
 */
export function createTenantCampaignsRouter(options: TenantCampaignsRouterOptions): Router {
  const router = Router();
  const controller = new TenantCampaignsController(
    options.prisma,
    options.mediaStorage,
    options.persistAttachment,
    options.capabilities,
    options.outboundGate,
    options.outboxAdmission,
  );
  const read = requireTenantPermission([
    TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
    TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  ]);
  const manage = requireTenantPermission(TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG);
  const execute = requireTenantPermission(TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG);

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
      .assertEnabled(context.tenantId, TENANT_CAPABILITY.campaigns)
      .then(() => next())
      .catch(next);
  };

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next).catch(next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts), requireCapability);

  // Private media: upload (manage) and signed access (read). These routes are
  // declared before the campaign id routes so `media` is never a campaign UUID.
  router.post(
    '/media',
    manage,
    raw({ type: 'multipart/form-data', limit: '17mb' }),
    handle(controller.uploadMedia),
  );
  router.get('/media/:attachmentId', read, handle(controller.signMedia));

  router.get('/', read, handle(controller.list));
  router.get('/:campaignId', read, handle(controller.get));
  router.get('/:campaignId/results', read, handle(controller.results));
  router.post('/:campaignId/execute', execute, handle(controller.execute));
  router.post('/', manage, handle(controller.create));

  return router;
}
