import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

const SelectTenantSchema = z.strictObject({ tenantId: z.string().uuid() });

export class TenantContextController {
  constructor(private readonly contexts: TenantContextService) {}

  list: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    void this.contexts
      .listForUser(req.user.id)
      .then((tenants) => res.json({ tenants }))
      .catch(next);
  };

  select: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    const parsed = SelectTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      next(new AppError('tenantId must be a UUID', 400, 'INVALID_TENANT_ID'));
      return;
    }
    void this.contexts
      .resolveForUser(req.user.id, parsed.data.tenantId)
      .then((context) => res.json(context))
      .catch(next);
  };

  current: RequestHandler = (_req: Request, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization').vary('X-Tenant-ID');
    const context = _req.tenantContext;
    if (!context) {
      next(new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED'));
      return;
    }
    res.json(context);
  };
}
