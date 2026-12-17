import { Router, type RequestHandler } from 'express';
import { z, ZodError } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/rbac';
import type { EmailService } from '../services/email/email.service';
import { PlatformAdminService } from '../services/tenants/platform-admin.service';
import { AppError, ValidationError } from '../utils/app-error';

/**
 * Phase 3 platform administration API (`/platform/*`).
 *
 * Separate from `/tenants` (which owns tenant CRUD, branding and
 * capabilities): this router owns the central-operator surfaces that need
 * the persisted membership/role/budget/usage/credential/audit models.
 * The backend is the authorization boundary: `requireRole(['SUPER_ADMIN'])`.
 * Tenant accounts always receive 403 here.
 */

const handle =
  (fn: (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => Promise<void>): RequestHandler =>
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

function actorId(req: { user?: { id: string } }): string {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}

const uuidParam = z.object({ id: z.string().uuid() });
const tenantScoped = z.object({
  id: z.string().uuid(),
  membershipId: z.string().uuid().optional(),
  roleId: z.string().uuid().optional(),
  policyId: z.string().uuid().optional(),
});

const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const membershipStatusIn = z.enum(['pending', 'active', 'inactive', 'suspended']);

export function createPlatformAdminRouter(options: {
  prisma: PrismaClient;
  email?: Pick<EmailService, 'send'>;
  service?: PlatformAdminService;
}): Router {
  const router = Router();
  const service = options.service ?? new PlatformAdminService(options.prisma, options.email);

  router.use(authMiddleware, requireRole(['SUPER_ADMIN']));

  router.get('/summary', handle(async (_req, res) => {
    res.json(await service.summary());
  }));

  router.get('/users', handle(async (req, res) => {
    const query = z.object({ search: z.string().trim().max(120).optional() }).merge(pagination).parse(req.query);
    res.json(await service.listUsers({ search: query.search, limit: query.limit, offset: query.offset }));
  }));

  router.get('/tenant-permissions', handle(async (_req, res) => {
    res.json({ permissions: await service.permissionCatalogue() });
  }));

  router.get('/budget-catalogues', (_req, res) => {
    res.json(service.catalogues());
  });

  router.get('/usage', handle(async (req, res) => {
    const query = z
      .object({
        tenantId: z.string().uuid().optional(),
        operation: z.string().trim().max(64).optional(),
        unit: z.string().trim().max(64).optional(),
      })
      .merge(pagination)
      .parse(req.query);
    res.json(await service.listUsage({ tenantId: query.tenantId, operation: query.operation, unit: query.unit, limit: query.limit, offset: query.offset }));
  }));

  router.get('/provider-credentials', handle(async (req, res) => {
    const query = z
      .object({
        tenantId: z.string().uuid().optional(),
        providerId: z.string().trim().max(64).optional(),
      })
      .merge(pagination)
      .parse(req.query);
    res.json(await service.listProviderCredentials({ tenantId: query.tenantId, providerId: query.providerId, limit: query.limit, offset: query.offset }));
  }));

  router.get('/audit-logs', handle(async (req, res) => {
    const query = z
      .object({
        tenantId: z.string().uuid().optional(),
        actorId: z.string().uuid().optional(),
        action: z.string().trim().max(120).optional(),
        targetType: z.string().trim().max(80).optional(),
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
      })
      .merge(pagination)
      .parse(req.query);
    res.json(await service.listAuditLogs({
      tenantId: query.tenantId, actorId: query.actorId, action: query.action,
      targetType: query.targetType,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      limit: query.limit, offset: query.offset,
    }));
  }));

  // ── Tenant-scoped administration ───────────────────────────────────────────

  router.get('/tenants/:id/memberships', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json(await service.listMemberships(id));
  }));

  router.post('/tenants/:id/memberships', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = z
      .object({
        email: z.string().trim().max(254),
        fullName: z.string().trim().min(1).max(255).optional(),
        roleIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .strict()
      .parse(req.body);
    res.status(201).json(await service.inviteMember(id, body, actorId(req)));
  }));

  router.post('/tenants/:id/memberships/:membershipId/resend-invitation', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    res.json(await service.resendMemberInvitation(params.id, params.membershipId!, actorId(req)));
  }));

  router.patch('/tenants/:id/memberships/:membershipId/status', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    const body = z
      .object({
        status: membershipStatusIn,
        reason: z.string().trim().min(1).max(500).optional(),
      })
      .strict()
      .parse(req.body);
    res.json(await service.setMembershipStatus(params.id, params.membershipId!, body, actorId(req)));
  }));

  router.put('/tenants/:id/memberships/:membershipId/roles/:roleId', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    res.json(await service.assignRole(params.id, params.membershipId!, params.roleId!, actorId(req), true));
  }));

  router.delete('/tenants/:id/memberships/:membershipId/roles/:roleId', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    res.json(await service.assignRole(params.id, params.membershipId!, params.roleId!, actorId(req), false));
  }));

  router.get('/tenants/:id/roles', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json({ roles: await service.listRoles(id) });
  }));

  router.post('/tenants/:id/roles', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = z
      .object({
        name: z.string().trim().min(1).max(50),
        description: z.string().trim().max(255).optional(),
        permissionSlugs: z.array(z.string().trim().max(120)).max(100).optional(),
      })
      .strict()
      .parse(req.body);
    res.status(201).json(await service.createRole(id, body, actorId(req)));
  }));

  router.patch('/tenants/:id/roles/:roleId', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    const body = z
      .object({
        name: z.string().trim().min(1).max(50).optional(),
        description: z.string().trim().max(255).nullable().optional(),
        permissionSlugs: z.array(z.string().trim().max(120)).max(100).optional(),
      })
      .strict()
      .parse(req.body);
    res.json(await service.updateRole(params.id, params.roleId!, body, actorId(req)));
  }));

  router.get('/tenants/:id/budget-policies', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    res.json({ policies: await service.listBudgetPolicies(id) });
  }));

  router.post('/tenants/:id/budget-policies', handle(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = z
      .object({
        providerId: z.string().trim().max(64).nullable().optional(),
        operation: z.string().trim().min(1).max(64),
        unit: z.string().trim().min(1).max(64),
        periodKind: z.enum(['daily', 'monthly']),
        limitAmount: z.union([z.string(), z.number()]),
        effectiveFrom: z.string().datetime().optional(),
        effectiveUntil: z.string().datetime().nullable().optional(),
        status: z.enum(['active', 'disabled']).optional(),
      })
      .strict()
      .parse(req.body);
    res.status(201).json(await service.createBudgetPolicy(id, body, actorId(req)));
  }));

  router.post('/tenants/:id/budget-policies/:policyId/disable', handle(async (req, res) => {
    const params = tenantScoped.parse(req.params);
    res.json(await service.disableBudgetPolicy(params.id, params.policyId!, actorId(req)));
  }));

  return router;
}
