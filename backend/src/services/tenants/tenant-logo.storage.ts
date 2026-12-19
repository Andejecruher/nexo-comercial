import path from 'path';
import { env } from '../../config/env.config';
import { GCSFileStorageProvider } from '../ine/gcs-file-storage.provider';
import {
  assertTenantObjectPath,
  buildTenantObjectPath,
  publicObjectUrl,
} from '../storage/object-path';
import type { FileStorageProvider } from '../ine/file-storage.provider';
import { TENANT_LOGO_MIME_TYPE } from './tenant-logo.image';

/**
 * Minimal object storage port for tenant logos.
 *
 * Tenant logos always live in the public GCS bucket: object names are
 * `{tenant_id}/branding/<asset_id>.webp`, the same multi-tenant convention as
 * campaign and conversation media. Only the object key is persisted in
 * PostgreSQL; URLs are derived from the bucket and never signed.
 */
export interface TenantLogoStorage {
  read(key: string): Promise<Buffer | undefined>;
  /** Writes the object. Fails if the key is outside the tenant branding namespace. */
  put(key: string, contents: Buffer): Promise<void>;
  /** Removes the object. Succeeds when the object no longer exists. */
  delete(key: string): Promise<void>;
  /** Stable public URL for the key. Never a temporary signed URL. */
  publicUrl(key: string): string;
}

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const TENANT_LOGO_KEY_PATTERN = new RegExp(
  `^${UUID_PATTERN}/branding/${UUID_PATTERN}\\.webp$`,
);
/** Pre-GCS keys: `tenants/<tenantId>/branding/<assetId>.webp` (local disk era). */
const LEGACY_TENANT_LOGO_KEY_PATTERN = new RegExp(
  `^tenants/(${UUID_PATTERN})/branding/(${UUID_PATTERN})\\.webp$`,
);

/** Builds the storage key from server-generated identifiers only. */
export function tenantLogoKey(tenantId: string, assetId: string): string {
  return buildTenantObjectPath(tenantId, 'branding', `${assetId}.webp`);
}

/** Validates a key before it reaches GCS, including its tenant/section isolation. */
export function assertTenantLogoKey(key: string): string {
  if (!TENANT_LOGO_KEY_PATTERN.test(key)) {
    throw new Error('TENANT_LOGO_KEY_INVALID');
  }
  return assertTenantObjectPath(key.split('/')[0]!, key, 'branding');
}

/**
 * Resolves the object name used to derive a public URL.
 *
 * Legacy local keys are deterministically mapped to the GCS object the
 * migration script uploads, so a not-yet-migrated row degrades to a broken
 * image instead of failing the whole branding response.
 */
export function normalizeTenantLogoKey(key: string): string {
  const legacy = LEGACY_TENANT_LOGO_KEY_PATTERN.exec(key);
  if (legacy) return `${legacy[1]}/branding/${legacy[2]}.webp`;
  return assertTenantLogoKey(key);
}

export class GcsTenantLogoStorage implements TenantLogoStorage {
  constructor(
    private readonly provider: Pick<FileStorageProvider, 'get' | 'put' | 'delete'>,
    private readonly bucketName: string,
  ) {}

  read(key: string): Promise<Buffer> {
    return this.provider.get(assertTenantLogoKey(key));
  }

  async put(key: string, contents: Buffer): Promise<void> {
    const objectName = assertTenantLogoKey(key);
    await this.provider.put({
      path: objectName,
      mimeType: TENANT_LOGO_MIME_TYPE,
      filename: path.posix.basename(objectName),
      // Object names are immutable (a new uuid per upload), so the public
      // bucket entry can be cached indefinitely.
      cacheControl: 'public, max-age=31536000, immutable',
      contents,
    });
  }

  async delete(key: string): Promise<void> {
    await this.provider.delete(assertTenantLogoKey(key));
  }

  publicUrl(key: string): string {
    return publicObjectUrl(this.bucketName, normalizeTenantLogoKey(key));
  }
}

/** Builds the GCS-only storage from the validated environment configuration. */
export function createTenantLogoStorageFromEnv(): TenantLogoStorage {
  return new GcsTenantLogoStorage(
    new GCSFileStorageProvider(undefined, env.GCS_PUBLIC_BUCKET),
    env.GCS_PUBLIC_BUCKET,
  );
}
