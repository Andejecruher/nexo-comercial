import { Prisma, TenantStatus } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import type { UpdateTenantData } from '../services/tenants/tenant.contract';

const tenantInclude = { branding: true } as const;

export type TenantWithBranding = Prisma.TenantGetPayload<{ include: typeof tenantInclude }>;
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
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoStorageKey?: string;
  };
}

export interface ListTenantsParams {
  where: Prisma.TenantWhereInput;
  limit: number;
}

export class TenantRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn);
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

  async findById(id: string): Promise<TenantWithBranding | null> {
    return this.prisma.tenant.findUnique({ where: { id }, include: tenantInclude });
  }

  async slugExists(slug: string): Promise<boolean> {
    return (await this.prisma.tenant.findFirst({ where: { slug }, select: { id: true } })) !== null;
  }

  async list(params: ListTenantsParams): Promise<TenantWithBranding[]> {
    return this.prisma.tenant.findMany({
      where: params.where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
