import { ForbiddenError, NotFoundError } from '../../utils/app-error';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import type { TenantLogoService } from './tenant-logo.service';
import { TENANT_LOGO_KEY_PATTERN } from './tenant-logo.storage';
import {
  UpdateTenantBrandingSchema,
  type OwnerBrandingDto,
  type SaveOwnerBrandingData,
  type TenantBrandingDto,
  type TenantLogoUpload,
} from './tenant.contract';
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
    private readonly logo: Pick<TenantLogoService, 'publicUrl' | 'uploadForNewTenant' | 'discard'>,
  ) {}

  async saveForOwner(
    tenantId: string,
    ownerId: string,
    colors: SaveOwnerBrandingData,
    file?: TenantLogoUpload,
  ): Promise<OwnerBrandingDto> {
    const logoStorageKey = file ? await this.logo.uploadForNewTenant(tenantId, file) : undefined;
    let saved: Awaited<ReturnType<TenantBrandingRepository['saveForOwner']>>;
    try {
      saved = await this.branding.saveForOwner(tenantId, ownerId, {
        ...colors,
        ...(logoStorageKey !== undefined ? { logoStorageKey } : {}),
      });
    } catch (error) {
      if (logoStorageKey !== undefined) {
        // Do not delete a logo that may have been committed before a connection failure.
        try {
          if ((await this.branding.findByTenantId(tenantId))?.logoStorageKey !== logoStorageKey) {
            await this.logo.discard(logoStorageKey);
          }
        } catch {
          console.warn(
            '[TenantBranding] Save outcome unknown; retaining object for reconciliation',
          );
        }
      }
      throw error;
    }
    if (saved === null) {
      if (logoStorageKey !== undefined) await this.logo.discard(logoStorageKey);
      throw new ForbiddenError('Tenant ownership required');
    }
    if (logoStorageKey !== undefined && saved.previousKey !== null) {
      await this.logo.discard(saved.previousKey);
    }
    const { record } = saved;
    return {
      primaryColor: record.primaryColor,
      secondaryColor: record.secondaryColor,
      onboardingCompletedAt: record.onboardingCompletedAt,
      ...(record.logoStorageKey ? { logoUrl: this.logo.publicUrl(record.logoStorageKey) } : {}),
    };
  }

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
