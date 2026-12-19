import { randomUUID } from 'crypto';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import { AppError, NotFoundError } from '../../utils/app-error';
import { processTenantLogo } from './tenant-logo.image';
import {
  normalizeTenantLogoKey,
  tenantLogoKey,
  type TenantLogoStorage,
} from './tenant-logo.storage';
import type { TenantLogoUpload } from './tenant.contract';

/**
 * Coordinates logo files between object storage and the `tenant_branding` row.
 *
 * PostgreSQL and object storage share no distributed transaction, so every flow
 * writes the new object first, then the reference, and deletes garbage afterwards.
 */
export class TenantLogoService {
  constructor(
    private readonly storage: TenantLogoStorage,
    private readonly branding: TenantBrandingRepository,
  ) { }

  /** Validates, optimizes and stores a logo for a tenant that is being created. */
  async uploadForNewTenant(tenantId: string, file: TenantLogoUpload): Promise<string> {
    const key = await this.store(tenantId, file);
    return key;
  }

  /**
   * Replaces the logo of an existing tenant. Returns the public URL of the new logo.
   * The previous object is deleted only after the reference was updated.
   */
  async upload(tenantId: string, file: TenantLogoUpload): Promise<string> {
    if ((await this.branding.findByTenantId(tenantId)) === null)
      throw new NotFoundError('Tenant not found');

    const key = await this.store(tenantId, file);
    let swapped: Awaited<ReturnType<TenantBrandingRepository['swapLogo']>>;
    try {
      swapped = await this.branding.swapLogo(tenantId, key);
    } catch (error) {
      // A failed commit acknowledgement is not proof of a rollback.
      try {
        if ((await this.branding.findByTenantId(tenantId))?.logoStorageKey !== key)
          await this.discard(key);
      } catch {
        console.warn('[TenantLogo] Swap outcome unknown; retaining object for reconciliation', {
          key,
        });
      }
      throw error;
    }
    if (swapped === undefined) {
      await this.discard(key);
      throw new NotFoundError('Tenant not found');
    }
    if (typeof swapped.previousKey === 'string' && swapped.previousKey !== key)
      await this.discard(swapped.previousKey);
    return this.storage.publicUrl(key);
  }

  /** Removes the reference and then the stored object. */
  async remove(tenantId: string): Promise<void> {
    const swapped = await this.branding.swapLogo(tenantId, null);
    if (swapped === undefined) throw new NotFoundError('Tenant not found');
    if (typeof swapped.previousKey === 'string') await this.discard(swapped.previousKey);
  }

  /** Best-effort cleanup used when a database write failed after a successful upload. */
  async discard(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch {
      console.error('[TenantLogo] Object cleanup failed; reconciliation required', { key });
    }
  }

  publicUrl(key: string): string {
    // Legacy keys are normalized to their GCS object name; invalid ones throw.
    return this.storage.publicUrl(normalizeTenantLogoKey(key));
  }

  private async store(tenantId: string, file: TenantLogoUpload): Promise<string> {
    const processed = await processTenantLogo(file);
    const key = tenantLogoKey(tenantId, randomUUID());
    try {
      await this.storage.put(key, processed.contents);
    } catch {
      await this.discard(key);
      throw new AppError('Could not store tenant logo', 500, 'TENANT_LOGO_STORAGE_FAILED');
    }
    return key;
  }
}
