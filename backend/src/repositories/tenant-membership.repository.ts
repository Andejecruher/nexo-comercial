import { Prisma, TenantMembershipStatus } from '@prisma/client';
import { enqueueAuthorizationInvalidation } from '../services/authorization/authorization-invalidation.service';

export const TENANT_OWNER_ROLE = {
  name: 'Owner',
  slug: 'owner',
  description: 'Owner of this tenant workspace.',
} as const;

export const TENANT_WORKSPACE_PERMISSION_SLUG = 'tenant.workspace.read';
export const TENANT_CRM_READ_PERMISSION_SLUG = 'tenant.crm.read';
export const TENANT_CRM_WRITE_PERMISSION_SLUG = 'tenant.crm.write';
/** Read the tickets (cases) of the authorized tenant: list, detail and messages. */
export const TENANT_TICKETS_READ_PERMISSION_SLUG = 'tenant.tickets.read';
/** Mutate tickets: create, status transitions, close and (later) assignments. */
export const TENANT_TICKETS_MANAGE_PERMISSION_SLUG = 'tenant.tickets.manage';
/** Base read capability for the tenant messaging boundary. */
export const TENANT_MESSAGING_READ_PERMISSION_SLUG = 'tenant.messaging.read';
export const TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG = 'tenant.conversations.manage';
/** Authorizes an outbound commercial send. Never granted automatically. */
export const TENANT_MESSAGING_SEND_PERMISSION_SLUG = 'tenant.messaging.send';
/** Read the campaigns of the authorized tenant: list, detail and owned media. */
export const TENANT_CAMPAIGNS_READ_PERMISSION_SLUG = 'tenant.campaigns.read';
/** Create campaigns and manage their private media inside the authorized tenant. */
export const TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG = 'tenant.campaigns.manage';
/**
 * Reserved for the future commercial execution of a campaign. It is a
 * catalogue row only in Phase 2.6E: it enables no send path, no worker task and
 * no provider call.
 */
export const TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG = 'tenant.campaigns.execute';
/** Read the template catalogue and template media of the authorized tenant. */
export const TENANT_TEMPLATES_READ_PERMISSION_SLUG = 'tenant.templates.read';
/** Create, edit, delete and upload samples for the authorized tenant templates. */
export const TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG = 'tenant.templates.manage';
export const TENANT_ASSIGNABLE_PERMISSION_SLUGS: readonly string[] = [
  TENANT_WORKSPACE_PERMISSION_SLUG,
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
  TENANT_TEMPLATES_READ_PERMISSION_SLUG,
  TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
];

export interface TenantOwnerAccess {
  membershipId: string;
  membershipStatus: TenantMembershipStatus;
  roleId: string;
}

type MembershipPermissionClient = Pick<Prisma.TransactionClient, 'tenantMembership'>;

export interface TenantMemberAuthorization {
  membershipId: string;
  status: TenantMembershipStatus;
  userActive: boolean;
  permissions: string[];
}

/**
 * Rebuilds a member's effective tenant permissions from persisted rows.
 *
 * Used by non-HTTP consumers (outbox workers) to revalidate an authorization
 * decision after the fact. It never widens scope: platform roles are not read
 * here, only tenant-scoped role grants.
 */
export async function resolveTenantMemberAuthorization(
  client: MembershipPermissionClient,
  tenantId: string,
  userId: string,
): Promise<TenantMemberAuthorization | null> {
  const membership = await client.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    select: {
      id: true,
      status: true,
      user: { select: { isActive: true } },
      tenantRoles: {
        select: {
          tenantRole: {
            select: {
              permissions: {
                where: { permission: { isActive: true } },
                select: { permission: { select: { slug: true } } },
              },
            },
          },
        },
      },
    },
  });
  if (membership === null) return null;
  return {
    membershipId: membership.id,
    status: membership.status,
    userActive: membership.user.isActive,
    permissions: Array.from(
      new Set(
        membership.tenantRoles.flatMap(({ tenantRole }) =>
          tenantRole.permissions.map(({ permission }) => permission.slug),
        ),
      ),
    ).sort(),
  };
}

export async function tenantMemberHasPermission(
  client: MembershipPermissionClient,
  tenantId: string,
  userId: string,
  permissionSlug: string,
): Promise<boolean> {
  const authorization = await resolveTenantMemberAuthorization(client, tenantId, userId);
  return (
    authorization !== null &&
    authorization.status === TenantMembershipStatus.active &&
    authorization.userActive &&
    authorization.permissions.includes(permissionSlug)
  );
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

  // Same transaction: any derived authorization for this membership/role is
  // re-evaluated after commit. Duplicate invalidations are harmless.
  await enqueueAuthorizationInvalidation(tx, {
    subject: 'membership',
    subjectId: membershipId,
    tenantId,
    reason: 'membership.changed',
  });
  await enqueueAuthorizationInvalidation(tx, {
    subject: 'role',
    subjectId: role.id,
    tenantId,
    reason: 'role.changed',
  });

  return { membershipId, membershipStatus: membership.status, roleId: role.id };
}
