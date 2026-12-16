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
/**
 * Read the AI configuration of the authorized tenant (agents, topics, prompts,
 * tools, bindings, line AI binding). It never authorizes AI execution.
 */
export const TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG = 'tenant.ai.configuration.read';
/**
 * Create and edit the AI configuration of the authorized tenant. It is inert
 * without an execution capability: no AI capability exists in Phase 2.8B.
 */
export const TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG = 'tenant.ai.configuration.manage';
/**
 * Authorizes a human-initiated AI execution inside the active tenant. It is a
 * catalogue row only in Phase 2.8C.1: it is not granted automatically, it never
 * substitutes for the `ai_execution` capability, and it never authorizes the
 * concrete domain effect (CRM/tickets permissions still apply).
 */
export const TENANT_AI_EXECUTION_PERMISSION_SLUG = 'tenant.ai.execution';
/**
 * Read tenant-owned workflow definitions and versions. Configuration only: it
 * never authorizes executing a workflow, a step or an automation.
 */
export const TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG =
  'tenant.workflows.configuration.read';
/**
 * Create and edit definitions and draft versions. It cannot publish: publishing
 * validates and freezes an immutable version, which is a distinct authority.
 */
export const TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG =
  'tenant.workflows.configuration.manage';
/**
 * Validate and publish an immutable workflow version. Publishing configuration
 * is still not execution: no runtime exists in Phase 2.8D.1.
 */
export const TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG =
  'tenant.workflows.configuration.publish';
/**
 * Admit a durable execution of a published version. It never grants a blocked
 * step type and never substitutes for the workflow's runtime revalidation.
 */
export const TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG =
  'tenant.workflows.execution.start';
/** Read executions, steps and authorized results of the actor's tenant. */
export const TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG =
  'tenant.workflows.execution.read';
/** Request cancellation. Confirmed results are never reversed. */
export const TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG =
  'tenant.workflows.execution.cancel';
/**
 * Deliver a validated event to an existing wait. It never transfers the
 * original principal's authority to the actor who resumes, and it never
 * enables an autonomous trigger.
 */
export const TENANT_EXTERNAL_EFFECT_READ_PERMISSION_SLUG = 'tenant.tools.external.read';
export const TENANT_EXTERNAL_EFFECT_REQUEST_PERMISSION_SLUG = 'tenant.tools.external.request';
export const TENANT_EXTERNAL_EFFECT_APPROVE_PERMISSION_SLUG = 'tenant.tools.external.approve';
export const TENANT_EXTERNAL_EFFECT_RECONCILE_PERMISSION_SLUG = 'tenant.tools.external.reconcile';

export const TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG =
  'tenant.workflows.execution.resume';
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
  TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG,
  TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG,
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
