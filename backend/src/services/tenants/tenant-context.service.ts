import { randomUUID } from 'node:crypto';
import { Prisma, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import { AppError } from '../../utils/app-error';
import type { TenantLogoService } from './tenant-logo.service';
import {
  TENANT_ASSIGNABLE_PERMISSION_SLUGS,
  TENANT_WORKSPACE_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../prisma.service';
import { TENANT_DEFAULT_PRIMARY_COLOR, TENANT_DEFAULT_SECONDARY_COLOR } from './tenant.contract';
import type { TenantCapabilityService } from './tenant-capability.service';
import {
  disabledCapabilitySnapshot,
  type TenantCapabilitySnapshot,
} from './tenant-capability.catalog';

const membershipContextSelect = {
  id: true,
  status: true,
  user: { select: { isActive: true } },
  tenant: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      createdAt: true,
      branding: {
        select: { primaryColor: true, secondaryColor: true, logoStorageKey: true },
      },
    },
  },
  tenantRoles: {
    select: {
      tenantRole: {
        select: {
          id: true,
          name: true,
          slug: true,
          permissions: {
            where: { permission: { isActive: true } },
            select: { permission: { select: { slug: true } } },
          },
        },
      },
    },
  },
} as const;

type MembershipContextRecord = Prisma.TenantMembershipGetPayload<{
  select: typeof membershipContextSelect;
}>;

export interface TenantContextRole {
  id: string;
  name: string;
  slug: string;
}

export interface TenantWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  membershipId: string;
  membershipStatus: TenantMembershipStatus;
  roles: TenantContextRole[];
  permissions: string[];
  selectable: boolean;
  operationalModulesEnabled: false;
  /// Effective module availability (global gate AND tenant capability).
  /// Availability is not authorization: `permissions` still decides actions.
  capabilities: TenantCapabilitySnapshot;
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoUrl?: string;
  };
}

interface TenantContextBase {
  requestId: string;
  actorType: 'user';
  userId: string;
  membershipId: string;
  membershipStatus: 'active';
  tenantId: string;
  tenantSlug: string;
  roles: TenantContextRole[];
  permissions: string[];
  operationalModulesEnabled: false;
  capabilities: TenantCapabilitySnapshot;
  branding: TenantWorkspaceSummary['branding'];
}

export type TenantContext =
  | (TenantContextBase & {
      kind: 'onboarding';
      tenantStatus: 'pending';
    })
  | (TenantContextBase & {
      kind: 'tenant';
      tenantStatus: 'active';
    });

type TenantLogoPublicUrl = Pick<TenantLogoService, 'publicUrl'>;

const workspaceDenied = (): AppError =>
  new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');

const userUnavailable = (): AppError => new AppError('User not available', 401, 'USER_NOT_ACTIVE');

function rolesAndPermissions(record: MembershipContextRecord): {
  roles: TenantContextRole[];
  permissions: string[];
} {
  const roles = record.tenantRoles
    .map(({ tenantRole }) => ({
      id: tenantRole.id,
      name: tenantRole.name,
      slug: tenantRole.slug,
    }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
  const permissions = Array.from(
    new Set(
      record.tenantRoles.flatMap(({ tenantRole }) =>
        tenantRole.permissions
          .map(({ permission }) => permission.slug)
          .filter((slug) => TENANT_ASSIGNABLE_PERMISSION_SLUGS.includes(slug)),
      ),
    ),
  ).sort();
  return { roles, permissions };
}

export class TenantContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logo: TenantLogoPublicUrl,
    private readonly capabilities?: TenantCapabilityService,
  ) {}

  async listForUser(userId: string): Promise<TenantWorkspaceSummary[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true },
    });
    if (user === null || !user.isActive) throw userUnavailable();

    const memberships = await this.prisma.tenantMembership.findMany({
      where: { userId },
      select: membershipContextSelect,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return Promise.all(
      memberships.map(async (membership) => {
        const { roles, permissions } = rolesAndPermissions(membership);
        return {
          id: membership.tenant.id,
          name: membership.tenant.name,
          slug: membership.tenant.slug,
          status: membership.tenant.status,
          membershipId: membership.id,
          membershipStatus: membership.status,
          roles,
          permissions,
          selectable:
            user.isActive &&
            membership.status === TenantMembershipStatus.active &&
            this.supportsContext(membership.tenant.status) &&
            permissions.includes(TENANT_WORKSPACE_PERMISSION_SLUG),
          operationalModulesEnabled: false as const,
          capabilities: await this.capabilitiesFor(membership.tenant.id),
          branding: this.branding(membership),
        };
      }),
    );
  }

  async resolveForUser(userId: string, tenantId: string): Promise<TenantContext> {
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: membershipContextSelect,
    });
    if (membership === null || !membership.user.isActive) throw workspaceDenied();
    if (membership.status !== TenantMembershipStatus.active) throw workspaceDenied();
    if (!this.supportsContext(membership.tenant.status)) throw workspaceDenied();

    const { roles, permissions } = rolesAndPermissions(membership);
    if (!permissions.includes(TENANT_WORKSPACE_PERMISSION_SLUG)) throw workspaceDenied();

    const base: TenantContextBase = {
      requestId: randomUUID(),
      actorType: 'user',
      userId,
      membershipId: membership.id,
      membershipStatus: TenantMembershipStatus.active,
      tenantId: membership.tenant.id,
      tenantSlug: membership.tenant.slug,
      roles,
      permissions,
      operationalModulesEnabled: false,
      capabilities: await this.capabilitiesFor(membership.tenant.id),
      branding: this.branding(membership),
    };
    if (membership.tenant.status === TenantStatus.pending) {
      return { ...base, kind: 'onboarding', tenantStatus: TenantStatus.pending };
    }
    return { ...base, kind: 'tenant', tenantStatus: TenantStatus.active };
  }

  private supportsContext(status: TenantStatus): boolean {
    return status === TenantStatus.pending || status === TenantStatus.active;
  }

  private async capabilitiesFor(tenantId: string): Promise<TenantCapabilitySnapshot> {
    if (!this.capabilities) return disabledCapabilitySnapshot();
    return this.capabilities.resolveSnapshot(tenantId);
  }

  private branding(record: MembershipContextRecord): TenantWorkspaceSummary['branding'] {
    const branding = record.tenant.branding;
    const logoUrl =
      typeof branding?.logoStorageKey === 'string'
        ? this.logo.publicUrl(branding.logoStorageKey)
        : undefined;
    return {
      primaryColor: branding?.primaryColor ?? TENANT_DEFAULT_PRIMARY_COLOR,
      secondaryColor: branding?.secondaryColor ?? TENANT_DEFAULT_SECONDARY_COLOR,
      ...(logoUrl !== undefined ? { logoUrl } : {}),
    };
  }
}
