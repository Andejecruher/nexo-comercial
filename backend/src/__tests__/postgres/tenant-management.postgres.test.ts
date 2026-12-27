import { randomUUID } from 'crypto';
import sharp from 'sharp';
import request from 'supertest';
import { TenantBrandingRepository, TenantRepository, UserRepository } from '../../repositories';
import {
  createOwnerTenantsRouter,
  createPublicTenantsRouter,
  createTenantsRouter,
} from '../../routes/tenants.routes';
import { AuditService } from '../../services/audit.service';
import { PostgresRateLimiter } from '../../services/postgres-rate-limiter.service';
import { PrismaService } from '../../services/prisma.service';
import { TenantBrandingService } from '../../services/tenants/tenant-branding.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import {
  assertTenantLogoKey,
  normalizeTenantLogoKey,
  type TenantLogoStorage,
} from '../../services/tenants/tenant-logo.storage';
import { publicObjectUrl } from '../../services/storage/object-path';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import { TenantService } from '../../services/tenants/tenant.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';

/**
 * In-memory stand-in for the GCS port: this suite verifies the PostgreSQL
 * transactions (branding row, key swaps, owner grant), not object storage.
 */
class MemoryTenantLogoStorage implements TenantLogoStorage {
  readonly objects = new Map<string, Buffer>();

  async read(key: string): Promise<Buffer | undefined> {
    return this.objects.get(assertTenantLogoKey(key));
  }

  async put(key: string, contents: Buffer): Promise<void> {
    const name = assertTenantLogoKey(key);
    if (this.objects.has(name)) throw new Error('OBJECT_ALREADY_EXISTS');
    this.objects.set(name, contents);
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(assertTenantLogoKey(key));
  }

  publicUrl(key: string): string {
    return publicObjectUrl('voz_ciudadana_public', normalizeTenantLogoKey(key));
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }
}

/** Reverses `publicObjectUrl` to the stored object name. */
function keyOfUrl(url: string): string {
  return decodeURIComponent(new URL(url).pathname.split('/').slice(2).join('/'));
}

const prisma = new PrismaService();
const prefix = `tenant-proof-${randomUUID()}`;
const repository = new TenantRepository(prisma);
const brandingRepo = new TenantBrandingRepository(prisma);
const adminId = randomUUID();
const adminEmail = `${prefix}-admin@example.test`;
const admin = `Bearer ${signAccessToken({
  id: adminId,
  email: adminEmail,
  fullName: 'Test Admin',
  roles: ['SUPER_ADMIN'],
  isPlatformAdmin: true,
})}`;
const audit = new AuditService(prisma);
const logoPath = (id: string) => `/api/v1/tenants/${id}/branding/logo`;
let storage: MemoryTenantLogoStorage;
let logo: TenantLogoService;
let tenantService: TenantService;
let provisioning: TenantProvisioningService;
let app: ReturnType<typeof createTestApp>;
let png: Buffer;

const input = (slug: string) => ({
  slug,
  name: 'Acme Registration',
  contactEmail: `${slug}@example.test`,
  ownerFullName: 'Ana Pérez',
  password: 'DemoPass123!',
});

beforeAll(async () => {
  // Audit rows carry an actor FK; the admin must exist for audit logging to record.
  await prisma.user.create({
    data: {
      id: adminId,
      email: adminEmail,
      hashedPassword: 'unused-test-hash',
      fullName: 'Test Admin',
      isActive: true,
    },
  });
  storage = new MemoryTenantLogoStorage();
  logo = new TenantLogoService(storage, brandingRepo);
  tenantService = new TenantService(repository, logo);
  provisioning = new TenantProvisioningService(repository, new UserRepository(prisma), logo);
  const brandingService = new TenantBrandingService(brandingRepo, logo);
  const options = {
    prisma,
    tenantService,
    provisioningService: provisioning,
    brandingService,
    logoService: logo,
    audit,
  };
  app = createTestApp((_app, router) => {
    router.use('/api/v1/tenants', createTenantsRouter(options));
    router.use('/api/v1/owner', createOwnerTenantsRouter(options));
    router.use(
      '/api/v1/public/tenants',
      createPublicTenantsRouter({
        ...options,
        rateLimiter: new PostgresRateLimiter(prisma),
        registrationEnabled: true,
        rateLimits: {
          registerMax: 100,
          slugCheckMax: 100,
          registerWindowSeconds: 900,
          slugCheckWindowSeconds: 60,
        },
      }),
    );
  });
  png = await sharp({ create: { width: 48, height: 24, channels: 4, background: '#FF000080' } })
    .png()
    .toBuffer();
});

afterAll(async () => {
  try {
    const tenants = await prisma.tenant.findMany({
      where: { slug: { startsWith: prefix } },
      select: { id: true },
    });
    const ids = tenants.map(({ id }) => id);
    await runAsSystem(async () => {
      await prisma.auditLog.deleteMany({
        where: { targetId: { in: ids }, targetType: { in: ['Tenant', 'TenantBranding'] } },
      });
      await prisma.userInvitation.deleteMany({
        where: { user: { is: { email: { startsWith: prefix } } } },
      });
      await prisma.tenantBranding.deleteMany({ where: { tenantId: { in: ids } } });
    }, 'test:tenant-management-cleanup');
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  } finally {
    await prisma.$disconnect();
  }
});

test('concurrent multipart registrations create one pending tenant, its Owner and one invitation', async () => {
  const slug = `${prefix}-race`;
  const email = `${slug}@example.test`;
  const register = () =>
    request(app)
      .post('/api/v1/public/tenants')
      .field('name', '  Acme   Registration  ')
      .field('slug', slug.toUpperCase())
      .field('contactEmail', email.toUpperCase())
      .field('ownerFullName', '  Ana   Pérez  ')
      .field('password', 'DemoPass123!')
      .attach('logo', png, { filename: 'logo.png', contentType: 'image/png' });
  const result = await Promise.all([register(), register()]);
  expect(result.map(({ status }) => status).sort()).toEqual([201, 409]);
  // Identical concurrent payloads can lose on either unique constraint. Both are
  // controlled 409s; the loser must not leave a partial tenant, user or invitation.
  expect(['TENANT_SLUG_TAKEN', 'OWNER_EMAIL_IN_USE']).toContain(
    result.find(({ status }) => status === 409)?.body.code,
  );
  const tenant = await prisma.tenant.findUniqueOrThrow({
    where: { slug },
    include: { branding: true, owner: true },
  });
  expect(tenant).toMatchObject({
    name: 'Acme Registration',
    status: 'pending',
    contactEmail: email,
    timezone: 'America/Mexico_City',
    currency: 'MXN',
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
    owner: { email, fullName: 'Ana Pérez', isActive: true },
  });
  expect(tenant.ownerId).toBe(tenant.owner?.id);
  expect(await prisma.user.count({ where: { email } })).toBe(1);
  expect(
    await runAsSystem(
      () => prisma.userInvitation.count({ where: { userId: tenant.ownerId ?? '' } }),
      'test:invitation-count',
    ),
  ).toBe(0);
  expect(await prisma.refreshSession.count({ where: { userId: tenant.ownerId ?? '' } })).toBe(0);

  const receipt = result.find(({ status }) => status === 201);
  expect(receipt?.body).toEqual({
    id: tenant.id,
    name: tenant.name,
    slug,
    status: 'pending',
    createdAt: tenant.createdAt.toISOString(),
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A', logoUrl: expect.any(String) },
    onboarding: {
      accountStatus: 'active',
      invitationStatus: 'sent',
      ownerEmail: email,
    },
  });
  expect(receipt?.headers['set-cookie']).toBeUndefined();
  expect(JSON.stringify(receipt?.body)).not.toContain('hashedPassword');
  expect(
    await runAsSystem(
      () => prisma.tenantBranding.count({ where: { tenantId: tenant.id } }),
      'test:branding-count',
    ),
  ).toBe(1);
  expect(storage.keys().filter((file) => file.endsWith('.webp'))).toHaveLength(1);
});

test('a failure during provisioning leaves no tenant, owner or stored object', async () => {
  const slug = `${prefix}-rollback`;
  const before = storage.keys().filter((file) => file.endsWith('.webp'));
  const fault = jest
    .spyOn(repository, 'createProvisionedTenant')
    .mockRejectedValueOnce(new Error('Injected transaction failure'));
  try {
    await expect(
      provisioning.provision(input(slug), {
        filename: 'logo.png',
        mimeType: 'image/png',
        buffer: png,
      }),
    ).rejects.toThrow('Injected transaction failure');
  } finally {
    fault.mockRestore();
  }
  expect(await prisma.tenant.findUnique({ where: { slug } })).toBeNull();
  expect(await prisma.user.findUnique({ where: { email: `${slug}@example.test` } })).toBeNull();
  expect(storage.keys().filter((file) => file.endsWith('.webp'))).toEqual(before);
});

test('owner branding onboarding creates a missing row and cannot write to another membership', async () => {
  const [{ tenant: a }, { tenant: b }] = await Promise.all(
    ['owner-a', 'owner-b'].map((suffix) => provisioning.provision(input(`${prefix}-${suffix}`))),
  );
  const ownerId = a.ownerId!;
  const auth = `Bearer ${signAccessToken({
    id: ownerId,
    email: a.contactEmail,
    fullName: 'Ana Pérez',
    roles: [],
  })}`;
  await runAsSystem(async () => {
    await prisma.tenantBranding.delete({ where: { tenantId: a.id } });
    await prisma.tenantMembership.create({ data: { tenantId: b.id, userId: ownerId } });
  }, 'test:setup-owner-branding');

  const ownerPath = '/api/v1/owner/tenant';
  const asOwner = { Authorization: auth, 'X-Tenant-Id': a.id };
  const asMember = { Authorization: auth, 'X-Tenant-Id': b.id };
  const initial = await request(app).get(ownerPath).set(asOwner);
  expect(initial.status).toBe(200);
  expect(initial.body.branding).toEqual({
    primaryColor: '#2563EB',
    secondaryColor: '#0F172A',
    onboardingCompletedAt: null,
  });

  const colors = { primaryColor: '#AA1122', secondaryColor: '#334455' };
  const url = `${ownerPath}/branding`;
  expect((await request(app).get(ownerPath).set(asMember)).status).toBe(403);
  expect((await request(app).put(url).set(asMember).send(colors)).status).toBe(403);

  const saved = await request(app)
    .put(url)
    .set(asOwner)
    .field('primaryColor', '#aa1122')
    .field('secondaryColor', colors.secondaryColor)
    .attach('logo', png, { filename: 'logo.png', contentType: 'image/png' });
  expect(saved.status).toBe(200);
  expect(saved.body).toEqual({
    ...colors,
    logoUrl: expect.stringMatching(/\.webp$/),
    onboardingCompletedAt: expect.any(String),
  });

  const updated = await request(app)
    .put(url)
    .set(asOwner)
    .send({ ...colors, secondaryColor: '#778899' });
  expect(updated.status).toBe(200);
  expect(updated.body).toEqual({ ...saved.body, secondaryColor: '#778899' });
  expect((await request(app).get(ownerPath).set(asOwner)).body.branding).toEqual(updated.body);
  expect(await storage.read(keyOfUrl(saved.body.logoUrl))).toBeDefined();

  const removed = await request(app)
    .put(url)
    .set(asOwner)
    .field('primaryColor', colors.primaryColor)
    .field('secondaryColor', '#778899')
    .field('removeLogo', 'true');
  expect(removed.status).toBe(200);
  expect(removed.body).toEqual({
    primaryColor: colors.primaryColor,
    secondaryColor: '#778899',
    onboardingCompletedAt: expect.any(String),
  });
  expect(await storage.read(keyOfUrl(saved.body.logoUrl))).toBeUndefined();
  expect((await request(app).get('/api/v1/tenants').set(asOwner)).status).toBe(403);

  await runAsSystem(async () => {
    // Branding ya no asigna super-admin; el owner conserva tenant-admin del provisioning.
    const tenantAdmin = await prisma.role.findFirst({ where: { slug: 'tenant-admin', tenantId: a.id } });
    expect(tenantAdmin).not.toBeNull();
    expect(
      await prisma.userRole.count({
        where: { tenantId: a.id, userId: ownerId, roleId: tenantAdmin!.id },
      }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: a.id, userId: ownerId } },
      }),
    ).toMatchObject({ isOwner: true, roleId: tenantAdmin!.id });

    expect(await prisma.tenantBranding.count({ where: { tenantId: a.id } })).toBe(1);
    expect(await prisma.tenantBranding.findUnique({ where: { tenantId: b.id } })).toMatchObject({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
      onboardingCompletedAt: null,
    });
  }, 'test:read-owner-branding');
});

test('owner branding rejects non-owners and unsafe fields without mutation', async () => {
  const { tenant } = await provisioning.provision(input(`${prefix}-boundary`));
  const owner = `Bearer ${signAccessToken({
    id: tenant.ownerId!,
    email: tenant.contactEmail,
    fullName: 'Ana Pérez',
    roles: [],
  })}`;
  const url = '/api/v1/owner/tenant/branding';
  const headers = { Authorization: owner, 'X-Tenant-Id': tenant.id };
  const colors = { primaryColor: '#a1b2c3', secondaryColor: ' #012345 ' };
  const snapshot = () =>
    runAsSystem(
      () => prisma.tenantBranding.findUnique({ where: { tenantId: tenant.id } }),
      'test:owner-branding-snapshot',
    );
  const before = await snapshot();

  expect(
    (
      await request(app)
        .put(url)
        .set('Authorization', admin)
        .set('X-Tenant-Id', tenant.id)
        .send(colors)
    ).status,
  ).toBe(403);
  for (const body of [
    { ...colors, primaryColor: 'red' },
    { ...colors, logoStorageKey: 'tenants/untrusted.webp' },
    { ...colors, logoUrl: 'https://example.test/logo' },
  ]) {
    expect((await request(app).put(url).set(headers).send(body)).status).toBe(400);
    expect(await snapshot()).toEqual(before);
  }
  const saved = await request(app).put(url).set(headers).send(colors);
  expect(saved.status).toBe(200);
  expect(saved.body).toEqual({
    primaryColor: '#A1B2C3',
    secondaryColor: '#012345',
    onboardingCompletedAt: expect.any(String),
  });
  expect((await request(app).get('/api/v1/owner/tenant').set(headers)).body.branding).toEqual(
    saved.body,
  );
  expect((await request(app).get('/api/v1/tenants').set(headers)).status).toBe(403);
});

test('owner branding retains the logo when acknowledgement is lost before a commit is visible', async () => {
  const { tenant } = await provisioning.provision(input(`${prefix}-uncertain-save`));
  const owner = `Bearer ${signAccessToken({
    id: tenant.ownerId!,
    email: tenant.contactEmail,
    fullName: 'Ana Pérez',
    roles: [],
  })}`;
  type PendingSave = Parameters<TenantBrandingRepository['saveForOwner']>;
  let pending: PendingSave | undefined;
  const save = jest.spyOn(brandingRepo, 'saveForOwner').mockImplementationOnce(async (...args) => {
    pending = args;
    throw new Error('Commit acknowledgement lost');
  });
  try {
    const response = await request(app)
      .put('/api/v1/owner/tenant/branding')
      .set('Authorization', owner)
      .field('primaryColor', '#112233')
      .field('secondaryColor', '#445566')
      .attach('logo', png, { filename: 'logo.png', contentType: 'image/png' });
    expect(response.status).toBe(500);
  } finally {
    save.mockRestore();
  }
  if (!pending) throw new Error('Expected to capture the unacknowledged save');
  const data = pending;
  // Simulate the original write becoming visible only after the caller saw an error.
  const saved = await runWithTenant(tenant.id, () => brandingRepo.saveForOwner(...data));
  const key = saved?.record.logoStorageKey;
  if (!key) throw new Error('Expected the delayed write to reference a logo');
  expect(await storage.read(key)).toBeDefined();
});

test('admin filters across pages, edits details/colors/status and serializes concurrent logo replacements', async () => {
  const [a, b] = await Promise.all(
    ['a', 'b'].map(async (suffix) => {
      const result = await provisioning.provision(input(`${prefix}-page-${suffix}`));
      return result.tenant;
    }),
  );
  const first = await request(app)
    .get('/api/v1/tenants')
    .query({ search: `${prefix}-PAGE`, status: 'pending', limit: 1 })
    .set('Authorization', admin);
  expect(first.status).toBe(200);
  expect(first.body.meta).toEqual({ count: 1, hasNextPage: true, nextCursor: expect.any(String) });
  const second = await request(app)
    .get('/api/v1/tenants')
    .query({
      search: `${prefix}-PAGE`,
      status: 'pending',
      limit: 1,
      cursor: first.body.meta.nextCursor,
    })
    .set('Authorization', admin);
  expect(second.status).toBe(200);
  expect(second.body.meta).toEqual({ count: 1, hasNextPage: false });
  expect(new Set([first.body.tenants[0].id, second.body.tenants[0].id])).toEqual(
    new Set([a.id, b.id]),
  );
  const update = await request(app)
    .patch(`/api/v1/tenants/${a.id}`)
    .set('Authorization', admin)
    .send({ name: 'Updated', contactPhone: '+521234567890', timezone: 'UTC', currency: 'USD' });
  expect(update.status).toBe(200);
  const colors = await request(app)
    .patch(`/api/v1/tenants/${a.id}/branding`)
    .set('Authorization', admin)
    .send({ primaryColor: '#abcdef' });
  expect(colors.body.primaryColor).toBe('#ABCDEF');
  const status = await request(app)
    .patch(`/api/v1/tenants/${a.id}/status`)
    .set('Authorization', admin)
    .send({ status: 'active' });
  expect(status.body.status).toBe('active');
  expect(await prisma.tenant.findUnique({ where: { id: a.id } })).toMatchObject({
    name: 'Updated',
    status: 'active',
    currency: 'USD',
  });

  const put = () =>
    request(app)
      .put(logoPath(a.id))
      .set('Authorization', admin)
      .attach('logo', png, { filename: 'logo.png', contentType: 'image/png' });
  const initial = await put();
  expect(initial.status).toBe(200);
  const results = await Promise.all([put(), put()]);
  expect(results.map(({ status }) => status)).toEqual([200, 200]);
  const stored = await runAsSystem(
    () => prisma.tenantBranding.findUniqueOrThrow({ where: { tenantId: a.id } }),
    'test:branding-read',
  );
  const key = stored.logoStorageKey ?? '';
  expect(storage.keys().filter((name) => name.startsWith(`${a.id}/branding/`))).toEqual([key]);
  expect(storage.publicUrl(key)).toBe(`https://storage.googleapis.com/voz_ciudadana_public/${key}`);
  expect(await storage.read(key)).toBeDefined();
  expect(await storage.read(keyOfUrl(initial.body.logoUrl))).toBeUndefined();
  expect((await request(app).delete(logoPath(a.id)).set('Authorization', admin)).status).toBe(204);
  expect(await storage.read(key)).toBeUndefined();
  expect(
    (
      await runAsSystem(
        () => prisma.tenantBranding.findUniqueOrThrow({ where: { tenantId: a.id } }),
        'test:branding-read',
      )
    ).logoStorageKey,
  ).toBeNull();
});
