import { NotFoundError } from '../../utils/app-error';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import type { TenantLogoService } from './tenant-logo.service';
import { TENANT_LOGO_KEY_PATTERN } from './tenant-logo.storage';
import { UpdateTenantBrandingSchema, type TenantBrandingDto } from './tenant.contract';
import { runAsSystem } from '../../database/tenant-context';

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

  async hasLogo(tenantId: string, key: string): Promise<boolean> {
    if (!TENANT_LOGO_KEY_PATTERN.test(key)) return false;
    // El logo público se sirve sin sesión: el tenant viene del path y la
    // lectura de branding se hace en modo sistema, no fail-closed.
    const branding = await runAsSystem(
      () => this.branding.findByTenantId(tenantId),
      'tenant-logo:public-lookup',
    );
    return branding?.logoStorageKey === key;
  }

  async getByTenantId(tenantId: string): Promise<TenantBrandingDto> {
    const record = await this.branding.findByTenantId(tenantId);
    if (record === null) throw new NotFoundError('Tenant not found');
    return toTenantBrandingDto(record, this.logo);
  }

  async update(tenantId: string, input: unknown): Promise<TenantBrandingDto> {
    const data = UpdateTenantBrandingSchema.parse(input);
    const record = await this.branding.findByTenantId(tenantId);
    if (record === null) throw new NotFoundError('Tenant not found');
    const updated = await this.branding.update(tenantId, data);
    return toTenantBrandingDto(updated, this.logo);
  }
}
