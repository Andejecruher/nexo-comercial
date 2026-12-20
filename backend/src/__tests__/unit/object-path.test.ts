import {
  assertTenantObjectPath,
  buildTenantObjectPath,
  isGcsMediaKey,
  publicObjectUrl,
  tenantIdOfKey,
} from '../../services/storage/object-path';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

describe('buildTenantObjectPath', () => {
  it('prefixes the tenant id and section', () => {
    expect(buildTenantObjectPath(TENANT_A, 'conversations', 'line', 'conv', 'att-photo.png')).toBe(
      `${TENANT_A}/conversations/line/conv/att-photo.png`,
    );
    expect(buildTenantObjectPath(TENANT_A, 'exports', 'citizens', 'a.xlsx')).toBe(
      `${TENANT_A}/exports/citizens/a.xlsx`,
    );
    expect(buildTenantObjectPath(TENANT_A, 'branding', 'asset.webp')).toBe(
      `${TENANT_A}/branding/asset.webp`,
    );
  });

  it('rejects non-UUID tenants, traversal and empty segments', () => {
    expect(() => buildTenantObjectPath('not-a-tenant', 'exports', 'a.xlsx')).toThrow(
      'TENANT_ID_INVALID',
    );
    expect(() => buildTenantObjectPath(TENANT_A, 'exports', '../a.xlsx')).toThrow(
      'TENANT_STORAGE_KEY_REJECTED',
    );
    expect(() => buildTenantObjectPath(TENANT_A, 'exports', 'a/b.xlsx')).toThrow(
      'TENANT_STORAGE_KEY_REJECTED',
    );
    expect(() => buildTenantObjectPath(TENANT_A, 'exports', '')).toThrow(
      'TENANT_STORAGE_KEY_REJECTED',
    );
    expect(() => buildTenantObjectPath(TENANT_A, 'exports')).toThrow('TENANT_STORAGE_KEY_REJECTED');
  });
});

describe('assertTenantObjectPath', () => {
  it('accepts keys of the expected tenant and strips gs:// bucket URIs', () => {
    const key = `${TENANT_A}/conversations/line/conv/att.png`;
    expect(assertTenantObjectPath(TENANT_A, key, 'conversations')).toBe(key);
    expect(assertTenantObjectPath(TENANT_A, `gs://voz_ciudadana/${key}`, 'conversations')).toBe(
      key,
    );
    const logo = `${TENANT_A}/branding/asset.webp`;
    expect(assertTenantObjectPath(TENANT_A, logo, 'branding')).toBe(logo);
  });

  it('rejects keys of another tenant, legacy unprefixed keys and wrong sections', () => {
    expect(() =>
      assertTenantObjectPath(TENANT_B, `${TENANT_A}/conversations/l/c/f.png`, 'conversations'),
    ).toThrow('TENANT_STORAGE_KEY_REJECTED');
    expect(() =>
      assertTenantObjectPath(TENANT_A, 'conversations/line/conv/att.png', 'conversations'),
    ).toThrow('TENANT_STORAGE_KEY_REJECTED');
    expect(() =>
      assertTenantObjectPath(TENANT_A, `${TENANT_A}/exports/citizens/a.xlsx`, 'conversations'),
    ).toThrow('TENANT_STORAGE_KEY_REJECTED');
    expect(() =>
      assertTenantObjectPath(TENANT_A, `${TENANT_A}/conversations/../secret.png`, 'conversations'),
    ).toThrow('TENANT_STORAGE_KEY_REJECTED');
  });
});

describe('tenantIdOfKey / isGcsMediaKey / publicObjectUrl', () => {
  it('extracts the tenant segment only from prefixed keys', () => {
    expect(tenantIdOfKey(`${TENANT_A}/campanas/Aviso/f.pdf`)).toBe(TENANT_A);
    expect(tenantIdOfKey(`gs://voz_ciudadana/${TENANT_A}/campanas/Aviso/f.pdf`)).toBe(TENANT_A);
    expect(tenantIdOfKey('campanas/Aviso/f.pdf')).toBeNull();
    expect(tenantIdOfKey('12345')).toBeNull();
  });

  it('recognizes only tenant-prefixed conversation keys as GCS media', () => {
    expect(isGcsMediaKey(`${TENANT_A}/conversations/line/conv/att.png`)).toBe(true);
    expect(isGcsMediaKey(`gs://voz_ciudadana/${TENANT_A}/conversations/l/c/f.png`)).toBe(true);
    expect(isGcsMediaKey('conversations/line/conv/att.png')).toBe(false);
    expect(isGcsMediaKey('12345')).toBe(false);
  });

  it('builds encoded public urls under the bucket', () => {
    expect(publicObjectUrl('voz_ciudadana_public', `${TENANT_A}/campanas/Aviso/f.pdf`)).toBe(
      `https://storage.googleapis.com/voz_ciudadana_public/${TENANT_A}/campanas/Aviso/f.pdf`,
    );
  });
});
