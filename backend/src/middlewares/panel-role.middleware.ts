import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PanelRole } from '../types/auth.types';
import { ForbiddenError, UnauthorizedError } from '../utils/app-error';

/**
 * Roles that belong to the platform panel. Tenant Owners are intentionally not
 * in this list: they authenticate with the same JWT but have no operational
 * roles, so every panel-only surface must deny them by default.
 */
export const PANEL_ACCESS_ROLES: ReadonlySet<PanelRole> = new Set<PanelRole>([
  'SUPER_ADMIN',
  'TENANT_ADMIN',
  'COORDINADOR',
  'CAPTURISTA',
  'OPERADOR_CHAT',
  'LIDER',
]);

export function hasPanelAccess(roles: readonly string[] | undefined): boolean {
  return (roles ?? []).some((role) => PANEL_ACCESS_ROLES.has(role as PanelRole));
}

/**
 * Default-deny guard for endpoints protected only by `authMiddleware`.
 * Existing panel users keep working; tenant Owners (no panel roles) receive 403.
 */
export function requirePanelRole(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (req.user.isPlatformAdmin === true) {
      next();
      return;
    }
    if (!hasPanelAccess(req.user.roles)) {
      next(new ForbiddenError('Access denied. Panel role required.'));
      return;
    }
    next();
  };
}
