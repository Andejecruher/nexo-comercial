import { constants as fsConstants } from 'fs';
import { mkdir, open, realpath, unlink } from 'fs/promises';
import path from 'path';

/**
 * Minimal object-storage port for commercial catalog images (Phase 6).
 *
 * Only the server-generated object key is persisted in PostgreSQL; URLs are
 * always derived. Local filesystem storage is a development adapter with
 * explicit limits (see the acceptance report): it is not replicated, has no
 * lifecycle policy and must be replaced by a managed object store for
 * production. The port isolates that future migration.
 */
export interface CatalogImageStorage {
  /** Writes the object. Fails if the key is outside the catalog namespace. */
  put(key: string, contents: Buffer): Promise<void>;
  /** Removes the object. Succeeds when the object no longer exists. */
  delete(key: string): Promise<void>;
  /** Reads the object, refusing symlinks and paths outside the root. */
  read(key: string): Promise<Buffer | undefined>;
}

export const CATALOG_IMAGE_MIME_TYPE = 'image/webp';

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const CATALOG_IMAGE_KEY_PATTERN = new RegExp(
  `^tenants/${UUID_PATTERN}/catalog/${UUID_PATTERN}/${UUID_PATTERN}\\.webp$`,
);

/** Builds the storage key from server-generated identifiers only. */
export function catalogImageKey(tenantId: string, itemId: string, assetId: string): string {
  return `tenants/${tenantId}/catalog/${itemId}/${assetId}.webp`;
}

/** Validates a key before it reaches the filesystem. */
export function assertCatalogImageKey(key: string): string {
  if (!CATALOG_IMAGE_KEY_PATTERN.test(key)) throw new Error('CATALOG_IMAGE_KEY_INVALID');
  return key;
}

export class LocalCatalogImageStorage implements CatalogImageStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolve(key: string): string {
    return path.resolve(this.rootDir, assertCatalogImageKey(key));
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
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return undefined;
      }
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
}

export interface CatalogImageStorageOptions {
  driver: 'local';
  localDir: string;
}

export function createCatalogImageStorage(
  options: CatalogImageStorageOptions,
): CatalogImageStorage {
  switch (options.driver) {
    case 'local':
      return new LocalCatalogImageStorage(options.localDir);
    default:
      throw new Error(`CATALOG_IMAGE_STORAGE_DRIVER_INVALID:${String(options.driver)}`);
  }
}
