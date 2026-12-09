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
    status: 'pending',
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    branding: brandingRecord(),
    ...overrides,
  };
}

function uniqueSlugError() {
  return Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
    meta: { target: ['tenants_slug_key'] },
  });
}

function build(options: { created?: TenantWithBranding; createError?: Error } = {}) {
  const tenants = {
    transaction: jest.fn(),
    createWithBranding: jest.fn(),
    findById: jest.fn(),
    findBySlug: jest.fn(),
    slugExists: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    updateStatus: jest.fn(),
  };
  tenants.transaction.mockImplementation(async (fn) => fn('tx'));
  tenants.createWithBranding.mockImplementation(async () => {
    if (options.createError) throw options.createError;
    return options.created ?? tenantRecord();
  });
  const logo = {
    uploadForNewTenant: jest.fn(),
    discard: jest.fn(),
    publicUrl: jest.fn(),
  };
  const service = new TenantService(
    tenants as unknown as TenantRepository,
    logo as unknown as TenantLogoService,
  );
  return { service, tenants, logo };
}

const validInput = {
  name: 'Acme S.A.',
  slug: 'acme',
  contactEmail: 'Contact@Acme.test ',
};

describe('TenantService.create', () => {
  it('creates the tenant with its branding in one transaction and pending status', async () => {
    const { service, tenants } = build();

    const result = await service.create(validInput);

    expect(tenants.transaction).toHaveBeenCalledTimes(1);
    expect(tenants.createWithBranding).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        name: 'Acme S.A.',
        slug: 'acme',
        contactEmail: 'contact@acme.test',
        timezone: 'America/Mexico_City',
        currency: 'MXN',
      }),
      'tx',
    );
    expect(tenants.createWithBranding.mock.calls[0][0].branding).toEqual({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
    });
    expect(result.status).toBe('pending');
    expect(result.branding).toMatchObject({ primaryColor: '#2563EB', secondaryColor: '#0F172A' });
  });

  it('returns a DTO without internal storage keys', async () => {
    const { service } = build({
      created: tenantRecord({
        branding: brandingRecord({ logoStorageKey: `tenants/${TENANT_ID}/branding/a.webp` }),
      }),
    });
    const result = await service.create(validInput);
    expect(Object.keys(result).sort()).toEqual([
      'branding',
      'createdAt',
      'id',
      'name',
      'slug',
      'status',
    ]);
    expect(JSON.stringify(result)).not.toContain('StorageKey');
    expect(JSON.stringify(result)).not.toContain('logoStorageKey');
  });

  it('lets the request override the regional defaults', async () => {
    const { service, tenants } = build();
    await service.create({
      ...validInput,
      timezone: 'America/Bogota',
      currency: 'COP',
      primaryColor: '#112233',
      secondaryColor: '#445566',
    });
    expect(tenants.createWithBranding.mock.calls[0][0]).toMatchObject({
      timezone: 'America/Bogota',
      currency: 'COP',
      branding: { primaryColor: '#112233', secondaryColor: '#445566' },
    });
  });

  it('normalizes the slug before persisting it', async () => {
    const { service, tenants } = build();
    await service.create({ ...validInput, slug: '  Ávila--Ñu & Co.  ' });
    expect(tenants.createWithBranding.mock.calls[0][0].slug).toBe('avila-nu-co');
  });

  it('normalizes the commercial name spaces', async () => {
    const { service, tenants } = build();
    await service.create({ ...validInput, name: '  Acme   S.A.  ' });
    expect(tenants.createWithBranding.mock.calls[0][0].name).toBe('Acme S.A.');
  });

  it('normalizes colors to uppercase HEX', async () => {
    const { service, tenants } = build();
    await service.create({ ...validInput, primaryColor: '#2563eb', secondaryColor: '#0f172a' });
    expect(tenants.createWithBranding.mock.calls[0][0].branding).toMatchObject({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
    });
  });

  it.each([
    ['empty name', { name: '   ' }],
    ['name over 150 chars', { name: 'a'.repeat(151) }],
    ['slug without alphanumerics', { slug: '---' }],
    ['slug over 100 chars', { slug: `${'a'.repeat(101)}` }],
    ['reserved slug', { slug: 'Admin' }],
    ['reserved slug (platform)', { slug: 'nexo-comercial' }],
    ['invalid email', { contactEmail: 'not-an-email' }],
    ['invalid phone', { contactPhone: 'call me' }],
    ['invalid timezone', { timezone: 'Mars/Olympus_Mons' }],
    ['invalid currency', { currency: '_pesos' }],
    ['invalid color', { primaryColor: 'red' }],
    ['css color', { secondaryColor: 'expression(alert(1))' }],
    ['short color', { primaryColor: '#fff' }],
  ])('rejects %s before touching storage or database', async (_label, override) => {
    const { service, tenants, logo } = build();
    await expect(service.create({ ...validInput, ...override })).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(tenants.transaction).not.toHaveBeenCalled();
    expect(logo.uploadForNewTenant).not.toHaveBeenCalled();
  });

  it('rejects unknown fields such as status, id or branding keys (mass assignment)', async () => {
    const { service, tenants } = build();
    await expect(
      service.create({ ...validInput, status: 'active' } as never),
    ).rejects.toMatchObject({
      name: 'ZodError',
    });
    await expect(
      service.create({ ...validInput, logoStorageKey: 'x' } as never),
    ).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(tenants.transaction).not.toHaveBeenCalled();
  });

  it('returns 409 with a stable code when the slug is already taken', async () => {
    const { service, logo } = build({ createError: uniqueSlugError() });
    await expect(service.create(validInput)).rejects.toMatchObject({
      statusCode: 409,
      code: 'TENANT_SLUG_TAKEN',
    });
  });

  it('maps a concurrent duplicate to 409 without partial data', async () => {
    const { service } = build({ createError: uniqueSlugError() });
    const [first, second] = await Promise.allSettled([
      service.create(validInput),
      service.create(validInput),
    ]);
    expect(first.status).toBe('rejected');
    expect(second.status).toBe('rejected');
    expect((second as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
  });

  it('stores the logo before the transaction and references its key in the branding', async () => {
    const key = `tenants/${TENANT_ID}/branding/asset.webp`;
    const { service, tenants, logo } = build();
    logo.uploadForNewTenant.mockResolvedValue(key);

    await service.create(validInput, {
      filename: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('x'),
    });

    expect(logo.uploadForNewTenant).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      expect.objectContaining({ mimeType: 'image/png' }),
    );
    expect(tenants.createWithBranding.mock.calls[0][0].branding.logoStorageKey).toBe(key);
  });

  it('deletes the stored logo when the database transaction fails', async () => {
    const key = `tenants/${TENANT_ID}/branding/asset.webp`;
    const { service, tenants, logo } = build({ createError: new Error('db down') });
    logo.uploadForNewTenant.mockResolvedValue(key);

    await expect(
      service.create(validInput, {
        filename: 'logo.png',
        mimeType: 'image/png',
        buffer: Buffer.from('x'),
      }),
    ).rejects.toThrow('db down');

    expect(tenants.transaction).toHaveBeenCalledTimes(1);
    expect(logo.discard).toHaveBeenCalledWith(key);
  });

  it('does not open a transaction when logo storage fails', async () => {
    const { service, tenants, logo } = build();
    logo.uploadForNewTenant.mockRejectedValue(new Error('storage down'));

    await expect(
      service.create(validInput, {
        filename: 'logo.png',
        mimeType: 'image/png',
        buffer: Buffer.from('x'),
      }),
    ).rejects.toThrow('storage down');
    expect(tenants.transaction).not.toHaveBeenCalled();
  });
});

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
    const where = tenants.list.mock.calls[0][0].where as {
      OR: Array<Record<string, { contains: string }>>;
    };
    expect(where.OR.map((condition) => Object.values(condition)[0].contains)).toEqual([
      '%acme%',
      '%acme%',
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.meta).toEqual({ count: 1, hasNextPage: true, nextCursor: expect.any(String) });
  });

  it('resolves an opaque cursor into a keyset position (no offset, no row lookup)', async () => {
    const { service, tenants } = build();
    tenants.list.mockResolvedValue([tenantRecord(), tenantRecord({ id: 'b' })]);
    const first = await service.list({ limit: 1 });
    expect(first.meta.nextCursor).not.toContain('b');

    await service.list({ cursor: first.meta.nextCursor, limit: 1 });

    const where = tenants.list.mock.calls[1][0].where as {
      OR: Array<{ createdAt: Date | { lt: Date }; id?: { lt: string } }>;
    };
    expect(where.OR[1]).toEqual({
      createdAt: new Date('2026-12-08T10:00:00.000Z'),
      id: { lt: TENANT_ID },
    });
    expect((where.OR[0].createdAt as { lt: Date }).lt).toEqual(
      new Date('2026-12-08T10:00:00.000Z'),
    );
  });

  it('rejects a tampered cursor with 400', async () => {
    const { service } = build();
    await expect(service.list({ cursor: 'not-a-cursor', limit: 1 })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('throws 404 when the tenant does not exist', async () => {
    const { service, tenants } = build();
    tenants.findById.mockResolvedValue(null);
    await expect(service.getById(TENANT_ID)).rejects.toBeInstanceOf(NotFoundError);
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
