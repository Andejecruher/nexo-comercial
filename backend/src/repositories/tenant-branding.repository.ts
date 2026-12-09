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
