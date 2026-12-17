import { createHash, randomBytes, randomUUID } from 'crypto';
import {
  Prisma,
  TenantMembershipStatus,
  TenantStatus,
  type PrismaClient,
} from '@prisma/client';
import { AppError, NotFoundError } from '../../utils/app-error';
import { hashPassword } from '../../utils/password.util';
import { env } from '../../config/env.config';
import { enqueueAuthorizationInvalidation } from '../authorization/authorization-invalidation.service';
import {
  generateInvitationToken,
  hashInvitationToken,
  buildActivationUrl,
} from '../invitations/invitation-token';
import { formatExpiration } from '../email/format';
import type { EmailService } from '../email/email.service';
import {
  MAX_RESOURCE_BUDGET_QUANTITY,
  RESOURCE_BUDGET_OPERATIONS,
  RESOURCE_BUDGET_UNITS,
  isResourceBudgetOperation,
  isResourceBudgetUnit,
} from '../budgets/resource-budget.catalog';
import {
  TENANT_OWNER_ROLE,
  TENANT_ASSIGNABLE_PERMISSION_SLUGS,
} from '../../repositories/tenant-membership.repository';
import { normalizeTenantSlug, TenantEmailSchema } from './tenant.contract';

/**
 * Phase 3 — platform administration read/write use cases.
 *
 * Every method here is reached only through the SUPER_ADMIN-guarded platform
 * router. Mutations write the change, an append-only audit row and the
 * distributed authorization invalidation in the SAME transaction.
 * No secrets (password hashes, credential secret references, tokens) ever
 * leave through these DTOs.
 */

type Db = PrismaClient;

const notFound = (what: string) => new NotFoundError(`${what} not found`);
const conflict = (code: string, message: string) => new AppError(message, 409, code);
const badRequest = (code: string, message: string) => new AppError(message, 400, code);

function toLimitString(value: bigint): string {
  return value.toString();
}

/** Accepts a decimal string or a safe-integer number; rejects fractional/oversized values. */
export function parseBudgetLimit(value: unknown): bigint {
  let parsed: bigint;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw badRequest('INVALID_BUDGET_LIMIT', 'limitAmount must be an exact integer');
    parsed = BigInt(value);
  } else if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    parsed = BigInt(value.trim());
  } else if (typeof value === 'bigint') {
    parsed = value;
  } else {
    throw badRequest('INVALID_BUDGET_LIMIT', 'limitAmount must be an exact integer');
  }
  if (parsed <= 0n || parsed > MAX_RESOURCE_BUDGET_QUANTITY) {
    throw badRequest('INVALID_BUDGET_LIMIT', 'limitAmount is out of the supported range');
  }
  return parsed;
}

function auditInTx(tx: Prisma.TransactionClient, entry: {
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
}): Promise<unknown> {
  return tx.auditLog.create({
    data: {
      actorId: entry.actorId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

const MEMBERSHIP_TRANSITIONS: Record<string, TenantMembershipStatus[]> = {
  pending: ['active', 'inactive', 'suspended'],
  active: ['inactive', 'suspended'],
  inactive: ['active', 'suspended'],
  suspended: ['active', 'inactive'],
};

export class PlatformAdminService {
  constructor(
    private readonly prisma: Db,
    private readonly email?: Pick<EmailService, 'send'>,
  ) {}

  private async requireTenant(tenantId: string): Promise<{ id: string; name: string; ownerId: string | null }> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, name: true, ownerId: true },
    });
    if (!tenant) throw notFound('Tenant');
    return tenant;
  }

  // ── Dashboard ──────────────────────────────────────────────────────────────

  async summary() {
    const [byStatus, totalUsers, activeMemberships, capabilityGroups, usageByUnit, recentTenants, recentAudit] =
      await Promise.all([
        this.prisma.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
        this.prisma.user.count(),
        this.prisma.tenantMembership.count({ where: { status: TenantMembershipStatus.active } }),
        this.prisma.tenantCapability.groupBy({
          by: ['capability'],
          where: { enabled: true },
          _count: { _all: true },
        }),
        this.prisma.resourceBudgetPeriod.groupBy({
          by: ['unit'],
          _sum: { consumedAmount: true, reservedAmount: true, uncertainAmount: true, overageAmount: true },
        }),
        this.prisma.tenant.findMany({
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, name: true, slug: true, status: true, createdAt: true },
        }),
        this.prisma.auditLog.findMany({
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true, action: true, targetType: true, targetId: true,
            actorId: true, metadata: true, createdAt: true,
            actor: { select: { id: true, email: true, fullName: true } },
          },
        }),
      ]);
    const counts: Record<TenantStatus, number> = { pending: 0, active: 0, inactive: 0, suspended: 0 };
    for (const row of byStatus) counts[row.status] = row._count._all;
    return {
      tenants: {
        total: byStatus.reduce((sum, row) => sum + row._count._all, 0),
        ...counts,
      },
      users: totalUsers,
      activeMemberships,
      capabilities: capabilityGroups.map((row) => ({ capability: row.capability, enabledTenants: row._count._all })),
      usageByUnit: usageByUnit.map((row) => ({
        unit: row.unit,
        consumed: toLimitString(row._sum.consumedAmount ?? 0n),
        reserved: toLimitString(row._sum.reservedAmount ?? 0n),
        uncertain: toLimitString(row._sum.uncertainAmount ?? 0n),
        overage: toLimitString(row._sum.overageAmount ?? 0n),
      })),
      incidents: { suspendedTenants: counts.suspended, pendingTenants: counts.pending },
      recentTenants,
      recentAudit: recentAudit.map(sanitizeAuditRow),
    };
  }

  // ── Global users ───────────────────────────────────────────────────────────

  async listUsers(params: { search?: string; limit: number; offset: number }) {
    const where: Prisma.UserWhereInput = params.search
      ? {
          OR: [
            { email: { contains: params.search, mode: 'insensitive' } },
            { fullName: { contains: params.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit,
        skip: params.offset,
        select: {
          id: true, email: true, fullName: true, isActive: true, createdAt: true,
          tenantMemberships: {
            select: {
              id: true, tenantId: true, status: true,
              tenant: { select: { slug: true, name: true } },
              tenantRoles: { select: { tenantRole: { select: { slug: true, name: true } } } },
            },
          },
        },
      }),
    ]);
    return {
      total,
      users: rows.map((user) => ({
        id: user.id, email: user.email, fullName: user.fullName, isActive: user.isActive,
        createdAt: user.createdAt,
        memberships: user.tenantMemberships.map((m) => ({
          id: m.id, tenantId: m.tenantId, tenantSlug: m.tenant.slug, tenantName: m.tenant.name,
          status: m.status,
          roles: m.tenantRoles.map((r) => ({ slug: r.tenantRole.slug, name: r.tenantRole.name })),
        })),
      })),
    };
  }

  // ── Memberships ────────────────────────────────────────────────────────────

  async listMemberships(tenantId: string) {
    const tenant = await this.requireTenant(tenantId);
    const rows = await this.prisma.tenantMembership.findMany({
      where: { tenantId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true, tenantId: true, userId: true, status: true, joinedAt: true, createdAt: true,
        user: { select: { id: true, email: true, fullName: true, isActive: true, createdAt: true } },
        tenantRoles: { select: { tenantRole: { select: { id: true, slug: true, name: true } } } },
      },
    });
    const invitations = rows.length
      ? await this.prisma.userInvitation.findMany({
          where: { userId: { in: rows.map((r) => r.userId) } },
          orderBy: { createdAt: 'desc' },
          select: { userId: true, status: true, expiresAt: true },
        })
      : [];
    const latestByUser = new Map<string, { status: string; expiresAt: Date }>();
    for (const inv of invitations) if (!latestByUser.has(inv.userId)) latestByUser.set(inv.userId, inv);
    return {
      ownerId: tenant.ownerId,
      memberships: rows.map((row) => ({
        id: row.id, tenantId: row.tenantId, userId: row.userId,
        status: row.status, joinedAt: row.joinedAt, createdAt: row.createdAt,
        isOwner: tenant.ownerId === row.userId,
        user: row.user,
        roles: row.tenantRoles.map((r) => r.tenantRole),
        invitation: latestByUser.get(row.userId) ?? null,
      })),
    };
  }

  async inviteMember(
    tenantId: string,
    input: { email: string; fullName?: string; roleIds?: string[] },
    actorId: string,
  ) {
    const email = TenantEmailSchema.parse(input.email);
    const roleIds = input.roleIds ?? [];
    const tenant = await this.requireTenant(tenantId);
    let delivery: { invitationId: string; rawToken: string; expiresAt: Date; recipientName: string } | undefined;
    let result: { membershipId: string; userId: string; userCreated: boolean; status: TenantMembershipStatus };
    await this.prisma.$transaction(async (tx) => {
      const roles = roleIds.length
        ? await tx.tenantRole.findMany({ where: { id: { in: roleIds }, tenantId }, select: { id: true } })
        : [];
      if (roles.length !== roleIds.length) throw badRequest('ROLE_NOT_IN_TENANT', 'One or more roles do not belong to this tenant');
      const existingUser = await tx.user.findUnique({ where: { email } });
      let userId: string;
      let userCreated = false;
      let status: TenantMembershipStatus;
      let recipientName = input.fullName ?? '';
      if (existingUser) {
        userId = existingUser.id;
        recipientName = existingUser.fullName ?? '';
        const existing = await tx.tenantMembership.findUnique({
          where: { tenantId_userId: { tenantId, userId } }, select: { id: true },
        });
        if (existing) throw conflict('MEMBERSHIP_EXISTS', 'The user is already a member of this tenant');
        status = existingUser.isActive ? TenantMembershipStatus.active : TenantMembershipStatus.pending;
      } else {
        const fullName = (input.fullName ?? '').trim();
        if (!fullName) throw badRequest('FULL_NAME_REQUIRED', 'fullName is required to invite a new user');
        userId = randomUUID();
        const hashed = await hashPassword(randomBytes(24).toString('base64url'));
        await tx.user.create({ data: { id: userId, email, fullName, hashedPassword: hashed, isActive: false } });
        userCreated = true;
        recipientName = fullName;
        status = TenantMembershipStatus.pending;
        const rawToken = generateInvitationToken();
        const expiresAt = new Date(Date.now() + env.INVITATION_EXPIRATION_MINUTES * 60_000);
        await tx.userInvitation.updateMany({ where: { userId, status: 'pending' }, data: { status: 'revoked', revokedAt: new Date() } });
        const invitation = await tx.userInvitation.create({
          data: { userId, tokenHash: hashInvitationToken(rawToken), expiresAt, createdById: actorId },
        });
        delivery = { invitationId: invitation.id, rawToken, expiresAt, recipientName };
      }
      const membership = await tx.tenantMembership.create({
        data: { tenantId, userId, status, ...(status === TenantMembershipStatus.active ? { joinedAt: new Date() } : {}) },
      });
      if (roleIds.length) {
        await tx.tenantMembershipRole.createMany({
          data: roleIds.map((tenantRoleId) => ({ tenantId, membershipId: membership.id, tenantRoleId })),
        });
      }
      await auditInTx(tx, {
        actorId, action: 'tenant.membership.invite', targetType: 'TenantMembership',
        targetId: membership.id,
        metadata: { tenantId, userId, userCreated, status, roleIds },
      });
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'membership', subjectId: membership.id, tenantId, reason: 'membership.changed',
      });
      result = { membershipId: membership.id, userId, userCreated, status };
    });
    let invitationStatus: string = result!.status === TenantMembershipStatus.active ? 'not_required' : 'pending';
    if (delivery) invitationStatus = await this.deliverInvitation(delivery, tenant.name, email);
    return { ...result!, invitationStatus };
  }

  async resendMemberInvitation(tenantId: string, membershipId: string, actorId: string) {
    const tenant = await this.requireTenant(tenantId);
    const membership = await this.prisma.tenantMembership.findFirst({
      where: { id: membershipId, tenantId },
      select: { id: true, userId: true, status: true, user: { select: { email: true, fullName: true, isActive: true } } },
    });
    if (!membership) throw notFound('Membership');
    if (membership.user.isActive) throw conflict('INVITATION_NOT_REQUIRED', 'The user account is already active');
    const rawToken = generateInvitationToken();
    const expiresAt = new Date(Date.now() + env.INVITATION_EXPIRATION_MINUTES * 60_000);
    const invitation = await this.prisma.$transaction(async (tx) => {
      await tx.userInvitation.updateMany({ where: { userId: membership.userId, status: 'pending' }, data: { status: 'revoked', revokedAt: new Date() } });
      const created = await tx.userInvitation.create({
        data: { userId: membership.userId, tokenHash: hashInvitationToken(rawToken), expiresAt, createdById: actorId },
      });
      await auditInTx(tx, {
        actorId, action: 'tenant.membership.invitation.resend', targetType: 'TenantMembership',
        targetId: membership.id, metadata: { tenantId, userId: membership.userId, invitationId: created.id },
      });
      return created;
    });
    const invitationStatus = await this.deliverInvitation(
      { invitationId: invitation.id, rawToken, expiresAt, recipientName: membership.user.fullName ?? '' },
      tenant.name,
      membership.user.email,
    );
    return { membershipId: membership.id, invitationStatus };
  }

  async setMembershipStatus(
    tenantId: string,
    membershipId: string,
    input: { status: TenantMembershipStatus; reason?: string },
    actorId: string,
  ) {
    const tenant = await this.requireTenant(tenantId);
    const previous = await this.prisma.tenantMembership.findFirst({
      where: { id: membershipId, tenantId }, select: { id: true, userId: true, status: true },
    });
    if (!previous) throw notFound('Membership');
    if (
      tenant.ownerId === previous.userId &&
      input.status !== TenantMembershipStatus.active
    ) {
      throw conflict('OWNER_MEMBERSHIP_PROTECTED', 'The tenant owner membership cannot be suspended or inactivated');
    }
    if (input.status !== previous.status && !MEMBERSHIP_TRANSITIONS[previous.status]?.includes(input.status)) {
      throw conflict('MEMBERSHIP_TRANSITION_INVALID', `Membership cannot move from ${previous.status} to ${input.status}`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.tenantMembership.update({
        where: { id: membershipId },
        data: {
          status: input.status,
          ...(input.status === TenantMembershipStatus.active ? { joinedAt: previous.status === TenantMembershipStatus.active ? undefined : new Date() } : {}),
        },
      });
      await auditInTx(tx, {
        actorId, action: 'tenant.membership.status.change', targetType: 'TenantMembership',
        targetId: membershipId,
        metadata: { tenantId, userId: previous.userId, from: previous.status, to: input.status, ...(input.reason ? { reason: input.reason } : {}) },
      });
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'membership', subjectId: membershipId, tenantId, reason: 'membership.changed',
      });
    });
    return { membershipId, status: input.status };
  }

  async assignRole(tenantId: string, membershipId: string, roleId: string, actorId: string, assign: boolean) {
    const tenant = await this.requireTenant(tenantId);
    const [membership, role] = await Promise.all([
      this.prisma.tenantMembership.findFirst({ where: { id: membershipId, tenantId }, select: { id: true, userId: true } }),
      this.prisma.tenantRole.findFirst({ where: { id: roleId, tenantId }, select: { id: true, slug: true } }),
    ]);
    if (!membership) throw notFound('Membership');
    if (!role) throw badRequest('ROLE_NOT_IN_TENANT', 'The role does not belong to this tenant');
    if (!assign && tenant.ownerId === membership.userId && role.slug === TENANT_OWNER_ROLE.slug) {
      throw conflict('OWNER_ROLE_PROTECTED', 'The owner role cannot be removed from the tenant owner');
    }
    await this.prisma.$transaction(async (tx) => {
      if (assign) {
        await tx.tenantMembershipRole.upsert({
          where: { tenantId_membershipId_tenantRoleId: { tenantId, membershipId, tenantRoleId: roleId } },
          update: {}, create: { tenantId, membershipId, tenantRoleId: roleId },
        });
      } else {
        await tx.tenantMembershipRole.deleteMany({ where: { tenantId, membershipId, tenantRoleId: roleId } });
      }
      await auditInTx(tx, {
        actorId, action: assign ? 'tenant.membership.role.assign' : 'tenant.membership.role.remove',
        targetType: 'TenantMembership', targetId: membershipId,
        metadata: { tenantId, userId: membership.userId, roleId, roleSlug: role.slug },
      });
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'membership', subjectId: membershipId, tenantId, reason: 'membership.changed',
      });
    });
    return { membershipId, roleId, assigned: assign };
  }

  // ── Tenant roles ───────────────────────────────────────────────────────────

  async permissionCatalogue() {
    const rows = await this.prisma.permission.findMany({
      where: { isActive: true, slug: { startsWith: 'tenant.' } },
      orderBy: { slug: 'asc' },
      select: { id: true, slug: true, name: true, module: true, description: true },
    });
    return rows;
  }

  private async resolveTenantPermissions(slugs: string[]): Promise<{ id: string; slug: string }[]> {
    const unique = [...new Set(slugs)];
    if (!unique.length) return [];
    const rows = await this.prisma.permission.findMany({
      where: { slug: { in: unique }, isActive: true },
      select: { id: true, slug: true },
    });
    const allowed = new Set([...TENANT_ASSIGNABLE_PERMISSION_SLUGS]);
    const invalid = rows.filter((r) => !allowed.has(r.slug) && !r.slug.startsWith('tenant.'));
    if (rows.length !== unique.length || invalid.length) {
      throw badRequest('INVALID_TENANT_PERMISSION', 'One or more permissions are not assignable tenant permissions');
    }
    return rows;
  }

  async listRoles(tenantId: string) {
    await this.requireTenant(tenantId);
    const rows = await this.prisma.tenantRole.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
      select: {
        id: true, tenantId: true, name: true, slug: true, description: true, createdAt: true, updatedAt: true,
        permissions: { select: { permission: { select: { slug: true } } } },
        _count: { select: { memberships: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id, tenantId: r.tenantId, name: r.name, slug: r.slug, description: r.description,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
      isOwnerRole: r.slug === TENANT_OWNER_ROLE.slug,
      memberCount: r._count.memberships,
      permissions: r.permissions.map((p) => p.permission.slug).sort(),
    }));
  }

  async createRole(tenantId: string, input: { name: string; description?: string; permissionSlugs?: string[] }, actorId: string) {
    await this.requireTenant(tenantId);
    const name = input.name.trim();
    if (!name || name.length > 50) throw badRequest('INVALID_ROLE_NAME', 'Role name must be 1–50 characters');
    const slug = normalizeTenantSlug(name);
    if (!slug || slug.length > 80) throw badRequest('INVALID_ROLE_NAME', 'Role name does not produce a valid slug');
    if (slug === TENANT_OWNER_ROLE.slug) throw conflict('OWNER_ROLE_PROTECTED', 'The owner role slug is reserved');
    const permissions = await this.resolveTenantPermissions(input.permissionSlugs ?? []);
    const existing = await this.prisma.tenantRole.findUnique({
      where: { tenantId_slug: { tenantId, slug } }, select: { id: true },
    });
    if (existing) throw conflict('TENANT_ROLE_EXISTS', 'A role with that slug already exists for this tenant');
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.tenantRole.create({
        data: { tenantId, name, slug, ...(input.description ? { description: input.description.slice(0, 255) } : {}) },
      });
      if (permissions.length) {
        await tx.tenantRolePermission.createMany({
          data: permissions.map((p) => ({ tenantId, tenantRoleId: role.id, permissionId: p.id })),
        });
      }
      await auditInTx(tx, {
        actorId, action: 'tenant.role.create', targetType: 'TenantRole', targetId: role.id,
        metadata: { tenantId, slug, permissions: permissions.map((p) => p.slug) },
      });
      await enqueueAuthorizationInvalidation(tx, { subject: 'role', subjectId: role.id, tenantId, reason: 'role.changed' });
      return { id: role.id, tenantId, name: role.name, slug: role.slug, description: role.description, permissions: permissions.map((p) => p.slug).sort(), memberCount: 0, isOwnerRole: false };
    });
  }

  async updateRole(
    tenantId: string,
    roleId: string,
    input: { name?: string; description?: string | null; permissionSlugs?: string[] },
    actorId: string,
  ) {
    await this.requireTenant(tenantId);
    const role = await this.prisma.tenantRole.findFirst({ where: { id: roleId, tenantId } });
    if (!role) throw notFound('TenantRole');
    if (role.slug === TENANT_OWNER_ROLE.slug) {
      throw conflict('OWNER_ROLE_PROTECTED', 'The owner role is managed by the platform invariants and cannot be modified here');
    }
    const permissions = input.permissionSlugs !== undefined
      ? await this.resolveTenantPermissions(input.permissionSlugs)
      : undefined;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.tenantRole.update({
        where: { id: roleId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim().slice(0, 50) || role.name } : {}),
          ...(input.description !== undefined ? { description: input.description?.slice(0, 255) ?? null } : {}),
        },
      });
      if (permissions !== undefined) {
        await tx.tenantRolePermission.deleteMany({ where: { tenantId, tenantRoleId: roleId } });
        if (permissions.length) {
          await tx.tenantRolePermission.createMany({
            data: permissions.map((p) => ({ tenantId, tenantRoleId: roleId, permissionId: p.id })),
          });
        }
      }
      await auditInTx(tx, {
        actorId, action: 'tenant.role.update', targetType: 'TenantRole', targetId: roleId,
        metadata: { tenantId, slug: updated.slug, ...(permissions ? { permissions: permissions.map((p) => p.slug) } : {}) },
      });
      await enqueueAuthorizationInvalidation(tx, { subject: 'role', subjectId: roleId, tenantId, reason: 'role.changed' });
      return { id: updated.id, tenantId: updated.tenantId, name: updated.name, slug: updated.slug, description: updated.description, isOwnerRole: false };
    });
  }

  // ── Budget policies & usage ────────────────────────────────────────────────

  async listBudgetPolicies(tenantId: string) {
    await this.requireTenant(tenantId);
    const rows = await this.prisma.resourceBudgetPolicy.findMany({
      where: { tenantId },
      orderBy: [{ operation: 'asc' }, { unit: 'asc' }, { version: 'desc' }],
      take: 200,
    });
    return rows.map((p) => ({
      id: p.id, tenantId: p.tenantId, providerId: p.providerId, operation: p.operation,
      unit: p.unit, periodKind: p.periodKind, limitAmount: toLimitString(p.limitAmount),
      version: p.version, effectiveFrom: p.effectiveFrom, effectiveUntil: p.effectiveUntil,
      status: p.status, createdBy: p.createdBy, createdAt: p.createdAt,
    }));
  }

  async createBudgetPolicy(
    tenantId: string,
    input: {
      providerId?: string | null; operation: string; unit: string; periodKind: string;
      limitAmount: unknown; effectiveFrom?: string; effectiveUntil?: string | null; status?: string;
    },
    actorId: string,
  ) {
    await this.requireTenant(tenantId);
    if (!isResourceBudgetOperation(input.operation)) throw badRequest('INVALID_BUDGET_OPERATION', 'operation is not in the closed catalogue');
    if (!isResourceBudgetUnit(input.unit)) throw badRequest('INVALID_BUDGET_UNIT', 'unit is not in the closed catalogue');
    if (input.periodKind !== 'daily' && input.periodKind !== 'monthly') throw badRequest('INVALID_PERIOD_KIND', 'periodKind must be daily or monthly');
    const providerId = input.providerId ?? null;
    if (providerId !== null && !/^[a-z][a-z0-9_]{0,63}$/.test(providerId)) {
      throw badRequest('INVALID_PROVIDER_ID', 'providerId has an invalid shape');
    }
    const limitAmount = parseBudgetLimit(input.limitAmount);
    const status = input.status ?? 'active';
    if (status !== 'active' && status !== 'disabled') throw badRequest('INVALID_POLICY_STATUS', 'status must be active or disabled');
    const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
    if (Number.isNaN(effectiveFrom.getTime())) throw badRequest('INVALID_EFFECTIVE_FROM', 'effectiveFrom is not a valid date');
    const effectiveUntil = input.effectiveUntil ? new Date(input.effectiveUntil) : null;
    if (effectiveUntil && (Number.isNaN(effectiveUntil.getTime()) || effectiveUntil <= effectiveFrom)) {
      throw badRequest('INVALID_EFFECTIVE_UNTIL', 'effectiveUntil must be after effectiveFrom');
    }
    return this.prisma.$transaction(async (tx) => {
      const latest = await tx.resourceBudgetPolicy.findFirst({
        where: { tenantId, providerId, operation: input.operation, unit: input.unit as never },
        orderBy: { version: 'desc' }, select: { version: true },
      });
      const version = (latest?.version ?? 0) + 1;
      const policyDigest = createHash('sha256')
        .update(`${tenantId}:${providerId ?? ''}:${input.operation}:${input.unit}:${version}:${limitAmount}`)
        .digest('hex');
      if (status === 'active') {
        await tx.resourceBudgetPolicy.updateMany({
          where: {
            tenantId, providerId, operation: input.operation, unit: input.unit as never,
            status: 'active',
          },
          data: { status: 'superseded' },
        });
      }
      const policy = await tx.resourceBudgetPolicy.create({
        data: {
          tenantId, providerId, operation: input.operation,
          unit: input.unit as never, periodKind: input.periodKind as never,
          limitAmount, version, effectiveFrom, effectiveUntil, status: status as never,
          createdBy: actorId, policyDigest,
        },
      });
      await auditInTx(tx, {
        actorId, action: 'tenant.budget_policy.create', targetType: 'ResourceBudgetPolicy',
        targetId: policy.id,
        metadata: { tenantId, providerId, operation: input.operation, unit: input.unit, periodKind: input.periodKind, limitAmount: toLimitString(limitAmount), version, status },
      });
      return {
        id: policy.id, tenantId, providerId: policy.providerId, operation: policy.operation,
        unit: policy.unit, periodKind: policy.periodKind, limitAmount: toLimitString(policy.limitAmount),
        version: policy.version, effectiveFrom: policy.effectiveFrom, effectiveUntil: policy.effectiveUntil,
        status: policy.status, createdBy: policy.createdBy, createdAt: policy.createdAt,
      };
    });
  }

  async disableBudgetPolicy(tenantId: string, policyId: string, actorId: string) {
    await this.requireTenant(tenantId);
    const policy = await this.prisma.resourceBudgetPolicy.findFirst({
      where: { id: policyId, tenantId }, select: { id: true, status: true, operation: true, unit: true, version: true },
    });
    if (!policy) throw notFound('ResourceBudgetPolicy');
    if (policy.status !== 'active') throw conflict('POLICY_NOT_ACTIVE', 'Only an active policy can be disabled');
    await this.prisma.$transaction(async (tx) => {
      await tx.resourceBudgetPolicy.update({ where: { id: policyId }, data: { status: 'disabled' } });
      await auditInTx(tx, {
        actorId, action: 'tenant.budget_policy.disable', targetType: 'ResourceBudgetPolicy',
        targetId: policyId,
        metadata: { tenantId, operation: policy.operation, unit: policy.unit, version: policy.version },
      });
    });
    return { id: policyId, status: 'disabled' as const };
  }

  catalogues(): { operations: typeof RESOURCE_BUDGET_OPERATIONS; units: typeof RESOURCE_BUDGET_UNITS } {
    return { operations: RESOURCE_BUDGET_OPERATIONS, units: RESOURCE_BUDGET_UNITS };
  }

  async listUsage(params: { tenantId?: string; operation?: string; unit?: string; limit: number; offset: number }) {
    const where: Prisma.ResourceBudgetPeriodWhereInput = {
      ...(params.tenantId ? { tenantId: params.tenantId } : {}),
      ...(params.operation ? { operation: params.operation } : {}),
      ...(params.unit && isResourceBudgetUnit(params.unit) ? { unit: params.unit } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.resourceBudgetPeriod.count({ where }),
      this.prisma.resourceBudgetPeriod.findMany({
        where,
        orderBy: [{ periodStart: 'desc' }, { id: 'desc' }],
        take: params.limit, skip: params.offset,
        select: {
          id: true, tenantId: true, policyId: true, policyVersion: true, providerId: true,
          operation: true, unit: true, periodStart: true, periodEnd: true,
          limitAmount: true, reservedAmount: true, consumedAmount: true,
          uncertainAmount: true, overageAmount: true,
          _count: { select: { reservations: true } },
        },
      }),
    ]);
    const tenantIds = [...new Set(rows.map((p) => p.tenantId))];
    const tenants = tenantIds.length
      ? await this.prisma.tenant.findMany({
          where: { id: { in: tenantIds } }, select: { id: true, slug: true, name: true },
        })
      : [];
    const tenantById = new Map(tenants.map((t) => [t.id, t]));
    return {
      total,
      periods: rows.map((p) => ({
        id: p.id, tenantId: p.tenantId,
        tenantSlug: tenantById.get(p.tenantId)?.slug ?? null,
        tenantName: tenantById.get(p.tenantId)?.name ?? null,
        providerId: p.providerId, operation: p.operation, unit: p.unit,
        periodStart: p.periodStart, periodEnd: p.periodEnd, policyVersion: p.policyVersion,
        limit: toLimitString(p.limitAmount), reserved: toLimitString(p.reservedAmount),
        consumed: toLimitString(p.consumedAmount), uncertain: toLimitString(p.uncertainAmount),
        overage: toLimitString(p.overageAmount),
        available: toLimitString(p.limitAmount - p.consumedAmount - p.reservedAmount),
        reservationCount: p._count.reservations,
      })),
    };
  }

  // ── Provider credentials (metadata only) ───────────────────────────────────

  async listProviderCredentials(params: { tenantId?: string; providerId?: string; limit: number; offset: number }) {
    const where: Prisma.ProviderCredentialWhereInput = {
      ...(params.tenantId ? { tenantId: params.tenantId } : {}),
      ...(params.providerId ? { providerId: { contains: params.providerId, mode: 'insensitive' } } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.providerCredential.count({ where }),
      this.prisma.providerCredential.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit, skip: params.offset,
        select: {
          id: true, ownerScope: true, tenantId: true, lineId: true, providerId: true,
          purpose: true, credentialKind: true, revision: true, createdAt: true, updatedAt: true,
          versions: {
            orderBy: { version: 'desc' }, take: 1,
            select: { version: true, state: true, activatedAt: true, createdAt: true },
          },
        },
      }),
    ]);
    return {
      total,
      credentials: rows.map((c) => ({
        id: c.id, ownerScope: c.ownerScope, tenantId: c.tenantId, lineId: c.lineId,
        providerId: c.providerId, purpose: c.purpose, credentialKind: c.credentialKind,
        revision: c.revision, createdAt: c.createdAt, updatedAt: c.updatedAt,
        latestVersion: c.versions[0] ?? null,
      })),
    };
  }

  // ── Audit ──────────────────────────────────────────────────────────────────

  async listAuditLogs(params: {
    tenantId?: string; actorId?: string; action?: string; targetType?: string;
    from?: Date; to?: Date; limit: number; offset: number;
  }) {
    const and: Prisma.AuditLogWhereInput[] = [];
    if (params.actorId) and.push({ actorId: params.actorId });
    if (params.action) and.push({ action: { contains: params.action, mode: 'insensitive' } });
    if (params.targetType) and.push({ targetType: params.targetType });
    if (params.from || params.to) {
      and.push({ createdAt: { ...(params.from ? { gte: params.from } : {}), ...(params.to ? { lte: params.to } : {}) } });
    }
    if (params.tenantId) {
      and.push({
        OR: [
          { targetId: params.tenantId },
          { targetId: { startsWith: `${params.tenantId}:` } },
          { metadata: { path: ['tenantId'], equals: params.tenantId } },
        ],
      });
    }
    const where: Prisma.AuditLogWhereInput = and.length ? { AND: and } : {};
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: params.limit, skip: params.offset,
        select: {
          id: true, actorId: true, action: true, targetType: true, targetId: true,
          metadata: true, createdAt: true,
          actor: { select: { id: true, email: true, fullName: true } },
        },
      }),
    ]);
    return { total, entries: rows.map(sanitizeAuditRow) };
  }

  private async deliverInvitation(
    delivery: { invitationId: string; rawToken: string; expiresAt: Date; recipientName: string },
    tenantName: string,
    email: string,
  ): Promise<string> {
    if (!this.email) return 'pending';
    let success = false;
    let provider: string = env.MAIL_PROVIDER;
    let messageId: string | undefined;
    let errorCode: string | undefined;
    try {
      const result = await this.email.send({
        to: { email, name: delivery.recipientName || email },
        template: 'tenant-owner-invitation',
        props: {
          recipientName: delivery.recipientName || email,
          tenantName,
          platformName: env.MAIL_PLATFORM_NAME,
          activationUrl: buildActivationUrl(env.FRONTEND_URL, delivery.rawToken),
          ...formatExpiration(delivery.expiresAt),
          supportEmail: env.MAIL_SUPPORT_EMAIL,
          isResend: false,
        },
        category: 'tenant-member-invitation',
      });
      success = result.success;
      provider = result.provider;
      messageId = result.messageId;
      errorCode = result.errorCode;
    } catch {
      errorCode = 'EMAIL_TEMPLATE_ERROR';
    }
    await this.prisma.userInvitation.update({
      where: { id: delivery.invitationId },
      data: {
        status: success ? 'sent' : 'pending',
        sentAt: success ? new Date() : undefined,
        provider, providerMessageId: messageId, lastErrorCode: errorCode,
        deliveryAttemptCount: { increment: 1 },
      },
    }).catch(() => undefined);
    return success ? 'sent' : 'failed';
  }
}

const FORBIDDEN_METADATA_KEYS = new Set([
  'password', 'hashedpassword', 'token', 'secret', 'authorization', 'cookie', 'email',
]);

function sanitizeMetadata(metadata: unknown): Record<string, unknown> {
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    if (FORBIDDEN_METADATA_KEYS.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

function sanitizeAuditRow(row: {
  id: string; actorId: string | null; action: string; targetType: string;
  targetId: string | null; metadata: unknown; createdAt: Date;
  actor?: { id: string; email: string; fullName: string | null } | null;
}) {
  const metadata = sanitizeMetadata(row.metadata);
  const correlationId = typeof metadata.correlationId === 'string' ? metadata.correlationId : null;
  return {
    id: row.id, actorId: row.actorId, actor: row.actor ?? null,
    action: row.action, targetType: row.targetType, targetId: row.targetId,
    metadata, correlationId, createdAt: row.createdAt,
  };
}

export { RESOURCE_BUDGET_OPERATIONS, RESOURCE_BUDGET_UNITS };
