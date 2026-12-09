import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { NotFoundError } from '../../utils/app-error';
import * as image from '../../services/tenants/tenant-logo.image';

jest.mock('../../services/tenants/tenant-logo.image', () => ({ processTenantLogo: jest.fn() }));

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OLD_KEY = `tenants/${TENANT_ID}/branding/00000000-0000-4000-8000-000000000001.webp`;
const NEW_KEY = `tenants/${TENANT_ID}/branding/00000000-0000-4000-8000-000000000002.webp`;
const file = { filename: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('png') };

function branding(logoStorageKey?: string) {
  return {
    id: 'b',
    tenantId: TENANT_ID,
    primaryColor: '#2563EB',
    secondaryColor: '#0F172A',
    logoStorageKey,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function build(existingKey?: string) {
  const storage = {
    put: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    publicUrl: jest.fn((key: string) => `http://api/${key}`),
  };
  const brandingRepo = {
    findByTenantId: jest.fn().mockResolvedValue(branding(existingKey)),
    swapLogo: jest.fn().mockResolvedValue({ previousKey: existingKey ?? null }),
  };
  const service = new TenantLogoService(
    storage as never,
    brandingRepo as unknown as TenantBrandingRepository,
  );
  return { service, storage, brandingRepo };
}

describe('TenantLogoService.upload', () => {
  it('stores a server-named object, then points the branding at it', async () => {
    (image.processTenantLogo as jest.Mock).mockResolvedValue({ contents: Buffer.from('webp') });
    const { service, storage, brandingRepo } = build();

    const result = await service.upload(TENANT_ID, file);

    const key = storage.put.mock.calls[0][0] as string;
    expect(key).toMatch(new RegExp(`^tenants/${TENANT_ID}/branding/[0-9a-f-]{36}\\.webp$`));
    expect(storage.put.mock.calls[0][1]).toEqual(Buffer.from('webp'));
    expect(brandingRepo.swapLogo).toHaveBeenCalledWith(TENANT_ID, key);
    expect(result).toBe(`http://api/${key}`);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('deletes the previous object only after the reference was updated', async () => {
    (image.processTenantLogo as jest.Mock).mockResolvedValue({ contents: Buffer.from('webp') });
    const { service, storage, brandingRepo } = build(OLD_KEY);

    await service.upload(TENANT_ID, file);

    const order = [
      storage.put.mock.invocationCallOrder[0],
      brandingRepo.swapLogo.mock.invocationCallOrder[0],
      storage.delete.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(storage.delete).toHaveBeenCalledWith(OLD_KEY);
  });

  it('removes the new object when the reference update fails', async () => {
    (image.processTenantLogo as jest.Mock).mockResolvedValue({ contents: Buffer.from('webp') });
    const { service, storage, brandingRepo } = build(OLD_KEY);
    brandingRepo.swapLogo.mockRejectedValue(new Error('db down'));

    await expect(service.upload(TENANT_ID, file)).rejects.toThrow('db down');

    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(storage.put.mock.calls[0][0]);
  });

  it('does not touch storage when the file is invalid', async () => {
    (image.processTenantLogo as jest.Mock).mockRejectedValue(
      Object.assign(new Error('too big'), { statusCode: 413 }),
    );
    const { service, storage } = build();

    await expect(service.upload(TENANT_ID, file)).rejects.toMatchObject({ statusCode: 413 });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('surfaces storage failures without changing the reference', async () => {
    (image.processTenantLogo as jest.Mock).mockResolvedValue({ contents: Buffer.from('webp') });
    const { service, storage, brandingRepo } = build(OLD_KEY);
    storage.put.mockRejectedValue(new Error('storage down'));

    await expect(service.upload(TENANT_ID, file)).rejects.toMatchObject({
      code: 'TENANT_LOGO_STORAGE_FAILED',
    });
    expect(brandingRepo.swapLogo).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledWith(storage.put.mock.calls[0][0]);
  });

  it('keeps the new reference and still succeeds when the old object cannot be deleted', async () => {
    (image.processTenantLogo as jest.Mock).mockResolvedValue({ contents: Buffer.from('webp') });
    const { service, storage } = build(OLD_KEY);
    storage.delete.mockRejectedValue(new Error('GCS_DELETE_500'));
    await expect(service.upload(TENANT_ID, file)).resolves.toMatch(/^http:\/\/api\//);
    expect(storage.delete).toHaveBeenCalledWith(OLD_KEY);
  });
});

describe('TenantLogoService.remove', () => {
  it('clears the reference before deleting the previous object; no file is deleted when absent', async () => {
    const { service, brandingRepo, storage } = build(OLD_KEY);
    await service.remove(TENANT_ID);
    expect(brandingRepo.swapLogo).toHaveBeenCalledWith(TENANT_ID, null);
    expect(storage.delete).toHaveBeenCalledWith(OLD_KEY);
    expect(brandingRepo.swapLogo.mock.invocationCallOrder[0]).toBeLessThan(
      storage.delete.mock.invocationCallOrder[0],
    );
    brandingRepo.swapLogo.mockResolvedValue({ previousKey: null });
    await service.remove(TENANT_ID);
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });
});
