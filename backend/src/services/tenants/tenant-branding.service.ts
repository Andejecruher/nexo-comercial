import { ForbiddenError, NotFoundError } from '../../utils/app-error';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import type { TenantLogoService } from './tenant-logo.service';
import {
  UpdateTenantBrandingSchema,
  type OwnerBrandingDto,
  type SaveOwnerBrandingData,
  type TenantBrandingDto,
  type TenantLogoUpload,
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
    private readonly logo: Pick<TenantLogoService, 'publicUrl' | 'uploadForNewTenant' | 'discard'>,
  ) {}

  async saveForOwner(
    tenantId: string,
    ownerId: string,
    colors: SaveOwnerBrandingData,
    file?: TenantLogoUpload,
  ): Promise<OwnerBrandingDto> {
    const { removeLogo, ...colorData } = colors;
    const uploadedKey = file ? await this.logo.uploadForNewTenant(tenantId, file) : undefined;
    // undefined keeps the current logo; null clears it; a key replaces it.
    const logoStorageKey = uploadedKey ?? (removeLogo ? null : undefined);
    let saved: Awaited<ReturnType<TenantBrandingRepository['saveForOwner']>>;
    try {
      saved = await this.branding.saveForOwner(tenantId, ownerId, {
        ...colorData,
        ...(logoStorageKey !== undefined ? { logoStorageKey } : {}),
      });
    } catch (error) {
      if (uploadedKey !== undefined) {
        // A read cannot distinguish rollback from a commit that is not visible yet.
        // Leave the object for reconciliation instead of invalidating a possible reference.
        console.warn('[TenantBranding] Save outcome unknown; retaining object for reconciliation', {
          tenantId,
          logoStorageKey: uploadedKey,
        });
      }
      throw error;
    }
    if (saved === null) {
      if (uploadedKey !== undefined) await this.logo.discard(uploadedKey);
      throw new ForbiddenError('Tenant ownership required');
    }
    if (
      logoStorageKey !== undefined &&
      saved.previousKey !== null &&
      saved.previousKey !== logoStorageKey
    ) {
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
