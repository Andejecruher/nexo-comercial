import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import type { TenantTx } from './tenant.repository';

export type TenantBrandingRecord = Prisma.TenantBrandingGetPayload<Record<string, never>>;
type TenantBrandingClient = PrismaService | TenantTx;

export interface CreateTenantBrandingData {
  tenantId: string;
  primaryColor: string;
  secondaryColor: string;
  logoStorageKey?: string;
}

export interface UpdateTenantBrandingData {
  primaryColor?: string;
  secondaryColor?: string;
  /** `null` clears the stored reference; `undefined` leaves it untouched. */
  logoStorageKey?: string | null;
}

/** Mirrors `prisma/seed/core/roles.seed.ts`; upserted so the grant never depends on seed order. */
const OWNER_SUPER_ADMIN_ROLE = {
  slug: 'super-admin',
  name: 'SUPER_ADMIN',
  description: 'Acceso total al sistema. Gestión de usuarios, roles y configuración.',
} as const;

interface OwnerBrandingData {
  primaryColor: string;
  secondaryColor: string;
  /** `null` clears the stored reference; `undefined` leaves it untouched. */
  logoStorageKey?: string | null;
}

export class TenantBrandingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: CreateTenantBrandingData,
    client: TenantBrandingClient = this.prisma,
  ): Promise<TenantBrandingRecord> {
    return client.tenantBranding.create({ data });
  }

  async findByTenantId(tenantId: string): Promise<TenantBrandingRecord | null> {
    return this.prisma.tenantBranding.findUnique({ where: { tenantId } });
  }

  saveForOwner(
    tenantId: string,
    ownerId: string,
    data: OwnerBrandingData,
  ): Promise<{ record: TenantBrandingRecord; previousKey: string | null } | null> {
    return this.prisma.$transaction(async (tx) => {
      // Lock ownership and the parent row so the first save is serialized even
      // for a tenant without a branding row. Recheck after any storage I/O.
      const [owner] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT t.id FROM public.tenants t
        JOIN public.tenant_memberships m ON m.tenant_id = t.id AND m.user_id = t.owner_id
        JOIN public.users u ON u.id = m.user_id
        WHERE t.id = ${tenantId}::uuid AND m.user_id = ${ownerId}::uuid
          AND m.is_owner AND m.status = 'active' AND u.is_active
        FOR UPDATE OF t, m FOR SHARE OF u`;
      if (owner === undefined) return null;

      const [current] = await tx.$queryRaw<
        Array<{ logo_storage_key: string | null; onboarding_completed_at: Date | null }>
      >`
        SELECT logo_storage_key, onboarding_completed_at FROM public.tenant_branding
        WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      const saved = {
        ...data,
        onboardingCompletedAt: current?.onboarding_completed_at ?? new Date(),
      };
      const record = await tx.tenantBranding.upsert({
        where: { tenantId },
        create: { tenantId, ...saved },
        update: saved,
      });

      // Consolidating the branding also consolidates the Owner's access: the
      // creator of the workspace becomes its SUPER_ADMIN in the same
      // transaction, so a saved branding can never exist without the
      // `user_roles` grant (nor the grant without the branding). Idempotent.
      const role = await tx.role.upsert({
        where: { slug: OWNER_SUPER_ADMIN_ROLE.slug },
        update: {},
        create: { ...OWNER_SUPER_ADMIN_ROLE },
        select: { id: true },
      });
      await tx.userRole.upsert({
        where: {
          tenantId_userId_roleId: { tenantId, userId: ownerId, roleId: role.id },
        },
        create: { tenantId, userId: ownerId, roleId: role.id },
        update: {},
      });
      await tx.tenantMembership.update({
        where: { tenantId_userId: { tenantId, userId: ownerId } },
        data: { roleId: role.id },
      });

      return { record, previousKey: current?.logo_storage_key ?? null };
    });
  }

  /** Locks only the branding row; no storage I/O occurs inside this transaction. */
  swapLogo(
    tenantId: string,
    nextKey: string | null,
  ): Promise<{ previousKey: string | null } | undefined> {
    return this.prisma.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<Array<{ logo_storage_key: string | null }>>`
        SELECT logo_storage_key FROM public.tenant_branding
        WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      if (current === undefined) return undefined;
      if (current.logo_storage_key !== nextKey) {
        await tx.tenantBranding.update({ where: { tenantId }, data: { logoStorageKey: nextKey } });
      }
      return { previousKey: current.logo_storage_key };
    });
  }

  async update(tenantId: string, data: UpdateTenantBrandingData): Promise<TenantBrandingRecord> {
    return this.prisma.tenantBranding.update({
      where: { tenantId },
      data: {
        ...(data.primaryColor !== undefined ? { primaryColor: data.primaryColor } : {}),
        ...(data.secondaryColor !== undefined ? { secondaryColor: data.secondaryColor } : {}),
        ...(data.logoStorageKey !== undefined ? { logoStorageKey: data.logoStorageKey } : {}),
      },
    });
  }
}
