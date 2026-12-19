import { raw, Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { paginate } from '../middlewares/pagination';
import { authMiddleware } from '../middlewares/auth.middleware';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';
import type { PrismaService } from '../services/prisma.service';
import { createIpWindowRateLimitMiddleware } from '../middlewares/public-ip-rate-limit.middleware';
import { requireRole } from '../middlewares/rbac';
import { env } from '../config/env.config';
import { TenantsController } from '../controllers/tenants.controller';
import type { AuditService } from '../services/audit.service';
import type { TenantBrandingService } from '../services/tenants/tenant-branding.service';
import { TENANT_LOGO_MAX_BYTES } from '../services/tenants/tenant-logo.image';
import type { TenantLogoService } from '../services/tenants/tenant-logo.service';
import type { TenantProvisioningService } from '../services/tenants/tenant-provisioning.service';
import type { TenantService } from '../services/tenants/tenant.service';
import {
  LocalTenantLogoStorage,
  tenantLogoKey,
  TENANT_LOGO_MIME_TYPE,
  type TenantLogoStorage,
} from '../services/tenants/tenant-logo.storage';
import type { PostgresRateLimiter } from '../services/postgres-rate-limiter.service';
import { AppError } from '../utils/app-error';

const PAYLOAD_TOO_LARGE = 'entity.too.large';
/** Logo budget plus headroom for the text fields of the multipart envelope. */
const MULTIPART_OPTIONS = {
  type: 'multipart/form-data',
  limit: TENANT_LOGO_MAX_BYTES + 16 * 1024,
  inflate: false,
} as const;

type TenantModule = {
  prisma: PrismaService;
  tenantService: TenantService;
  provisioningService: TenantProvisioningService;
  brandingService: TenantBrandingService;
  logoService: TenantLogoService;
  audit: AuditService;
};

// ── Authenticated: workspace discovery ──────────────────────────────────────

/**
 * Lists the tenants of the authenticated user.
 *
 * Mounted before the admin router and without `tenant-context` middleware:
 * when the user has several memberships the tenant is still ambiguous, and
 * this list is exactly what lets the client pick one and send `X-Tenant-Id`.
 */
export function createMyTenantsRouter(options: TenantModule): Router {
  const router = Router();
  const controller = new TenantsController(
    options.tenantService,
    options.provisioningService,
    options.brandingService,
    options.logoService,
    options.audit,
  );
  router.get('/mine', authMiddleware, controller.listMyTenants);
  return router;
}

// ── Public: tenant registration ──────────────────────────────────────────────

export interface PublicTenantsRouterOptions extends TenantModule {
  rateLimiter: PostgresRateLimiter;
  registrationEnabled?: boolean;
  rateLimits?: {
    registerMax: number;
    slugCheckMax: number;
    registerWindowSeconds: number;
    slugCheckWindowSeconds: number;
  };
}

function registrationDisabled(): AppError {
  return new AppError(
    'El registro público de empresas está deshabilitado.',
    503,
    'PUBLIC_REGISTRATION_DISABLED',
  );
}

function requireRegistrationEnabled(isEnabled: boolean): RequestHandler {
  return (_req, _res, next) => {
    next(isEnabled ? undefined : registrationDisabled());
  };
}

/** express.raw raises a body-parser error for oversized bodies; map it to the documented 413. */
const multipartError: ErrorRequestHandler = (err: unknown, _req, _res, next) => {
  const type = (err as { type?: string } | undefined)?.type;
  if (type === PAYLOAD_TOO_LARGE) return next(tooLargeError());
  if (type === 'encoding.unsupported') {
    return next(
      new AppError('Compressed multipart bodies are not accepted', 415, 'UNSUPPORTED_ENCODING'),
    );
  }
  next(err);
};

function tooLargeError(): AppError {
  return new AppError(
    `La solicitud supera el límite de ${TENANT_LOGO_MAX_BYTES / 1024 / 1024} MB.`,
    413,
    'TENANT_LOGO_TOO_LARGE',
  );
}

export function createPublicTenantsRouter(options: PublicTenantsRouterOptions): Router {
  const router = Router();
  const controller = new TenantsController(
    options.tenantService,
    options.provisioningService,
    options.brandingService,
    options.logoService,
    options.audit,
  );
  const isEnabled = options.registrationEnabled ?? env.PUBLIC_TENANT_REGISTRATION_ENABLED;
  const limits = options.rateLimits ?? {
    registerMax: env.PUBLIC_TENANT_REGISTRATION_RATE_LIMIT_MAX,
    slugCheckMax: env.PUBLIC_TENANT_SLUG_CHECK_RATE_LIMIT_MAX,
    registerWindowSeconds: env.PUBLIC_TENANT_REGISTRATION_RATE_LIMIT_WINDOW_SECONDS,
    slugCheckWindowSeconds: env.PUBLIC_TENANT_SLUG_CHECK_RATE_LIMIT_WINDOW_SECONDS,
  };
  const resolveIp = (req: Parameters<RequestHandler>[0]) => req.socket.remoteAddress ?? 'unknown';

  router.get(
    '/check-slug',
    requireRegistrationEnabled(isEnabled),
    createIpWindowRateLimitMiddleware(options.rateLimiter, {
      scope: 'public_tenant_slug_check',
      windowSeconds: limits.slugCheckWindowSeconds,
      resolveIp,
      max: limits.slugCheckMax,
    }),
    controller.checkSlug,
  );
  router.post(
    '/',
    requireRegistrationEnabled(isEnabled),
    createIpWindowRateLimitMiddleware(options.rateLimiter, {
      scope: 'public_tenant_registration',
      windowSeconds: limits.registerWindowSeconds,
      resolveIp,
      max: limits.registerMax,
    }),
    raw(MULTIPART_OPTIONS),
    controller.register,
  );
  router.post(
    '/resend-invitation',
    requireRegistrationEnabled(isEnabled),
    createIpWindowRateLimitMiddleware(options.rateLimiter, {
      scope: 'public_tenant_resend_invitation',
      windowSeconds: limits.registerWindowSeconds,
      resolveIp,
      max: limits.registerMax,
    }),
    controller.resendOwnerInvitation,
  );
  router.use(multipartError);
  return router;
}

/**
 * Owner-facing endpoints. The tenant is always resolved from the authenticated
 * user in PostgreSQL; no tenant id is accepted from the client.
 */
export function createOwnerTenantsRouter(options: TenantModule): Router {
  const router = Router();
  const controller = new TenantsController(
    options.tenantService,
    options.provisioningService,
    options.brandingService,
    options.logoService,
    options.audit,
  );
  router.use(authMiddleware);
  router.use(createTenantContextMiddleware(options.prisma));
  router.get('/tenant', controller.getOwnerContext);
  router.put('/tenant/branding', raw(MULTIPART_OPTIONS), controller.saveOwnerBranding);
  router.use(multipartError);
  return router;
}

/**
 * Serves locally stored logos (`TENANT_LOGO_STORAGE_DRIVER=local`). With the GCS
 * driver the public URL points at the bucket and this router answers 404.
 */
export function createTenantLogoPublicRouter(
  storage: TenantLogoStorage,
  branding: Pick<TenantBrandingService, 'hasLogo'>,
): Router {
  const router = Router();
  if (!(storage instanceof LocalTenantLogoStorage)) return router;
  router.get('/tenants/:id/branding/:asset.webp', (req, res, next) => {
    const key = tenantLogoKey(req.params.id, req.params.asset);
    void (async () => {
      if (!(await branding.hasLogo(req.params.id, key))) throw AppError.notFound();
      const bytes = await storage.read(key);
      if (bytes === undefined) throw AppError.notFound();
      res
        .set('Cache-Control', 'no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .type(TENANT_LOGO_MIME_TYPE)
        .send(bytes);
    })().catch(next);
  });
  return router;
}

// ── Admin: platform operators (SUPER_ADMIN) ──────────────────────────────────

export function createTenantsRouter(options: TenantModule): Router {
  const router = Router();
  const controller = new TenantsController(
    options.tenantService,
    options.provisioningService,
    options.brandingService,
    options.logoService,
    options.audit,
  );

  router.use(authMiddleware, requireRole(['SUPER_ADMIN']));
  router.use(createTenantContextMiddleware(options.prisma, { allowPlatformAdminSystem: true }));
  router.get('/', paginate(), controller.list);
  router.post('/', raw(MULTIPART_OPTIONS), controller.create);
  router.get('/:id', controller.get);
  router.patch('/:id', controller.update);
  router.patch('/:id/status', controller.updateStatus);
  router.get('/:id/branding', controller.getBranding);
  router.patch('/:id/branding', controller.updateBranding);
  router.put('/:id/branding/logo', raw(MULTIPART_OPTIONS), controller.uploadLogo);
  router.delete('/:id/branding/logo', controller.deleteLogo);
  router.use(multipartError);
  return router;
}
