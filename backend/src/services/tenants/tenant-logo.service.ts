import { randomUUID } from 'crypto';
import { NotFoundError } from '../../utils/app-error';
import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import { processTenantLogo } from './tenant-logo.image';
import { assertTenantLogoKey, tenantLogoKey, type TenantLogoStorage } from './tenant-logo.storage';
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
  ) {}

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
    const current = await this.branding.findByTenantId(tenantId);
    if (current === null) throw new NotFoundError('Tenant not found');

    const key = await this.store(tenantId, file);
    try {
      await this.branding.update(tenantId, { logoStorageKey: key });
    } catch (error) {
      // The reference still points to the previous logo: remove the orphan.
      await this.discard(key);
      throw error;
    }
    if (typeof current.logoStorageKey === 'string' && current.logoStorageKey !== key) {
      await this.discard(current.logoStorageKey);
    }
    return this.storage.publicUrl(key);
  }

  /** Removes the reference and then the stored object. */
  async remove(tenantId: string): Promise<void> {
    const current = await this.branding.findByTenantId(tenantId);
    if (current === null) throw new NotFoundError('Tenant not found');
    if (typeof current.logoStorageKey !== 'string') return;

    await this.branding.update(tenantId, { logoStorageKey: null });
    await this.discard(current.logoStorageKey);
  }

  /** Best-effort cleanup used when a database write failed after a successful upload. */
  async discard(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      console.error('[TenantLogoService] No se pudo eliminar el logotipo huérfano', {
        key,
        error,
      });
    }
  }

  publicUrl(key: string): string {
    return this.storage.publicUrl(assertTenantLogoKey(key));
  }

  private async store(tenantId: string, file: TenantLogoUpload): Promise<string> {
    const processed = await processTenantLogo(file);
    const key = tenantLogoKey(tenantId, randomUUID());
    await this.storage.put(key, processed.contents);
    return key;
  }
}
