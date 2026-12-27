import { Prisma } from '@prisma/client';
/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import { requireTenantId } from '../database/tenant-context';

export const userWithRolesSelect = {
  id: true,
  email: true,
  fullName: true,
  hashedPassword: true,
  isActive: true,
  createdAt: true,
  invitations: {
    select: {
      id: true,
      status: true,
      lastErrorCode: true,
      expiresAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 1,
  },
  userRoles: {
    select: {
      tenantId: true,
      role: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
  },
} as const;

export const userProfileSelect = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  createdAt: true,
  isActive: true,
  userRoles: userWithRolesSelect.userRoles,
} as const;

export type UserWithRoles = Prisma.UserGetPayload<{ select: typeof userWithRolesSelect }>;

export interface CreateUserWithRolesInput {
  email: string;
  hashedPassword: string;
  fullName: string;
  isActive?: boolean;
  roleIds?: string[];
}

export interface UpdateUserFieldsInput {
  fullName?: string;
  hashedPassword?: string;
  isActive?: boolean;
}

/**
 * Repository de usuarios y roles de panel.
 *
 * Identidad global: `User`, `Role` y `PasswordReset` no llevan tenantId.
 * Tenant-scoped: `UserRole` y `UserInvitation` se escriben con el tenant activo
 * (`requireTenantId()`).
 */
export class UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: userProfileSelect });
  }

  findOtherProfileByEmail(email: string, id: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, id: { not: id } },
      select: { id: true },
    });
  }

  updateProfile(id: string, data: { fullName?: string; email?: string; phone?: string | null }) {
    return this.prisma.user.update({ where: { id }, data, select: userProfileSelect });
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findByEmailWithRoles(email: string): Promise<UserWithRoles | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: userWithRolesSelect,
    });
  }

  async findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async findByIdWithRoles(id: string): Promise<UserWithRoles | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: userWithRolesSelect,
    });
  }

  async listWithRoles(): Promise<UserWithRoles[]> {
    const tenantId = requireTenantId();
    return this.prisma.user.findMany({
      where: { memberships: { some: { tenantId } } },
      select: userWithRolesSelect,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findMembershipByUserId(userId: string) {
    const tenantId = requireTenantId();
    return this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: { id: true, status: true, roleId: true, isOwner: true },
    });
  }

  async countRolesByIds(roleIds: string[]): Promise<number> {
    return this.prisma.role.count({ where: { id: { in: roleIds } } });
  }

  async findRolesByNames(roleNames: string[]) {
    return this.prisma.role.findMany({
      where: { name: { in: roleNames } },
      select: { id: true, name: true },
    });
  }

  async findRoleById(roleId: string) {
    return this.prisma.role.findUnique({ where: { id: roleId }, select: { id: true, tenantId: true, isSystem: true, slug: true, name: true } });
  }

  async createPendingWithInvitation(
    input: CreateUserWithRolesInput & { tokenHash: string; expiresAt: Date; createdById?: string },
  ): Promise<{ user: UserWithRoles; invitation: { id: string; status: string; expiresAt: Date } }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const user = await tx.user.create({
        data: {
          email: input.email,
          hashedPassword: input.hashedPassword,
          fullName: input.fullName,
          isActive: false,
        },
        select: { id: true },
      });

      const roleIds = input.roleIds ?? [];
      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ tenantId, userId: user.id, roleId })),
          skipDuplicates: true,
        });
      }

      const invitation = await tx.userInvitation.create({
        data: {
          tenantId,
          userId: user.id,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          createdById: input.createdById,
        },
        select: { id: true, status: true, expiresAt: true },
      });

      // Membership mirrors the pending invitation; activation flips it to active.
      const primaryRoleId = roleIds[0];
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: user.id } },
        update: {
          status: 'invited',
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
        create: {
          tenantId,
          userId: user.id,
          status: 'invited',
          isOwner: false,
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
      });

      const createdUser = await tx.user.findUnique({
        where: { id: user.id },
        select: userWithRolesSelect,
      });

      return { user: createdUser, invitation };
    });

    if (!result.user) {
      throw new Error('No se pudo crear el usuario');
    }

    return { user: result.user, invitation: result.invitation };
  }

  async attachExistingUserToTenant(input: {
    userId: string;
    roleIds?: string[];
    tokenHash: string;
    expiresAt: Date;
    createdById?: string;
  }): Promise<{ user: UserWithRoles; invitation: { id: string; status: string; expiresAt: Date } }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const roleIds = input.roleIds ?? [];

      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ tenantId, userId: input.userId, roleId })),
          skipDuplicates: true,
        });
      }

      const invitation = await tx.userInvitation.create({
        data: {
          tenantId,
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          createdById: input.createdById,
        },
        select: { id: true, status: true, expiresAt: true },
      });

      const primaryRoleId = roleIds[0];
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: input.userId } },
        update: {
          status: 'invited',
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
        create: {
          tenantId,
          userId: input.userId,
          status: 'invited',
          isOwner: false,
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
      });

      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: userWithRolesSelect,
      });

      return { user, invitation };
    });

    if (!result.user) {
      throw new Error('No se pudo asociar el usuario al tenant');
    }

    return { user: result.user, invitation: result.invitation };
  }

  async attachExistingActiveUserToTenant(input: {
    userId: string;
    roleIds?: string[];
  }): Promise<UserWithRoles> {
    const result = await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const roleIds = input.roleIds ?? [];

      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ tenantId, userId: input.userId, roleId })),
          skipDuplicates: true,
        });
      }

      const primaryRoleId = roleIds[0];
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: input.userId } },
        update: {
          status: 'active',
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
        create: {
          tenantId,
          userId: input.userId,
          status: 'active',
          isOwner: false,
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
      });

      return tx.user.findUnique({
        where: { id: input.userId },
        select: userWithRolesSelect,
      });
    });

    if (!result) {
      throw new Error('No se pudo asociar el usuario al tenant');
    }

    return result;
  }

  async createInvitationForExistingUser(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    createdById?: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      await tx.userInvitation.updateMany({
        where: { userId: input.userId, status: { in: ['pending', 'sent', 'failed'] } },
        data: { status: 'revoked', revokedAt: new Date() },
      });
      const invitation = await tx.userInvitation.create({
        data: {
          tenantId,
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          createdById: input.createdById,
        },
        select: { id: true, status: true, expiresAt: true },
      });

      // Re-invited users keep their membership row but return to 'invited'
      // until they activate the account.
      const userRole = await tx.userRole.findFirst({
        where: { tenantId, userId: input.userId },
        select: { roleId: true },
        orderBy: { assignedAt: 'asc' },
      });
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: input.userId } },
        update: {
          status: 'invited',
          ...(userRole !== null ? { roleId: userRole.roleId } : {}),
        },
        create: {
          tenantId,
          userId: input.userId,
          status: 'invited',
          isOwner: false,
          ...(userRole !== null ? { roleId: userRole.roleId } : {}),
        },
      });

      return invitation;
    });
  }

  async updateInvitationDelivery(
    id: string,
    input: { success: boolean; provider: string; messageId?: string; errorCode?: string },
  ) {
    return this.prisma.userInvitation.update({
      where: { id },
      data: {
        status: input.success ? 'sent' : 'failed',
        sentAt: input.success ? new Date() : undefined,
        provider: input.provider,
        providerMessageId: input.messageId,
        lastErrorCode: input.errorCode,
        deliveryAttemptCount: { increment: 1 },
      },
      select: { id: true, status: true, expiresAt: true, lastErrorCode: true },
    });
  }

  async findLatestInvitation(userId: string) {
    return this.prisma.userInvitation.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findInvitationByTokenHash(tokenHash: string) {
    return this.prisma.userInvitation.findUnique({
      where: { tokenHash },
      include: { user: { select: userWithRolesSelect } },
    });
  }

  async findInvitationCreator(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: { email: true, fullName: true },
    });
  }

  async acceptInvitation(
    id: string,
    userId: string,
    hashedPassword: string,
  ): Promise<UserWithRoles> {
    const result = await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const acceptedAt = new Date();
      const claimed = await tx.userInvitation.updateMany({
        where: {
          id,
          userId,
          status: { in: ['pending', 'sent', 'failed'] },
          expiresAt: { gt: acceptedAt },
          user: { isActive: false },
        },
        data: { status: 'accepted', acceptedAt },
      });
      if (claimed.count !== 1) {
        throw new AppError('La invitación ya no está disponible', 409, 'INVITATION_USED');
      }
      await tx.user.update({ where: { id: userId }, data: { hashedPassword, isActive: true } });

      // Activation enables the membership created when the user was invited.
      // Legacy invitations without one get it created here from their role.
      const userRole = await tx.userRole.findFirst({
        where: { tenantId, userId },
        select: { roleId: true },
        orderBy: { assignedAt: 'asc' },
      });
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        update: { status: 'active' },
        create: {
          tenantId,
          userId,
          status: 'active',
          isOwner: false,
          ...(userRole !== null ? { roleId: userRole.roleId } : {}),
        },
      });

      return tx.user.findUnique({ where: { id: userId }, select: userWithRolesSelect });
    });
    if (!result) throw new Error('No se pudo activar el usuario');
    return result;
  }

  // ── Restablecimiento de contraseña ─────────────────────────────────────────

  /** Invalida los resets pendientes del usuario y emite uno nuevo. */
  async createPasswordReset(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    requestedIp?: string | null;
  }) {
    return this.prisma.$transaction(async (tx) => {
      await tx.passwordReset.updateMany({
        where: { userId: input.userId, usedAt: null, invalidatedAt: null },
        data: { invalidatedAt: new Date() },
      });
      return tx.passwordReset.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          requestedIp: input.requestedIp ?? null,
        },
        select: { id: true, expiresAt: true, createdAt: true },
      });
    });
  }

  async findLatestPasswordReset(userId: string) {
    return this.prisma.passwordReset.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, usedAt: true, invalidatedAt: true, expiresAt: true },
    });
  }

  async findPasswordResetByTokenHash(tokenHash: string) {
    return this.prisma.passwordReset.findUnique({
      where: { tokenHash },
      include: { user: { select: { id: true, email: true, fullName: true, isActive: true } } },
    });
  }

  /**
   * Consume el token y actualiza la contraseña en una sola transacción.
   * El `updateMany` condicionado evita que dos requests simultáneos lo usen dos veces.
   */
  async consumePasswordReset(input: {
    id: string;
    userId: string;
    hashedPassword: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const usedAt = new Date();
      const claimed = await tx.passwordReset.updateMany({
        where: {
          id: input.id,
          userId: input.userId,
          usedAt: null,
          invalidatedAt: null,
          expiresAt: { gt: usedAt },
        },
        data: { usedAt },
      });
      if (claimed.count !== 1) {
        throw new AppError('El enlace ya no está disponible', 409, 'PASSWORD_RESET_USED');
      }
      await tx.user.update({
        where: { id: input.userId },
        data: { hashedPassword: input.hashedPassword },
      });
    });
  }

  async createWithRoleIds(input: CreateUserWithRolesInput): Promise<UserWithRoles> {
    const created = await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const user = await tx.user.create({
        data: {
          email: input.email,
          hashedPassword: input.hashedPassword,
          fullName: input.fullName,
          isActive: input.isActive ?? true,
        },
        select: { id: true },
      });

      const roleIds = input.roleIds ?? [];
      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ tenantId, userId: user.id, roleId })),
          skipDuplicates: true,
        });
      }

      // Direct active creation (email delivery disabled): same membership row
      // as the invitation flow, already active.
      const primaryRoleId = roleIds[0];
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: user.id } },
        update: {
          status: 'active',
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
        create: {
          tenantId,
          userId: user.id,
          status: 'active',
          isOwner: false,
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
      });

      return tx.user.findUnique({
        where: { id: user.id },
        select: userWithRolesSelect,
      });
    });

    if (!created) {
      throw new Error('No se pudo crear el usuario');
    }

    return created;
  }

  async updateFields(id: string, data: UpdateUserFieldsInput): Promise<UserWithRoles> {
    return this.prisma.user.update({
      where: { id },
      data: {
        ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.hashedPassword !== undefined ? { hashedPassword: data.hashedPassword } : {}),
      },
      select: userWithRolesSelect,
    });
  }

  async assignRole(userId: string, roleId: string) {
    const tenantId = requireTenantId();
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.userRole.create({
        data: { tenantId, userId, roleId },
      });

      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        update: { roleId },
        create: {
          tenantId,
          userId,
          status: 'active',
          isOwner: false,
          roleId,
        },
      });

      return created;
    });
  }

  async findRoleAssignment(userId: string, roleId: string) {
    const tenantId = requireTenantId();
    return this.prisma.userRole.findFirst({
      where: { tenantId, userId, roleId },
      select: { id: true },
    });
  }

  async countUsersWithRole(tenantId: string, roleId: string): Promise<number> {
    return this.prisma.userRole.count({ where: { tenantId, roleId } });
  }

  async removeRoleAssignmentById(assignmentId: string) {
    const tenantId = requireTenantId();
    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.userRole.delete({
        where: { id: assignmentId },
      });

      const nextRole = await tx.userRole.findFirst({
        where: { tenantId, userId: deleted.userId },
        select: { roleId: true },
        orderBy: { assignedAt: 'asc' },
      });

      await tx.tenantMembership.updateMany({
        where: { tenantId, userId: deleted.userId },
        data: { roleId: nextRole?.roleId ?? null },
      });

      return deleted;
    });
  }

  async replaceRoles(userId: string, roleIds: string[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      await tx.userRole.deleteMany({ where: { tenantId, userId } });

      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ tenantId, userId, roleId })),
          skipDuplicates: true,
        });
      }

      const primaryRoleId = roleIds[0];
      await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        update: {
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : { roleId: null }),
        },
        create: {
          tenantId,
          userId,
          status: 'active',
          isOwner: false,
          ...(primaryRoleId !== undefined ? { roleId: primaryRoleId } : {}),
        },
      });
    });
  }

  async removeUserFromTenant(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const tenantId = requireTenantId();
      await tx.userRole.deleteMany({ where: { tenantId, userId } });
      await tx.userInvitation.deleteMany({ where: { tenantId, userId } });
      await tx.tenantMembership.deleteMany({ where: { tenantId, userId } });
    });
  }
}
