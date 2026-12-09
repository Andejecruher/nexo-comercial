import { NotFoundError } from '../../utils/app-error';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import type { TenantLogoService } from './tenant-logo.service';
import {
  UpdateTenantBrandingSchema,
  type TenantBrandingDto,
  type UpdateTenantBrandingInput,
} from './tenant.contract';

export function toTenantBrandingDto(
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoStorageKey: string | null;
    updatedAt: Date;
  },
  logo: Pick<TenantLogoService, 'publicUrl'>,
): TenantBrandingDto {
  return {
    primaryColor: branding.primaryColor,
    secondaryColor: branding.secondaryColor,
    ...(typeof branding.logoStorageKey === 'string'
      ? { logoUrl: logo.publicUrl(branding.logoStorageKey) }
      : {}),
    updatedAt: branding.updatedAt,
  };
}

export class TenantBrandingService {
  constructor(
    private readonly branding: TenantBrandingRepository,
    private readonly logo: Pick<TenantLogoService, 'publicUrl'>,
  ) {}

  async getByTenantId(tenantId: string): Promise<TenantBrandingDto> {
    const record = await this.branding.findByTenantId(tenantId);
    if (record === null) throw new NotFoundError('Tenant not found');
    return toTenantBrandingDto(record, this.logo);
  }

  async update(tenantId: string, input: UpdateTenantBrandingInput): Promise<TenantBrandingDto> {
    const data = UpdateTenantBrandingSchema.parse(input);
    const record = await this.branding.findByTenantId(tenantId);
    if (record === null) throw new NotFoundError('Tenant not found');
    const updated = await this.branding.update(tenantId, data);
    return toTenantBrandingDto(updated, this.logo);
  }
}
