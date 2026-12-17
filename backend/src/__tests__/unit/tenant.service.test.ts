import type { TenantRepository, TenantWithBranding } from '../../repositories/tenant.repository';
import type { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { TenantService } from '../../services/tenants/tenant.service';
import { NotFoundError } from '../../utils/app-error';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function brandingRecord(overrides: Partial<TenantWithBranding['branding']> = {}) {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: TENANT_ID,
    primaryColor: '#2563EB',
    secondaryColor: '#0F172A',
    logoStorageKey: null,
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    ...overrides,
  };
}

function tenantRecord(overrides: Partial<TenantWithBranding> = {}): TenantWithBranding {
  return {
    id: TENANT_ID,
    name: 'Acme S.A.',
    slug: 'acme',
    contactEmail: 'contact@acme.test',
    contactPhone: null,
    timezone: 'America/Mexico_City',
    currency: 'MXN',
    ownerId: null,
    status: 'pending',
    legacyCommercialExempt: true,
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    branding: brandingRecord(),
    ...overrides,
  };
}

function build() {
  const tenants = {
    findById: jest.fn(),
    slugExists: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    updateStatus: jest.fn(),
  };
  const logo = { publicUrl: jest.fn() };
  const service = new TenantService(
    tenants as unknown as TenantRepository,
    logo as unknown as TenantLogoService,
  );
  return { service, tenants, logo };
}

describe('TenantService.checkSlug', () => {
  it('reports a free slug as available with its normalized form', async () => {
    const { service, tenants } = build();
    tenants.slugExists.mockResolvedValue(false);
    await expect(service.checkSlug('  Acme & Co ')).resolves.toEqual({
      slug: 'acme-co',
      available: true,
    });
  });

  it('reports a taken slug as unavailable without exposing the owner', async () => {
    const { service, tenants } = build();
    tenants.slugExists.mockResolvedValue(true);
    await expect(service.checkSlug('acme')).resolves.toEqual({ slug: 'acme', available: false });
  });

  it('reports reserved slugs as unavailable without querying', async () => {
    const { service, tenants } = build();
    await expect(service.checkSlug('www')).resolves.toEqual({ slug: 'www', available: false });
    expect(tenants.slugExists).not.toHaveBeenCalled();
  });

  it('rejects malformed slugs with a validation error', async () => {
    const { service } = build();
    await expect(service.checkSlug('--')).rejects.toMatchObject({ name: 'ZodError' });
    await expect(service.checkSlug('a'.repeat(101))).rejects.toMatchObject({ name: 'ZodError' });
  });
});

describe('TenantService.list / get / update', () => {
  it('lists with cursor pagination metadata', async () => {
    const { service, tenants } = build();
    tenants.list.mockResolvedValue([tenantRecord(), tenantRecord({ id: 'b' })]);

    const result = await service.list({ limit: 1, search: 'acme', status: 'pending' });

    expect(tenants.list).toHaveBeenCalledWith({
      where: expect.objectContaining({ status: 'pending' }),
      limit: 1,
    });
    expect(tenants.list.mock.calls[0][0].where.AND).toEqual([
      {
        OR: [
          { name: { contains: 'acme', mode: 'insensitive' } },
          { slug: { contains: 'acme', mode: 'insensitive' } },
        ],
      },
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.meta).toEqual({ count: 1, hasNextPage: true, nextCursor: expect.any(String) });
  });

  it('resolves an opaque cursor into a keyset position (no offset, no row lookup)', async () => {
    const { service, tenants } = build();
    tenants.list.mockResolvedValue([tenantRecord(), tenantRecord({ id: 'b' })]);
    const first = await service.list({ limit: 1 });
    expect(first.meta.nextCursor).toBe(TENANT_ID);

    await service.list({ cursor: first.meta.nextCursor, limit: 1 });

    expect(tenants.list.mock.calls[1][0].where.id).toEqual({ gt: TENANT_ID });
  });

  it('rejects a tampered cursor with 400', async () => {
    const { service } = build();
    await expect(service.list({ cursor: 'not-a-cursor', limit: 1 })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('combines the status and cursor with a literal wildcard search', async () => {
    const { service, tenants } = build();
    tenants.list.mockResolvedValue([]);
    await expect(
      service.list({ cursor: TENANT_ID, limit: 1, search: '%', status: 'pending' }),
    ).resolves.toEqual({ items: [], meta: { count: 0, hasNextPage: false } });
    expect(tenants.list).toHaveBeenCalledWith({
      limit: 1,
      where: {
        status: 'pending',
        id: { gt: TENANT_ID },
        AND: [
          {
            OR: [
              { name: { contains: '\\%', mode: 'insensitive' } },
              { slug: { contains: '\\%', mode: 'insensitive' } },
            ],
          },
        ],
      },
    });
  });

  it('throws 404 when the tenant does not exist', async () => {
    const { service, tenants } = build();
    tenants.findById.mockResolvedValue(null);
    await expect(service.getById(TENANT_ID)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('does not expose internal storage keys', async () => {
    const { service, tenants, logo } = build();
    tenants.findById.mockResolvedValue(
      tenantRecord({
        branding: brandingRecord({ logoStorageKey: `tenants/${TENANT_ID}/branding/a.webp` }),
      }),
    );
    logo.publicUrl.mockReturnValue('http://api/logo.webp');
    const result = await service.getById(TENANT_ID);
    expect(result.branding.logoUrl).toBe('http://api/logo.webp');
    expect(JSON.stringify(result)).not.toContain('logoStorageKey');
  });

  it('updates only commercial fields and never the slug or status', async () => {
    const { service, tenants } = build();
    tenants.findById.mockResolvedValue(tenantRecord());
    tenants.update.mockImplementation(async (_id: string, data: Record<string, unknown>) =>
      tenantRecord({ name: 'Nuevo', ...(data as Partial<TenantWithBranding>) }),
    );

    await service.updateInfo(TENANT_ID, { name: 'Nuevo' });

    expect(tenants.update).toHaveBeenCalledWith(TENANT_ID, { name: 'Nuevo' });
    await expect(service.updateInfo(TENANT_ID, { slug: 'otro' } as never)).rejects.toMatchObject({
      name: 'ZodError',
    });
    await expect(
      service.updateInfo(TENANT_ID, { status: 'active' } as never),
    ).rejects.toMatchObject({
      name: 'ZodError',
    });
  });

  it('lets contactPhone be cleared explicitly', async () => {
    const { service, tenants } = build();
    tenants.findById.mockResolvedValue(tenantRecord());
    tenants.update.mockResolvedValue(tenantRecord());
    await service.updateInfo(TENANT_ID, { contactPhone: '' });
    expect(tenants.update).toHaveBeenLastCalledWith(TENANT_ID, { contactPhone: null });
  });

  it('changes the administrative status only through updateStatus', async () => {
    const { service, tenants } = build();
    tenants.findById.mockResolvedValue(tenantRecord());
    tenants.updateStatus.mockResolvedValue(tenantRecord({ status: 'suspended' }));

    const result = await service.updateStatus(TENANT_ID, 'suspended');

    expect(result.status).toBe('suspended');
    await expect(service.updateStatus(TENANT_ID, 'destroyed' as never)).rejects.toMatchObject({
      name: 'ZodError',
    });
  });
});
