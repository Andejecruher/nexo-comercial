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
