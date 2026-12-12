import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import {
  TenantNotificationService,
  type TenantOperationalContext,
} from '../services/notifications/tenant-notification.service';
import { AppError, ValidationError } from '../utils/app-error';

const ListQuerySchema = z
  .object({
    cursor: z.string().max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();

const NotificationIdSchema = z.string().uuid();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Invalid request',
        error.issues.map((issue) => ({
          path: issue.path.join('.') || 'request',
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}

/**
 * Tenant-scoped private notification HTTP boundary (Phase 2.5F).
 *
 * The tenant and the recipient are never taken from the request: both come
 * from the authenticated `TenantContext`. A dual-workspace user only sees the
 * feed of the workspace selected with X-Tenant-ID.
 */
export class TenantNotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  private context(req: Request): TenantOperationalContext {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context as Extract<TenantContext, { kind: 'tenant' }>;
  }

  private service(req: Request): TenantNotificationService {
    return new TenantNotificationService(this.prisma, this.context(req));
  }

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(ListQuerySchema, req.query);
      const result = await this.service(req).list(query);
      res.json({
        data: result.items,
        meta: { nextCursor: result.nextCursor, hasNextPage: result.hasNextPage },
      });
    } catch (error) {
      next(error);
    }
  };

  unreadCount = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ data: { unread: await this.service(req).unreadCount() } });
    } catch (error) {
      next(error);
    }
  };

  markRead = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const notificationId = parse(NotificationIdSchema, req.params.notificationId);
      res.json({ data: await this.service(req).markRead(notificationId) });
    } catch (error) {
      next(error);
    }
  };

  markAllRead = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ data: await this.service(req).markAllRead() });
    } catch (error) {
      next(error);
    }
  };
}
