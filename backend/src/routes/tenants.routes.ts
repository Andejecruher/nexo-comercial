import { raw, Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import { paginate } from '../middlewares/pagination';
import { authMiddleware } from '../middlewares/auth.middleware';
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
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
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
  tenantService: TenantService;
  provisioningService: TenantProvisioningService;
  brandingService: TenantBrandingService;
  logoService: TenantLogoService;
  audit: AuditService;
  capabilities?: TenantCapabilityService;
};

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
  router.get('/tenant', controller.getOwnerContext);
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
        // Branding images are embedded by the frontend origin and by the
        // public storefront; `same-origin` would block both.
        .set('Cross-Origin-Resource-Policy', 'cross-origin')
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
  router.get('/', paginate(), controller.list);
  router.post('/', raw(MULTIPART_OPTIONS), controller.create);
  router.get('/:id', controller.get);
  router.patch('/:id', controller.update);
  router.patch('/:id/status', controller.updateStatus);
  router.get('/:id/branding', controller.getBranding);
  router.patch('/:id/branding', controller.updateBranding);
  router.put('/:id/branding/logo', raw(MULTIPART_OPTIONS), controller.uploadLogo);
  router.delete('/:id/branding/logo', controller.deleteLogo);

  // ── Per-tenant capabilities (ADR-002) ──────────────────────────────────────
  // Platform-admin only: a tenant Owner can never enable a commercial
  // capability. These endpoints expose capability state, never tenant data.
  const capabilities = options.capabilities;
  const requireCapabilityAdmin = (): TenantCapabilityService => {
    if (!capabilities) {
      throw new AppError('Capability administration unavailable', 503, 'CAPABILITY_ADMIN_UNAVAILABLE');
    }
    return capabilities;
  };

  router.get('/:id/capabilities', (req, res, next) => {
    void (async () => {
      const tenantId = z.string().uuid().parse(req.params.id);
      res.json({ capabilities: await requireCapabilityAdmin().listForTenant(tenantId) });
    })().catch(next);
  });

  router.put('/:id/capabilities/:capability', (req, res, next) => {
    void (async () => {
      const { id, capability } = z
        .object({ id: z.string().uuid(), capability: z.string().min(1).max(64) })
        .parse(req.params);
      const body = z
        .object({ enabled: z.boolean(), reason: z.string().trim().max(500).optional() })
        .strict()
        .parse(req.body);
      if (!req.user) throw AppError.unauthorized();
      res.json(
        await requireCapabilityAdmin().setEnabled({
          tenantId: id,
          capability,
          enabled: body.enabled,
          actorUserId: req.user.id,
          ...(body.reason ? { reason: body.reason } : {}),
        }),
      );
    })().catch(next);
  });

  router.use(multipartError);
  return router;
}
