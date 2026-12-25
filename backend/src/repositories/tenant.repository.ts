import { Prisma, TenantStatus } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import type { UpdateTenantData } from '../services/tenants/tenant.contract';

const tenantInclude = { branding: true } as const;

const membershipInclude = {
  tenant: { include: tenantInclude },
  role: { select: { name: true } },
} as const;

export type TenantWithBranding = Prisma.TenantGetPayload<{ include: typeof tenantInclude }>;
export type TenantMembershipWithTenant = Prisma.TenantMembershipGetPayload<{
  include: typeof membershipInclude;
}>;
export type TenantTx = Prisma.TransactionClient;
/** Anything that exposes the tenant model: the client itself or an open transaction. */
export type TenantClient = PrismaService | TenantTx;

export interface CreateTenantWithBrandingData {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  contactPhone?: string;
  timezone: string;
  currency: string;
  ownerId?: string;
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoStorageKey?: string;
  };
}

export interface ProvisionTenantOwnerData {
  email: string;
  fullName: string;
  hashedPassword: string;
}

export interface ProvisionTenantData extends CreateTenantWithBrandingData {
  owner: ProvisionTenantOwnerData;
}

export interface ProvisionedTenant {
  tenant: TenantWithBranding;
  owner: { id: string; email: string; fullName: string | null };
}

export type TenantWithOwner = TenantWithBranding & {
  owner: { id: string; email: string; fullName: string | null; isActive: boolean } | null;
};

export interface ListTenantsParams {
  where: Prisma.TenantWhereInput;
  limit: number;
}

export class TenantRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    fn: (tx: TenantTx) => Promise<T>,
    ...options: [options?: { isolationLevel: Prisma.TransactionIsolationLevel }]
  ): Promise<T> {
    return this.prisma.$transaction(fn, ...options);
  }

  /** Creates the tenant (always `pending`) and its branding on the same client/transaction. */
  async createWithBranding(
    data: CreateTenantWithBrandingData,
    client: TenantClient = this.prisma,
  ): Promise<TenantWithBranding> {
    const { branding, ...tenant } = data;
    await client.tenant.create({
      data: { ...tenant, status: TenantStatus.pending },
    });
    await client.tenantBranding.create({
      data: { tenantId: data.id, ...branding },
    });
    const created = await client.tenant.findUnique({
      where: { id: data.id },
      include: tenantInclude,
    });
    if (created === null) {
      throw new Error('TENANT_CREATE_INCOMPLETE');
    }
    return created;
  }

  /**
   * Atomically creates the owner user, tenant, branding and initial membership.
   * An optional initializer runs before commit on the same client.
   * The owner account is created active (password provided at registration).
   */
  async createProvisionedTenant(
    data: ProvisionTenantData,
    initialize?: (tx: TenantTx, tenant: TenantWithBranding) => Promise<void>,
  ): Promise<ProvisionedTenant> {
    return this.prisma.$transaction(async (tx) => {
      const { branding, owner: ownerData, ...tenant } = data;
      const owner = await tx.user.create({
        data: {
          email: ownerData.email,
          hashedPassword: ownerData.hashedPassword,
          fullName: ownerData.fullName,
          isActive: true,
          isSuperuser: false,
        },
        select: { id: true, email: true, fullName: true },
      });

      await tx.tenant.create({
        data: { ...tenant, ownerId: owner.id, status: TenantStatus.pending },
      });
      await tx.tenantBranding.create({
        data: { tenantId: data.id, ...branding },
      });

      // The owner is an active member from the start. Ownership is represented
      // by isOwner: the RBAC catalog only contains panel roles, so there is no
      // owner role to reference in roleId.
      await tx.tenantMembership.create({
        data: {
          tenantId: data.id,
          userId: owner.id,
          isOwner: true,
          status: 'active',
        },
      });

      const created = await tx.tenant.findUnique({
        where: { id: data.id },
        include: tenantInclude,
      });
      if (created === null) throw new Error('TENANT_CREATE_INCOMPLETE');
      await initialize?.(tx, created);

      return { tenant: created, owner };
    });
  }

  async findById(id: string): Promise<TenantWithBranding | null> {
    return this.prisma.tenant.findUnique({ where: { id }, include: tenantInclude });
  }

  /**
   * Active memberships of a user with their tenant and branding.
   *
   * MUST be called inside `runAsSystem`: `TenantMembership` is tenant-scoped and
   * this lookup happens before any tenant context exists.
   */
  async findActiveMembershipsForUser(userId: string): Promise<TenantMembershipWithTenant[]> {
    return this.prisma.tenantMembership.findMany({
      where: { userId, status: 'active' },
      orderBy: [{ isOwner: 'desc' }, { createdAt: 'asc' }],
      include: membershipInclude,
    });
  }

  /** An explicitly selected tenant requires an active owner membership. */
  async findByOwnerId(ownerId: string, tenantId?: string): Promise<TenantWithOwner | null> {
    return this.prisma.tenant.findFirst({
      where: {
        ownerId,
        ...(tenantId !== undefined
          ? {
              id: tenantId,
              memberships: { some: { userId: ownerId, isOwner: true, status: 'active' } },
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        ...tenantInclude,
        owner: { select: { id: true, email: true, fullName: true, isActive: true } },
      },
    });
  }

  async slugExists(slug: string): Promise<boolean> {
    return (await this.prisma.tenant.findFirst({ where: { slug }, select: { id: true } })) !== null;
  }

  async list(params: ListTenantsParams): Promise<TenantWithBranding[]> {
    return this.prisma.tenant.findMany({
      where: params.where,
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      include: tenantInclude,
    });
  }

  async update(id: string, data: UpdateTenantData): Promise<TenantWithBranding> {
    return this.prisma.tenant.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.contactEmail !== undefined ? { contactEmail: data.contactEmail } : {}),
        // `null` clears the nullable column; `undefined` leaves it untouched (Prisma semantics).
        ...(data.contactPhone !== undefined ? { contactPhone: data.contactPhone } : {}),
        ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
        ...(data.currency !== undefined ? { currency: data.currency } : {}),
      },
      include: tenantInclude,
    });
  }

  async updateStatus(id: string, status: TenantStatus): Promise<TenantWithBranding> {
    return this.prisma.tenant.update({ where: { id }, data: { status }, include: tenantInclude });
  }
}
