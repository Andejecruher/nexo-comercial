import { constants as fsConstants } from 'fs';
import { mkdir, open, realpath, unlink } from 'fs/promises';
import path from 'path';
import { env } from '../../config/env.config';
import { GCSFileStorageProvider } from '../ine/gcs-file-storage.provider';
import type { FileStorageProvider } from '../ine/file-storage.provider';

/**
 * Minimal object storage port for tenant logos.
 *
 * The backend already has a generic GCS primitive (`GCSFileStorageProvider`) but no
 * adapter that also covers local development, so this port wraps that primitive for
 * production and adds a filesystem adapter for development. Only the object key is
 * persisted in PostgreSQL; URLs are always derived and never signed.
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

export const TENANT_LOGO_MIME_TYPE = 'image/webp';
export const TENANT_LOGO_PUBLIC_ROUTE = '/api/v1/public/tenant-logos';

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const TENANT_LOGO_KEY_PATTERN = new RegExp(
  `^tenants/${UUID_PATTERN}/branding/${UUID_PATTERN}\\.webp$`,
);

/** Builds the storage key from server-generated identifiers only. */
export function tenantLogoKey(tenantId: string, assetId: string): string {
  return `tenants/${tenantId}/branding/${assetId}.webp`;
}

/** Validates a key before it reaches the filesystem or GCS. */
export function assertTenantLogoKey(key: string): string {
  if (!TENANT_LOGO_KEY_PATTERN.test(key)) {
    throw new Error('TENANT_LOGO_KEY_INVALID');
  }
  return key;
}

export class LocalTenantLogoStorage implements TenantLogoStorage {
  private readonly rootDir: string;

  constructor(
    rootDir: string,
    private readonly publicBaseUrl: string,
  ) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolve(key: string): string {
    return path.resolve(this.rootDir, assertTenantLogoKey(key));
  }

  async read(key: string): Promise<Buffer | undefined> {
    const filePath = this.resolve(key);
    try {
      const [root, parent] = await Promise.all([
        realpath(this.rootDir),
        realpath(path.dirname(filePath)),
      ]);
      if (parent !== path.join(root, path.dirname(key))) return undefined;
      const handle = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      try {
        if (!(await handle.stat()).isFile()) return undefined;
        return await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
        return undefined;
      throw error;
    }
  }

  async put(key: string, contents: Buffer): Promise<void> {
    const filePath = this.resolve(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    // O_EXCL refuses to follow a symlink planted at the target path.
    const handle = await open(
      filePath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o644,
    );
    try {
      await handle.writeFile(contents);
    } finally {
      await handle.close();
    }
  }

  async delete(key: string): Promise<void> {
    await unlink(this.resolve(key)).catch((error: unknown) => {
      if ((error as { code?: string }).code !== 'ENOENT') throw error;
    });
  }

  publicUrl(key: string): string {
    const base = this.publicBaseUrl.replace(/\/+$/, '');
    return `${base}${TENANT_LOGO_PUBLIC_ROUTE}/${assertTenantLogoKey(key)}`;
  }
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
      contents,
    });
  }

  async delete(key: string): Promise<void> {
    await this.provider.delete(assertTenantLogoKey(key));
  }

  publicUrl(key: string): string {
    const encodedPath = assertTenantLogoKey(key).split('/').map(encodeURIComponent).join('/');
    return `https://storage.googleapis.com/${this.bucketName}/${encodedPath}`;
  }
}

export type TenantLogoStorageDriver = 'local' | 'gcs';

export interface TenantLogoStorageOptions {
  driver: TenantLogoStorageDriver;
  /** Local filesystem root, used by the `local` driver. */
  localDir: string;
  /** Public origin of the API, used by the `local` driver to build logo URLs. */
  publicBaseUrl: string;
  /** Public bucket, used by the `gcs` driver. */
  gcsPublicBucket: string;
}

export function createTenantLogoStorage(options: TenantLogoStorageOptions): TenantLogoStorage {
  switch (options.driver) {
    case 'local':
      return new LocalTenantLogoStorage(options.localDir, options.publicBaseUrl);
    case 'gcs':
      return new GcsTenantLogoStorage(
        new GCSFileStorageProvider(undefined, options.gcsPublicBucket),
        options.gcsPublicBucket,
      );
    default:
      throw new Error(`TENANT_LOGO_STORAGE_DRIVER_INVALID:${String(options.driver)}`);
  }
}

/** Builds the storage from the validated environment configuration. */
export function createTenantLogoStorageFromEnv(): TenantLogoStorage {
  const bucket = env.TENANT_LOGO_GCS_BUCKET;
  if (env.TENANT_LOGO_STORAGE_DRIVER === 'gcs' && bucket === undefined) {
    throw new Error('TENANT_LOGO_GCS_BUCKET is required when using the gcs driver');
  }
  return createTenantLogoStorage({
    driver: env.TENANT_LOGO_STORAGE_DRIVER,
    localDir: env.TENANT_LOGO_LOCAL_DIR,
    publicBaseUrl: env.TENANT_LOGO_PUBLIC_ORIGIN ?? `http://localhost:${env.PORT}`,
    gcsPublicBucket: bucket ?? '',
  });
}
