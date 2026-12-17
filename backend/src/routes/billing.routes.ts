import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z, ZodError } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/rbac';
import { resolveTenantContext } from '../middlewares/tenant-context.middleware';
import { AppError, ValidationError } from '../utils/app-error';
import type { TenantProvisioningService } from '../services/tenants/tenant-provisioning.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import {
  BillingPlansService,
  serializePlan,
} from '../services/billing/billing-plans.service';
import {
  BillingSubscriptionsService,
  serializeSubscription,
} from '../services/billing/billing-subscriptions.service';
import { CheckoutService } from '../services/billing/checkout.service';
import { evaluateCommercialAccess } from '../services/billing/commercial-access';
import type { PostgresRateLimiter } from '../services/postgres-rate-limiter.service';
import { createIpWindowRateLimitMiddleware } from '../middlewares/public-ip-rate-limit.middleware';

/**
 * Phase 4 billing HTTP surface.
 * - Public: published plans + server-priced checkout + guarded local fake pay.
 * - Platform (`/platform/billing/*`): SUPER_ADMIN only, like Phase 3.
 * - Tenant (`/tenant/billing/*`): workspace context derives the tenant;
 *   contract mutations additionally require tenant ownership.
 */

const handle =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res).catch((error: unknown) => {
      if (error instanceof ZodError) {
        next(
          new ValidationError(
            'Datos inválidos',
            error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
          ),
        );
        return;
      }
      next(error);
    });
  };

const actorId = (req: Request): string => {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
};

const uuidParam = z.object({ id: z.string().uuid() });
const planVersionParams = z.object({ id: z.string().uuid(), versionId: z.string().uuid() });
const subscriptionParams = z.object({ id: z.string().uuid() });
const tenantParam = z.object({ tenantId: z.string().uuid() });

function idempotencyKey(req: Request): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.trim().length < 8 || key.trim().length > 128) {
    throw new AppError('Idempotency-Key header is required', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }
  return key.trim();
}

const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export interface BillingRouters {
  publicRouter: Router;
  platformRouter: Router;
  tenantRouter: Router;
}

export function createBillingRouters(options: {
  prisma: PrismaClient;
  provisioning: Pick<TenantProvisioningService, 'provision'>;
  contexts: TenantContextService;
  publicRateLimiter?: PostgresRateLimiter;
}): BillingRouters {
  const { prisma } = options;
  const plans = new BillingPlansService(prisma);
  const subscriptions = new BillingSubscriptionsService(prisma);
  const checkout = new CheckoutService(prisma, options.provisioning);

  // ── Public ──────────────────────────────────────────────────────────────
  const publicRouter = Router();
  if (options.publicRateLimiter) {
    publicRouter.use(
      createIpWindowRateLimitMiddleware(options.publicRateLimiter, {
        scope: 'public_billing',
        windowSeconds: 60,
        resolveIp: (req) => req.socket.remoteAddress ?? 'unknown',
        max: 60,
      }),
    );
  }

  publicRouter.get('/plans', handle(async (_req, res) => {
    res.json({ plans: await plans.listPublicPlans() });
  }));

  publicRouter.post('/checkouts', handle(async (req, res) => {
    const created = await checkout.createCheckout(req.body, idempotencyKey(req));
    res.status(201).json(created);
  }));

  publicRouter.get('/checkouts/:id', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json(await checkout.getCheckout(id, idempotencyKey(req)));
  }));

  publicRouter.post('/checkouts/:id/fake-payment', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json(await checkout.simulateFakePayment(id, idempotencyKey(req), req.body));
  }));

  // ── Platform administration ─────────────────────────────────────────────
  const platformRouter = Router();
  platformRouter.use(authMiddleware, requireRole(['SUPER_ADMIN']));

  platformRouter.get('/plans', handle(async (_req, res) => {
    res.json({ plans: (await plans.listPlans()).map(serializePlan) });
  }));

  platformRouter.post('/plans', handle(async (req, res) => {
    res.status(201).json(serializePlan(await plans.createPlan(req.body, actorId(req))));
  }));

  platformRouter.patch('/plans/:id', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json(serializePlan(await plans.updatePlan(id, req.body, actorId(req))));
  }));

  platformRouter.post('/plans/:id/archive', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json(serializePlan(await plans.archivePlan(id, actorId(req))));
  }));

  platformRouter.post('/plans/:id/versions', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.status(201).json(serializePlan(await plans.createDraftVersion(id, req.body ?? {}, actorId(req))));
  }));

  platformRouter.patch('/plans/:id/versions/:versionId', handle(async (req, res) => {
    const params = planVersionParams.parse(req.params);
    res.json(serializePlan(await plans.saveDraftVersion(params.id, params.versionId, req.body, actorId(req))));
  }));

  platformRouter.post('/plans/:id/versions/:versionId/publish', handle(async (req, res) => {
    const params = planVersionParams.parse(req.params);
    res.json(serializePlan(await plans.publishVersion(params.id, params.versionId, actorId(req))));
  }));

  platformRouter.get('/subscriptions', handle(async (req, res) => {
    const query = z
      .object({
        status: z.enum(['pending', 'trialing', 'active', 'past_due', 'canceled', 'expired']).optional(),
        search: z.string().trim().max(120).optional(),
        tenantId: z.string().uuid().optional(),
      })
      .merge(pagination)
      .parse(req.query);
    res.json(await subscriptions.listSubscriptions({ ...query }));
  }));

  platformRouter.get('/subscriptions/:id', handle(async (req, res) => {
    const { id } = subscriptionParams.parse(req.params);
    const sub = await subscriptions.getSubscription(id);
    const [payments, invoices] = await Promise.all([
      subscriptions.listTenantPayments(sub.tenantId),
      subscriptions.listTenantInvoices(sub.tenantId),
    ]);
    res.json({ subscription: serializeSubscription(sub), payments, invoices });
  }));

  platformRouter.post('/tenants/:tenantId/subscriptions', handle(async (req, res) => {
    const { tenantId } = tenantParam.parse(req.params);
    const sub = await subscriptions.assignSubscription(tenantId, req.body, actorId(req));
    res.status(201).json(serializeSubscription(await subscriptions.getSubscription(sub.id)));
  }));

  platformRouter.post('/subscriptions/maintenance', handle(async (req, res) => {
    const body = z.object({ at: z.string().datetime().optional() }).strict().parse(req.body ?? {});
    res.json(await subscriptions.runMaintenance(body.at ? new Date(body.at) : new Date(), actorId(req)));
  }));

  platformRouter.post('/subscriptions/:id/cancel', handle(async (req, res) => {
    const { id } = subscriptionParams.parse(req.params);
    res.json(serializeSubscription(await subscriptions.cancelSubscription(id, req.body, actorId(req))));
  }));

  platformRouter.post('/subscriptions/:id/change-plan', handle(async (req, res) => {
    const { id } = subscriptionParams.parse(req.params);
    res.json(serializeSubscription(await subscriptions.schedulePlanChange(id, req.body, actorId(req))));
  }));

  platformRouter.post('/subscriptions/:id/simulate-renewal', handle(async (req, res) => {
    const { id } = subscriptionParams.parse(req.params);
    res.json(serializeSubscription(await subscriptions.simulateRenewal(id, req.body, actorId(req))));
  }));

  // ── Tenant workspace ────────────────────────────────────────────────────
  const tenantRouter = Router();
  tenantRouter.use(authMiddleware, resolveTenantContext(options.contexts));

  const requireOwner: RequestHandler = (req, _res, next) => {
    const context = req.tenantContext;
    if (!context) return next(new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED'));
    void prisma.tenant
      .findUnique({ where: { id: context.tenantId }, select: { ownerId: true } })
      .then((tenant) => {
        if (!tenant || tenant.ownerId !== context.userId) {
          next(new AppError('Only the tenant owner can manage the commercial contract', 403, 'TENANT_OWNER_REQUIRED'));
          return;
        }
        next();
      })
      .catch(next);
  };

  tenantRouter.get('/subscription', handle(async (req, res) => {
    const context = req.tenantContext!;
    const tenant = await prisma.tenant.findUnique({
      where: { id: context.tenantId },
      select: { ownerId: true },
    });
    const canManage = tenant?.ownerId === context.userId;
    const sub = await subscriptions.getByTenant(context.tenantId);
    const [payments, invoices, commercial] = await Promise.all([
      subscriptions.listTenantPayments(context.tenantId),
      subscriptions.listTenantInvoices(context.tenantId),
      evaluateCommercialAccess(prisma, context.tenantId),
    ]);
    res.json({
      subscription: sub ? serializeSubscription(sub, canManage) : null,
      canManage,
      commercial,
      payments,
      invoices,
    });
  }));

  tenantRouter.post('/subscription/cancel', requireOwner, handle(async (req, res) => {
    const context = req.tenantContext!;
    const sub = await subscriptions.getByTenant(context.tenantId);
    if (!sub) throw new AppError('Subscription not found', 404, 'SUBSCRIPTION_NOT_FOUND');
    const updated = await subscriptions.cancelSubscription(sub.id, req.body, context.userId);
    res.json(serializeSubscription(updated));
  }));

  tenantRouter.post('/subscription/change-plan', requireOwner, handle(async (req, res) => {
    const context = req.tenantContext!;
    const sub = await subscriptions.getByTenant(context.tenantId);
    if (!sub) throw new AppError('Subscription not found', 404, 'SUBSCRIPTION_NOT_FOUND');
    const updated = await subscriptions.schedulePlanChange(sub.id, req.body, context.userId, context.tenantId);
    res.json(serializeSubscription(updated));
  }));

  return { publicRouter, platformRouter, tenantRouter };
}
