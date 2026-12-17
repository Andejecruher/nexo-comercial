import type { Prisma, TenantStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, NotFoundError } from '../../utils/app-error';
import type { TenantRepository } from '../../repositories/tenant.repository';
import {
  TenantListQuerySchema,
  TenantSlugShapeSchema,
  TENANT_RESERVED_SLUGS,
  TenantStatusSchema,
  UpdateTenantSchema,
  type TenantDto,
} from './tenant.contract';
import { toTenantDto } from './tenant.mapper';
import type { TenantLogoService } from './tenant-logo.service';

export interface TenantListParams {
  cursor?: string;
  limit: number;
  search?: string;
  status?: TenantStatus;
}

export interface TenantListPage {
  items: TenantDto[];
  meta: { count: number; hasNextPage: boolean; nextCursor?: string };
}

/**
 * Read/update use cases for existing tenants.
 *
 * Creation is centralized in {@link TenantProvisioningService} because every new
 * tenant now requires an Owner account and an activation invitation.
 */
export class TenantService {
  constructor(
    private readonly tenants: TenantRepository,
    private readonly logo: Pick<TenantLogoService, 'publicUrl'>,
  ) {}

  /** Informational availability check; the PostgreSQL unique index is the real guard. */
  async checkSlug(rawSlug: string): Promise<{ slug: string; available: boolean }> {
    const slug = TenantSlugShapeSchema.parse(rawSlug);
    if (TENANT_RESERVED_SLUGS.has(slug)) return { slug, available: false };
    return { slug, available: !(await this.tenants.slugExists(slug)) };
  }

  async list(params: TenantListParams): Promise<TenantListPage> {
    const filters = TenantListQuerySchema.parse({ search: params.search, status: params.status });
    const after = params.cursor;
    if (after !== undefined && !z.uuid().safeParse(after).success) {
      throw AppError.badRequest('Invalid pagination cursor');
    }
    const search = filters.search ? escapeLike(filters.search) : undefined;
    const and: Prisma.TenantWhereInput[] = [];
    if (search !== undefined) {
      and.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { slug: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    const rows = await this.tenants.list({
      where: {
        ...(filters.status !== undefined ? { status: filters.status } : {}),
        ...(after !== undefined ? { id: { gt: after } } : {}),
        AND: and,
      },
      limit: params.limit,
    });

    const hasNextPage = rows.length > params.limit;
    const items = (hasNextPage ? rows.slice(0, -1) : rows).map((row) =>
      toTenantDto(row, this.logo),
    );
    const last = items.at(-1);
    return {
      items,
      meta: {
        count: items.length,
        hasNextPage,
        ...(hasNextPage && last !== undefined ? { nextCursor: last.id } : {}),
      },
    };
  }

  async getById(id: string): Promise<TenantDto> {
    const tenant = await this.tenants.findById(id);
    if (tenant === null) throw new NotFoundError('Tenant not found');
    return toTenantDto(tenant, this.logo);
  }

  async updateInfo(id: string, input: unknown): Promise<TenantDto> {
    const data = UpdateTenantSchema.parse(input);
    await this.getById(id);
    return toTenantDto(await this.tenants.update(id, data), this.logo);
  }

  /**
   * Administrative status change only; it grants no access to existing modules.
   * Transitions toward `pending` are never allowed: a tenant that left the
   * onboarding state cannot silently re-enter it (reactivation is `active`).
   */
  async updateStatus(id: string, status: unknown): Promise<TenantDto> {
    const parsed = TenantStatusSchema.parse(status);
    const current = await this.getById(id);
    if (parsed !== current.status && parsed === 'pending') {
      throw new AppError(
        'A tenant cannot return to the pending state',
        409,
        'TENANT_STATUS_TRANSITION_INVALID',
      );
    }
    return toTenantDto(await this.tenants.updateStatus(id, parsed), this.logo);
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export { toTenantDto } from './tenant.mapper';
