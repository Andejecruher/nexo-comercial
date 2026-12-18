/**
 * Middleware de contexto de tenant para requests autenticados (Paso 4).
 *
 * Debe montarse DESPUÉS de `authMiddleware` y ANTES de las rutas de negocio.
 * Resuelve el tenant (header `X-Tenant-Id`, claim del token o membresía activa),
 * lo expone en `req.tenantId` y ejecuta el resto de la cadena dentro de
 * `runWithTenant`, habilitando la extensión Prisma de aislamiento.
 *
 * Montado en las rutas protegidas después de la autenticación (Paso 5).
 */
import type { NextFunction, Request, Response, RequestHandler } from 'express';
import { runAsSystem, runWithTenant, TenantSecurityError } from '../database/tenant-context';
import {
  resolveTenantForRequest,
  type TenantResolverClient,
  type TenantResolverOptions,
} from '../services/tenants/tenant-resolver.service';

/** Extrae y normaliza el header `X-Tenant-Id` de la request. */
export function getTenantIdHeader(req: Pick<Request, 'headers'>): string | null {
  const raw = req.headers['x-tenant-id'];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw)) {
    for (const value of raw) {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

const PLATFORM_ADMIN_ROLES = new Set(['SUPER_ADMIN', 'super-admin']);

function isPlatformAdmin(user: { roles?: string[] }): boolean {
  return (user.roles ?? []).some((role) => PLATFORM_ADMIN_ROLES.has(role));
}

async function resolveAndContinue(
  prisma: TenantResolverClient,
  options: TenantContextMiddlewareOptions,
  req: Request,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user;
    if (!user) {
      throw new TenantSecurityError(
        'Authentication is required before resolving tenant context',
        'TENANT_CONTEXT_MISSING',
        401,
      );
    }

    const headerTenantId = getTenantIdHeader(req);
    const claimTenantId = user.tenantId ?? null;

    // La administración de plataforma no pertenece a un tenant: opera sobre
    // varios (listar, crear, editar branding). Sin header/claim explícito se
    // ejecuta en modo sistema; con un tenant explícito se valida membresía.
    if (
      options.allowPlatformAdminSystem === true &&
      isPlatformAdmin(user) &&
      headerTenantId === null &&
      claimTenantId === null
    ) {
      runAsSystem(() => next(), 'tenant-context:platform-admin');
      return;
    }

    const resolved = await resolveTenantForRequest(
      prisma,
      {
        userId: user.id,
        headerTenantId,
        claimTenantId,
      },
      options,
    );

    req.tenantId = resolved.tenantId;
    user.tenantId = resolved.tenantId;

    // Propaga el contexto ALS a toda la cadena de handlers de la request.
    runWithTenant(resolved.tenantId, () => next());
  } catch (err) {
    next(err);
  }
}

export interface TenantContextMiddlewareOptions extends TenantResolverOptions {
  /**
   * Rutas de administración de plataforma: un SUPER_ADMIN sin header/claim
   * corre en modo sistema en lugar de exigir membresía. Deshabilitado por
   * defecto para que las rutas de negocio sigan siendo fail-closed.
   */
  allowPlatformAdminSystem?: boolean;
}

export function createTenantContextMiddleware(
  prisma: TenantResolverClient,
  options: TenantContextMiddlewareOptions = {},
): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    void resolveAndContinue(prisma, options, req, next);
  };
}
