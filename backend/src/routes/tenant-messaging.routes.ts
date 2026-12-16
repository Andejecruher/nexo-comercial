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
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import {
  TENANT_CAPABILITY,
  type TenantCapabilityKey,
} from '../services/tenants/tenant-capability.catalog';
import { AppError } from '../utils/app-error';
import { z } from 'zod';
import { GcsMediaStorage } from '../services/media/gcs-media-storage';
import { isGcsMediaKey } from '../services/storage/object-path';

export interface TenantMessagingRouterOptions {
  contexts: TenantContextService;
  prisma: PrismaService;
  capabilities?: TenantCapabilityService;
  /** Injectable for tests; production uses GCS. */
  mediaStorage?: Pick<GcsMediaStorage, 'getSignedUrl'>;
  outbound?: {
    gate: TenantOutboundMessagingGate;
    service: TenantOutboundMessagingService;
  };
  /** Durable realtime events for conversational-control transitions. */
  realtimeNotifier?: RealtimeNotifier;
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
    options.realtimeNotifier,
  );
  const read = requireTenantPermission(TENANT_MESSAGING_READ_PERMISSION_SLUG);
  const manage = requireTenantPermission(TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG);
  const send = requireTenantPermission(TENANT_MESSAGING_SEND_PERMISSION_SLUG);

  // Module availability, independent from RBAC. Missing service or missing row
  // means disabled: there is no implicit enablement.
  const requireCapability =
    (capability: TenantCapabilityKey): RequestHandler =>
    (req, _res, next) => {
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
        .assertEnabled(context.tenantId, capability)
        .then(() => next())
        .catch(next);
    };

  // Controllers report failures through next(); Express expects a void return.
  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.get('/conversations', read, requireCapability(TENANT_CAPABILITY.messagingRead), handle(controller.list));
  router.get('/conversations/:id', read, requireCapability(TENANT_CAPABILITY.messagingRead), handle(controller.get));
  router.get(
    '/conversations/:id/messages',
    read,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.listMessages),
  );

  // Permission reaches the handler; the server-owned module gate still decides
  // whether the capability is operationally available (disabled by default).
  router.post(
    '/conversations/:id/messages',
    send,
    requireCapability(TENANT_CAPABILITY.messagingOutbound),
    handle(controller.send),
  );

  router.post(
    '/conversations/:id/read',
    manage,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.markRead),
  );
  router.post(
    '/conversations/:id/status',
    manage,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.updateStatus),
  );
  router.post(
    '/conversations/:id/assign',
    manage,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.assign),
  );
  router.post(
    '/conversations/:id/transfer',
    manage,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.transfer),
  );
  router.post(
    '/conversations/:id/release',
    manage,
    requireCapability(TENANT_CAPABILITY.messagingRead),
    handle(controller.release),
  );

  // Tenant-scoped private file delivery. The client never supplies a storage
  // key: it is read from the Attachment row after every ownership check.
  router.get(
    '/conversations/:id/attachments/:attachmentId/content',
    read,
    requireCapability(TENANT_CAPABILITY.messagingMedia),
    handle(async (req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      try {
        const context = req.tenantContext;
        if (!context) throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
        const ids = z
          .object({ id: z.string().uuid(), attachmentId: z.string().uuid() })
          .parse(req.params);
        const attachment = await options.prisma.attachment.findFirst({
          where: {
            id: ids.attachmentId,
            tenantId: context.tenantId,
            message: { conversationId: ids.id, tenantId: context.tenantId },
          },
          select: {
            storageKey: true,
            mimeType: true,
            originalFilename: true,
            processingState: true,
          },
        });
        // Absence, foreign ownership and unusable state share one opaque 404.
        if (
          !attachment ||
          attachment.processingState !== 'stored' ||
          !isGcsMediaKey(attachment.storageKey) ||
          !attachment.storageKey.startsWith(`tenants/${context.tenantId}/`)
        ) {
          res.status(404).json({ error: 'Archivo no disponible' });
          return;
        }
        const signed = await (options.mediaStorage ?? new GcsMediaStorage()).getSignedUrl(
          attachment.storageKey,
          attachment.originalFilename ?? 'archivo',
          attachment.mimeType,
          req.query.download === '1',
        );
        res.redirect(307, signed.url);
      } catch (error) {
        next(error);
      }
    }),
  );

  return router;
}
