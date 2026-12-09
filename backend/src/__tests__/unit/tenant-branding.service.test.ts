import type { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import type { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { TenantBrandingService } from '../../services/tenants/tenant-branding.service';
import { NotFoundError } from '../../utils/app-error';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'b',
  tenantId: TENANT_ID,
  primaryColor: '#2563EB',
  secondaryColor: '#0F172A',
  logoStorageKey: undefined,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

function build(existing = true) {
  const repo = {
    findByTenantId: jest.fn().mockResolvedValue(existing ? record() : null),
    update: jest
      .fn()
      .mockImplementation(async (_id: string, data: Record<string, unknown>) => record(data)),
  };
  const logo = { publicUrl: jest.fn((key: string) => `http://api/${key}`) };
  const service = new TenantBrandingService(
    repo as unknown as TenantBrandingRepository,
    logo as unknown as TenantLogoService,
  );
  return { service, repo, logo };
}

describe('TenantBrandingService', () => {
  it('returns the branding without internal keys and without logoUrl when there is no logo', async () => {
    const { service } = build();
    const result = await service.getByTenantId(TENANT_ID);
    expect(result).toEqual({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
      logoUrl: undefined,
      updatedAt: expect.any(Date),
    });
  });

  it('exposes the logo only as a public URL', async () => {
    const { service, repo } = build();
    repo.findByTenantId.mockResolvedValue(
      record({ logoStorageKey: `tenants/${TENANT_ID}/branding/x.webp` }),
    );
    const result = await service.getByTenantId(TENANT_ID);
    expect(result.logoUrl).toBe(`http://api/tenants/${TENANT_ID}/branding/x.webp`);
    expect(JSON.stringify(result)).not.toContain('StorageKey');
  });

  it('updates colors normalized to uppercase HEX', async () => {
    const { service, repo } = build();
    await service.update(TENANT_ID, { primaryColor: '#ffffff', secondaryColor: '#ABCDEF' });
    expect(repo.update).toHaveBeenCalledWith(TENANT_ID, {
      primaryColor: '#FFFFFF',
      secondaryColor: '#ABCDEF',
    });
  });

  it('updates only the colors that were sent', async () => {
    const { service, repo } = build();
    await service.update(TENANT_ID, { primaryColor: '#FFFFFF' });
    expect(repo.update).toHaveBeenCalledWith(TENANT_ID, { primaryColor: '#FFFFFF' });
  });

  it.each([
    ['named color', { primaryColor: 'blue' }],
    ['short hex', { primaryColor: '#fff' }],
    ['css expression', { secondaryColor: 'url(javascript:alert(1))' }],
    ['internal key', { logoStorageKey: 'tenants/x/y.webp' }],
  ])('rejects %s', async (_label, patch) => {
    const { service, repo } = build();
    await expect(service.update(TENANT_ID, patch as never)).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('throws 404 when the tenant has no branding', async () => {
    const { service } = build(false);
    await expect(service.getByTenantId(TENANT_ID)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.update(TENANT_ID, { primaryColor: '#FFFFFF' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
