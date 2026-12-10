import { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

const TenantIdSchema = z.string().uuid();

function missingContext(): AppError {
  return new AppError('X-Tenant-ID is required', 400, 'TENANT_CONTEXT_REQUIRED');
}

function invalidContext(): AppError {
  return new AppError('Invalid tenant context', 400, 'INVALID_TENANT_CONTEXT');
}

export function resolveTenantContext(contexts: TenantContextService): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    _res.set('Cache-Control', 'private, no-store').vary('Authorization').vary('X-Tenant-ID');
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    const requestedTenantId = req.headers['x-tenant-id'];
    if (typeof requestedTenantId !== 'string' || requestedTenantId.length === 0) {
      next(missingContext());
      return;
    }
    const parsedTenantId = TenantIdSchema.safeParse(requestedTenantId);
    if (!parsedTenantId.success) {
      next(invalidContext());
      return;
    }

    void contexts
      .resolveForUser(req.user.id, parsedTenantId.data)
      .then((context) => {
        req.tenantContext = context;
        next();
      })
      .catch(next);
  };
}

export function requireTenantPermission(permission: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const context = req.tenantContext;
    if (!context) {
      next(new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED'));
      return;
    }
    if (!context.permissions.includes(permission)) {
      next(new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED'));
      return;
    }
    next();
  };
}
