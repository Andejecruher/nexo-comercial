import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type { FileStorageProvider } from '../../services/ine/file-storage.provider';
import {
  GcsTenantLogoStorage,
  LocalTenantLogoStorage,
  assertTenantLogoKey,
  createTenantLogoStorage,
  tenantLogoKey,
} from '../../services/tenants/tenant-logo.storage';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ASSET_ID = '22222222-2222-4222-8222-222222222222';

describe('tenantLogoKey / assertTenantLogoKey', () => {
  it('builds the documented key from server-generated identifiers', () => {
    expect(tenantLogoKey(TENANT_ID, ASSET_ID)).toBe(
      `tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
  });

  it('rejects keys outside the tenant branding namespace', () => {
    const valid = tenantLogoKey(TENANT_ID, ASSET_ID);
    expect(assertTenantLogoKey(valid)).toBe(valid);
    for (const invalid of [
      '../etc/passwd',
      `tenants/${TENANT_ID}/branding/../${ASSET_ID}.webp`,
      `conversations/${TENANT_ID}/x/${ASSET_ID}.webp`,
      `tenants/${TENANT_ID}/branding/${ASSET_ID}.png`,
      '',
    ]) {
      expect(() => assertTenantLogoKey(invalid)).toThrow('TENANT_LOGO_KEY_INVALID');
    }
  });
});

describe('LocalTenantLogoStorage', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'tenant-logo-storage-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes the object under the root and deletes it', async () => {
    const storage = new LocalTenantLogoStorage(root, 'http://localhost:8000');
    const key = tenantLogoKey(TENANT_ID, ASSET_ID);

    await storage.put(key, Buffer.from('webp-bytes'));

    expect(await readFile(path.join(root, key))).toEqual(Buffer.from('webp-bytes'));
    await storage.delete(key);
    await expect(readFile(path.join(root, key))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('resolves to a stable public URL under the API, never a signed URL', () => {
    const storage = new LocalTenantLogoStorage(root, 'http://localhost:8000/');
    expect(storage.publicUrl(tenantLogoKey(TENANT_ID, ASSET_ID))).toBe(
      `http://localhost:8000/api/v1/public/tenant-logos/tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
  });

  it('refuses keys that escape the local root', async () => {
    const storage = new LocalTenantLogoStorage(root, 'http://localhost:8000');
    await expect(storage.put('../../outside.txt', Buffer.from('x'))).rejects.toThrow(
      'TENANT_LOGO_KEY_INVALID',
    );
  });

  it('deleting a missing object does not fail', async () => {
    const storage = new LocalTenantLogoStorage(root, 'http://localhost:8000');
    await expect(storage.delete(tenantLogoKey(TENANT_ID, ASSET_ID))).resolves.toBeUndefined();
  });

  it('does not follow a symlink planted inside the root', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'tenant-logo-outside-'));
    const brandingDir = path.join(root, 'tenants', TENANT_ID, 'branding');
    const { mkdir, symlink } = await import('fs/promises');
    await mkdir(brandingDir, { recursive: true });
    await symlink(outside, path.join(brandingDir, `${ASSET_ID}.webp`));
    const storage = new LocalTenantLogoStorage(root, 'http://localhost:8000');

    await expect(
      storage.put(tenantLogoKey(TENANT_ID, ASSET_ID), Buffer.from('x')),
    ).rejects.toThrow();
    await expect(readFile(path.join(outside, 'x'))).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(outside, { recursive: true, force: true });
  });
});

describe('GcsTenantLogoStorage', () => {
  function fakeProvider() {
    return {
      get: jest.fn<
        ReturnType<FileStorageProvider['get']>,
        Parameters<FileStorageProvider['get']>
      >(),
      put: jest.fn<
        ReturnType<FileStorageProvider['put']>,
        Parameters<FileStorageProvider['put']>
      >(),
      delete: jest.fn<
        ReturnType<FileStorageProvider['delete']>,
        Parameters<FileStorageProvider['delete']>
      >(),
    };
  }

  it('stores through the existing GCS provider and builds a public bucket URL', async () => {
    const provider = fakeProvider();
    provider.put.mockResolvedValue({
      provider: 'google_cloud_storage',
      objectId: '',
      folderId: '',
      path: '',
    });
    const storage = new GcsTenantLogoStorage(provider, 'bucket-pUBLIC');
    const key = tenantLogoKey(TENANT_ID, ASSET_ID);

    await storage.put(key, Buffer.from('webp'));
    await storage.delete(key);

    expect(provider.put).toHaveBeenCalledWith(
      expect.objectContaining({ path: key, mimeType: 'image/webp', contents: Buffer.from('webp') }),
    );
    expect(provider.delete).toHaveBeenCalledWith(key);
    expect(storage.publicUrl(key)).toBe(
      `https://storage.googleapis.com/bucket-pUBLIC/tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
  });

  it('propagates provider failures so the caller can compensate', async () => {
    const provider = fakeProvider();
    provider.put.mockRejectedValue(new Error('gcs down'));
    const storage = new GcsTenantLogoStorage(provider, 'bucket');

    await expect(storage.put(tenantLogoKey(TENANT_ID, ASSET_ID), Buffer.from('x'))).rejects.toThrow(
      'gcs down',
    );
  });
});

describe('createTenantLogoStorage', () => {
  const localOptions = {
    driver: 'local',
    localDir: 'storage/tenants',
    publicBaseUrl: 'http://localhost:8000',
    gcsPublicBucket: 'unused',
  } as const;

  it('builds the local adapter for the local driver', () => {
    const storage = createTenantLogoStorage(localOptions);
    expect(storage).toBeInstanceOf(LocalTenantLogoStorage);
    expect(storage.publicUrl(tenantLogoKey(TENANT_ID, ASSET_ID))).toBe(
      `http://localhost:8000/api/v1/public/tenant-logos/tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
  });

  it('builds the GCS adapter for the gcs driver', () => {
    const storage = createTenantLogoStorage({
      ...localOptions,
      driver: 'gcs',
      gcsPublicBucket: 'tenant-assets',
    });
    expect(storage).toBeInstanceOf(GcsTenantLogoStorage);
    expect(storage.publicUrl(tenantLogoKey(TENANT_ID, ASSET_ID))).toContain(
      'storage.googleapis.com/tenant-assets/',
    );
  });

  it('rejects an unknown driver instead of silently falling back', () => {
    expect(() => createTenantLogoStorage({ ...localOptions, driver: 's3' as never })).toThrow(
      'TENANT_LOGO_STORAGE_DRIVER_INVALID',
    );
  });
});
