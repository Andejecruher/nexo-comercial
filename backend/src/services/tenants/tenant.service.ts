import { randomUUID } from 'crypto';
import { TenantStatus } from '@prisma/client';
import { AppError, NotFoundError } from '../../utils/app-error';
import type { TenantRepository, TenantWithBranding } from '../../repositories/tenant.repository';
import { mapPrismaError } from '../../utils/prisma-errors';
import { toTenantBrandingDto } from './tenant-branding.service';
import type { TenantLogoService } from './tenant-logo.service';
import {
  CreateTenantSchema,
  TenantListQuerySchema,
  TenantSlugShapeSchema,
  TENANT_RESERVED_SLUGS,
  TenantStatusSchema,
  UpdateTenantSchema,
  type CreateTenantInput,
  type TenantDto,
  type TenantLogoUpload,
  type TenantRegistrationReceipt,
  type UpdateTenantInput,
} from './tenant.contract';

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

/** Prisma unique-violation on `tenants.slug`: the definitive uniqueness guarantee. */
function isSlugUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as { code?: unknown; meta?: { target?: unknown } };
  return (
    code === 'P2002' &&
    Array.isArray(meta?.target) &&
    meta.target.some((target: unknown) => typeof target === 'string' && target.includes('slug'))
  );
}

function slugTaken(): AppError {
  return new AppError('El identificador ya está en uso.', 409, 'TENANT_SLUG_TAKEN');
}

interface CursorPosition {
  createdAt: string;
  id: string;
}

function encodeCursor(position: CursorPosition): string {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): CursorPosition {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as CursorPosition;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string')
      throw new Error('shape');
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) throw new Error('date');
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw AppError.badRequest('Cursor de paginación inválido.');
  }
}

export function toTenantDto(
  tenant: TenantWithBranding,
  logo: Pick<TenantLogoService, 'publicUrl'>,
): TenantDto {
  if (tenant.branding === null) {
    // Tenant and branding are always created together; this would indicate data corruption.
    throw new AppError('Tenant branding is missing', 500, 'TENANT_BRANDING_MISSING');
  }
  const branding = toTenantBrandingDto(tenant.branding, logo);
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    status: tenant.status,
    branding,
    createdAt: tenant.createdAt,
    contactEmail: tenant.contactEmail,
    ...(tenant.contactPhone !== null ? { contactPhone: tenant.contactPhone } : {}),
    timezone: tenant.timezone,
    currency: tenant.currency,
    updatedAt: tenant.updatedAt,
  };
}

/** Safe receipt for the public registration endpoint. */
export function toTenantReceipt(
  tenant: TenantWithBranding,
  logo: Pick<TenantLogoService, 'publicUrl'>,
): TenantRegistrationReceipt {
  const dto = toTenantDto(tenant, logo);
  return {
    id: dto.id,
    name: dto.name,
    slug: dto.slug,
    status: dto.status,
    branding: dto.branding,
    createdAt: dto.createdAt,
  };
}

export class TenantService {
  constructor(
    private readonly tenants: TenantRepository,
    private readonly logo: Pick<TenantLogoService, 'uploadForNewTenant' | 'discard' | 'publicUrl'>,
  ) {}

  /**
   * Single creation use case shared by public registration and the admin API.
   * The status is always `pending`; the logo is stored first and removed again if
   * the database transaction fails.
   */
  async create(
    input: CreateTenantInput,
    logoFile?: TenantLogoUpload,
  ): Promise<TenantRegistrationReceipt> {
    const data = CreateTenantSchema.parse(input);
    const id = randomUUID();
    let logoStorageKey: string | undefined;
    if (logoFile !== undefined) {
      logoStorageKey = await this.logo.uploadForNewTenant(id, logoFile);
    }

    let tenant: TenantWithBranding;
    try {
      tenant = await this.tenants.transaction((tx) =>
        this.tenants.createWithBranding(
          {
            id,
            name: data.name,
            slug: data.slug,
            contactEmail: data.contactEmail,
            ...(data.contactPhone !== undefined ? { contactPhone: data.contactPhone } : {}),
            timezone: data.timezone,
            currency: data.currency,
            branding: {
              primaryColor: data.primaryColor,
              secondaryColor: data.secondaryColor,
              ...(logoStorageKey !== undefined ? { logoStorageKey } : {}),
            },
          },
          tx,
        ),
      );
    } catch (error) {
      if (logoStorageKey !== undefined) await this.logo.discard(logoStorageKey);
      throw isSlugUniqueViolation(error) ? slugTaken() : mapPrismaError(error);
    }
    return toTenantReceipt(tenant, this.logo);
  }

  /** Informational availability check; the PostgreSQL unique index is the real guard. */
  async checkSlug(rawSlug: string): Promise<{ slug: string; available: boolean }> {
    const slug = TenantSlugShapeSchema.parse(rawSlug);
    if (TENANT_RESERVED_SLUGS.has(slug)) return { slug, available: false };
    return { slug, available: !(await this.tenants.slugExists(slug)) };
  }

  async list(params: TenantListParams): Promise<TenantListPage> {
    const filters = TenantListQuerySchema.parse({ search: params.search, status: params.status });
    const before = params.cursor !== undefined ? decodeCursor(params.cursor) : undefined;
    const search = filters.search !== undefined ? `%${escapeLike(filters.search)}%` : undefined;

    const rows = await this.tenants.list({
      where: {
        ...(filters.status !== undefined ? { status: filters.status } : {}),
        ...(search !== undefined
          ? { OR: [{ name: { contains: search } }, { slug: { contains: search } }] }
          : {}),
        ...(before !== undefined
          ? {
              OR: [
                { createdAt: { lt: new Date(before.createdAt) } },
                { createdAt: new Date(before.createdAt), id: { lt: before.id } },
              ],
            }
          : {}),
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
        ...(hasNextPage && last !== undefined
          ? { nextCursor: encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id }) }
          : {}),
      },
    };
  }

  async getById(id: string): Promise<TenantDto> {
    const tenant = await this.tenants.findById(id);
    if (tenant === null) throw new NotFoundError('Tenant not found');
    return toTenantDto(tenant, this.logo);
  }

  async updateInfo(id: string, input: UpdateTenantInput): Promise<TenantDto> {
    const data = UpdateTenantSchema.parse(input);
    await this.getById(id);
    return toTenantDto(await this.tenants.update(id, data), this.logo);
  }

  /** Administrative status change only; it grants no access to existing modules. */
  async updateStatus(id: string, status: string): Promise<TenantDto> {
    const parsed = TenantStatusSchema.parse(status);
    await this.getById(id);
    return toTenantDto(await this.tenants.updateStatus(id, parsed), this.logo);
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
