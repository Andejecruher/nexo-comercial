import { Readable } from 'stream';
import { PrivateTenantMediaStore } from '../../services/media/private-tenant-media.store';

const tenantA = '00000000-0000-4000-8000-00000000000a';
const tenantB = '00000000-0000-4000-8000-00000000000b';
const attachmentId = '00000000-0000-4000-8000-0000000000aa';

function fakeStorage(): { put: jest.Mock; getSignedUrl: jest.Mock; delete: jest.Mock } {
  return {
    put: jest.fn().mockImplementation(async ({ key }) => ({
      storageKey: key,
      fileSizeBytes: 4n,
      checksumSha256: 'sha',
    })),
    getSignedUrl: jest.fn().mockResolvedValue({
      url: 'https://storage.googleapis.com/private/signed',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    }),
    delete: jest.fn().mockResolvedValue(undefined),
  };
}

describe('PrivateTenantMediaStore', () => {
  const original = process.env.GCS_PRIVATE_MEDIA_BUCKET;
  afterEach(() => {
    if (original === undefined) delete process.env.GCS_PRIVATE_MEDIA_BUCKET;
    else process.env.GCS_PRIVATE_MEDIA_BUCKET = original;
  });

  it('fails closed without a private bucket and never touches storage', async () => {
    delete process.env.GCS_PRIVATE_MEDIA_BUCKET;
    const storage = fakeStorage();
    const store = new PrivateTenantMediaStore(() => storage, undefined);
    await expect(
      store.put({
        tenantId: tenantA,
        category: 'templates',
        filename: 'a.png',
        mimeType: 'image/png',
        buffer: Buffer.from('png'),
      }),
    ).rejects.toMatchObject({ code: 'PRIVATE_MEDIA_NOT_CONFIGURED' });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('generates a server-side tenant namespace and ignores traversal in the filename', async () => {
    const storage = fakeStorage();
    const store = new PrivateTenantMediaStore(() => storage, 'private-bucket');
    const result = await store.put({
      tenantId: tenantA,
      category: 'templates',
      attachmentId,
      filename: '../../secret.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
    });
    expect(result.storageKey).toBe(
      `tenants/${tenantA}/templates/${attachmentId}/_.._secret.png`,
    );
    expect(storage.put).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `tenants/${tenantA}/templates/${attachmentId}/_.._secret.png`,
        attachmentId,
        mimeType: 'image/png',
        kind: 'image',
      }),
    );
    expect(storage.put.mock.calls[0][0].stream).toBeInstanceOf(Readable);
  });

  it('denies signing or deleting a key outside the tenant namespace', async () => {
    const storage = fakeStorage();
    const store = new PrivateTenantMediaStore(() => storage, 'private-bucket');
    const foreign = `tenants/${tenantB}/templates/${attachmentId}/a.png`;
    await expect(
      store.signedUrl({
        tenantId: tenantA,
        category: 'templates',
        storageKey: foreign,
        filename: 'a.png',
        mimeType: 'image/png',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      store.delete({
        tenantId: tenantA,
        category: 'templates',
        storageKey: foreign,
        attachmentId,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('rejects a namespace with empty or dot segments', () => {
    const store = new PrivateTenantMediaStore(() => fakeStorage(), 'private-bucket');
    expect(() =>
      store.assertKeyOwner(
        tenantA,
        'templates',
        `tenants/${tenantA}/templates/../${attachmentId}/a.png`,
      ),
    ).toThrow(/no pertenece/);
    expect(() =>
      store.assertKeyOwner(tenantA, 'templates', `tenants/${tenantA}/templates//a.png`),
    ).toThrow(/no pertenece/);
  });

  it('signs an owned key with the existing TTL and deletes only the exact object', async () => {
    const storage = fakeStorage();
    const store = new PrivateTenantMediaStore(() => storage, 'private-bucket');
    const key = `tenants/${tenantA}/templates/${attachmentId}/a.png`;
    await store.signedUrl({
      tenantId: tenantA,
      category: 'templates',
      storageKey: key,
      filename: 'a.png',
      mimeType: 'image/png',
    });
    expect(storage.getSignedUrl).toHaveBeenCalledWith(key, 'a.png', 'image/png', undefined);
    await store.delete({ tenantId: tenantA, category: 'templates', storageKey: key, attachmentId });
    expect(storage.delete).toHaveBeenCalledWith(key);
    await store.delete({
      tenantId: tenantA,
      category: 'templates',
      storageKey: `tenants/${tenantA}/templates/${tenantB}/a.png`,
      attachmentId,
    });
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });
});
