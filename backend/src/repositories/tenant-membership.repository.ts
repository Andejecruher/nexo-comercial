import { Prisma, TenantMembershipStatus } from '@prisma/client';

export const TENANT_OWNER_ROLE = {
  name: 'Owner',
  slug: 'owner',
  description: 'Owner of this tenant workspace.',
} as const;

export const TENANT_WORKSPACE_PERMISSION_SLUG = 'tenant.workspace.read';
export const TENANT_CRM_READ_PERMISSION_SLUG = 'tenant.crm.read';
export const TENANT_CRM_WRITE_PERMISSION_SLUG = 'tenant.crm.write';
export const TENANT_ASSIGNABLE_PERMISSION_SLUGS: readonly string[] = [
  TENANT_WORKSPACE_PERMISSION_SLUG,
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
];

export interface TenantOwnerAccess {
  membershipId: string;
  membershipStatus: TenantMembershipStatus;
  roleId: string;
}

/**
 * Ensures the platform-created Owner membership and its sole safe workspace
 * permission inside a caller-owned transaction. Existing membership status is
 * never changed by provisioning or backfill.
 */
export async function ensureTenantOwnerAccess(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
): Promise<TenantOwnerAccess> {
  const existingMembership = await tx.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    select: { id: true, status: true },
  });
  const membership =
    existingMembership ??
    (await (async () => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { isActive: true },
      });
      return tx.tenantMembership.create({
        data: {
          tenantId,
          userId,
          status: user.isActive ? TenantMembershipStatus.active : TenantMembershipStatus.pending,
          ...(user.isActive ? { joinedAt: new Date() } : {}),
        },
      });
    })());
  const membershipId = membership.id;

  const role = await tx.tenantRole.upsert({
    where: { tenantId_slug: { tenantId, slug: TENANT_OWNER_ROLE.slug } },
    update: {},
    create: { tenantId, ...TENANT_OWNER_ROLE },
    select: { id: true },
  });
  const permission = await tx.permission.findUnique({
    where: { slug: TENANT_WORKSPACE_PERMISSION_SLUG },
    select: { id: true, isActive: true, isSystem: true },
  });
  if (permission === null || !permission.isActive || !permission.isSystem) {
    throw new Error('TENANT_WORKSPACE_PERMISSION_NOT_CONFIGURED');
  }

  await tx.tenantRolePermission.upsert({
    where: {
      tenantId_tenantRoleId_permissionId: {
        tenantId,
        tenantRoleId: role.id,
        permissionId: permission.id,
      },
    },
    update: {},
    create: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
  });
  await tx.tenantMembershipRole.upsert({
    where: {
      tenantId_membershipId_tenantRoleId: {
        tenantId,
        membershipId,
        tenantRoleId: role.id,
      },
    },
    update: {},
    create: { tenantId, membershipId, tenantRoleId: role.id },
  });

  return { membershipId, membershipStatus: membership.status, roleId: role.id };
}
