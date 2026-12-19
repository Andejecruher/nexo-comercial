import type { FileStorageProvider } from '../../services/ine/file-storage.provider';
import {
  GcsTenantLogoStorage,
  assertTenantLogoKey,
  normalizeTenantLogoKey,
  tenantLogoKey,
} from '../../services/tenants/tenant-logo.storage';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ASSET_ID = '22222222-2222-4222-8222-222222222222';

describe('tenantLogoKey / assertTenantLogoKey', () => {
  it('builds the multi-tenant key from server-generated identifiers', () => {
    expect(tenantLogoKey(TENANT_ID, ASSET_ID)).toBe(`${TENANT_ID}/branding/${ASSET_ID}.webp`);
  });

  it('rejects keys outside the tenant branding namespace', () => {
    const valid = tenantLogoKey(TENANT_ID, ASSET_ID);
    expect(assertTenantLogoKey(valid)).toBe(valid);
    for (const invalid of [
      '../etc/passwd',
      `${TENANT_ID}/branding/../${ASSET_ID}.webp`,
      `conversations/${TENANT_ID}/x/${ASSET_ID}.webp`,
      `tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
      `not-a-tenant/branding/${ASSET_ID}.webp`,
      `${TENANT_ID}/branding/${ASSET_ID}.png`,
      '',
    ]) {
      expect(() => assertTenantLogoKey(invalid)).toThrow('TENANT_LOGO_KEY_INVALID');
    }
  });

  it('normalizes legacy local-disk keys to the GCS object the migration uploads', () => {
    expect(normalizeTenantLogoKey(`tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`)).toBe(
      `${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
    const current = tenantLogoKey(TENANT_ID, ASSET_ID);
    expect(normalizeTenantLogoKey(current)).toBe(current);
    expect(() => normalizeTenantLogoKey('secret/env.webp')).toThrow('TENANT_LOGO_KEY_INVALID');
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

  it('stores through the GCS provider with immutable cache metadata and a public URL', async () => {
    const provider = fakeProvider();
    provider.put.mockResolvedValue({
      provider: 'google_cloud_storage',
      objectId: '',
      folderId: '',
      path: '',
    });
    const storage = new GcsTenantLogoStorage(provider, 'voz_ciudadana_public');
    const key = tenantLogoKey(TENANT_ID, ASSET_ID);

    await storage.put(key, Buffer.from('webp'));
    await storage.delete(key);

    expect(provider.put).toHaveBeenCalledWith(
      expect.objectContaining({
        path: key,
        mimeType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
        contents: Buffer.from('webp'),
      }),
    );
    expect(provider.delete).toHaveBeenCalledWith(key);
    expect(storage.publicUrl(key)).toBe(
      `https://storage.googleapis.com/voz_ciudadana_public/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    );
  });

  it('propagates provider failures so the caller can compensate', async () => {
    const provider = fakeProvider();
    provider.put.mockRejectedValue(new Error('gcs down'));
    const storage = new GcsTenantLogoStorage(provider, 'voz_ciudadana_public');

    await expect(storage.put(tenantLogoKey(TENANT_ID, ASSET_ID), Buffer.from('x'))).rejects.toThrow(
      'gcs down',
    );
  });
});
