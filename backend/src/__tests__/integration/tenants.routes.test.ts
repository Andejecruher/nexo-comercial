import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import request from 'supertest';
import {
  CreateTenantSchema,
  TenantSlugShapeSchema,
  UpdateTenantSchema,
} from '../../services/tenants/tenant.contract';
import type { TenantBrandingService } from '../../services/tenants/tenant-branding.service';
import type { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import type { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import type { TenantService } from '../../services/tenants/tenant.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { NotFoundError } from '../../utils/app-error';
import {
  createMyTenantsRouter,
  createOwnerTenantsRouter,
  createPublicTenantsRouter,
  createTenantLogoPublicRouter,
  createTenantsRouter,
} from '../../routes/tenants.routes';
import type { AuditService } from '../../services/audit.service';
import { createTestApp } from '../setup/test-app';
import { createTenantResolverStub, TEST_TENANT_ID } from '../setup/tenant-stub';
import type { PanelRole } from '../../types/auth.types';
import { signAccessToken } from '../../utils/token.util';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ASSET_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-08T10:00:00Z');

const receipt = {
  id: TENANT_ID,
  name: 'Acme',
  slug: 'acme',
  status: 'pending',
  branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  createdAt: NOW,
};
const tenantDto = {
  ...receipt,
  contactEmail: 'contact@acme.test',
  ownerId: '33333333-3333-4333-8333-333333333333',
  timezone: 'America/Mexico_City',
  currency: 'MXN',
  updatedAt: NOW,
};
const onboarding = {
  accountStatus: 'pending_activation' as const,
  invitationStatus: 'sent' as const,
  ownerEmail: 'contact@acme.test',
};
const brandingDto = { primaryColor: '#2563EB', secondaryColor: '#0F172A', updatedAt: NOW };

function roleToken(role: PanelRole): string {
  return `Bearer ${signAccessToken({
    id: '550e8400-e29b-41d4-a716-446655440001',
    email: 'admin@nexo.test',
    fullName: 'Admin Test',
    roles: [role],
  })}`;
}

function buildModule(options: { enabled?: boolean; localRoot?: string } = {}) {
  const tenantService = {
    checkSlug: jest.fn(async (slug: string) => ({
      slug: TenantSlugShapeSchema.parse(slug),
      available: true,
    })),
    list: jest.fn(async () => ({ items: [tenantDto], meta: { count: 1, hasNextPage: false } })),
    getById: jest.fn(async () => tenantDto),
    updateInfo: jest.fn(async (_id: string, input: unknown) => {
      UpdateTenantSchema.parse(input);
      return tenantDto;
    }),
    updateStatus: jest.fn(async () => ({ ...tenantDto, status: 'active' })),
  };
  const provisioningService = {
    provision: jest.fn(async (input: unknown, file?: { filename: string }) => {
      const parsed = CreateTenantSchema.parse(input);
      return {
        tenant: {
          ...tenantDto,
          name: parsed.name,
          slug: parsed.slug,
          contactEmail: parsed.contactEmail,
          ownerId: '33333333-3333-4333-8333-333333333333',
          branding: {
            ...receipt.branding,
            logoStorageKey: file ? `tenants/${TENANT_ID}/branding/asset.webp` : null,
          },
        },
        onboarding,
      };
    }),
    getOwnerContext: jest.fn(async () => ({
      tenant: {
        id: TENANT_ID,
        name: 'Acme',
        slug: 'acme',
        status: 'pending',
        createdAt: NOW,
      },
      branding: receipt.branding,
      owner: { fullName: 'Ana', email: 'owner@acme.test' },
      accountStatus: 'active',
    })),
    resendOwnerInvitation: jest.fn(async () => undefined),
    listUserTenants: jest.fn(async () => [
      {
        tenant: { id: TENANT_ID, name: 'Acme', slug: 'acme', status: 'pending' },
        branding: receipt.branding,
        isOwner: true,
        role: 'Super Admin',
      },
    ]),
  };
  const brandingService = {
    saveForOwner: jest.fn(async () => ({
      primaryColor: '#112233',
      secondaryColor: '#445566',
      onboardingCompletedAt: NOW,
    })),
    hasLogo: jest.fn(
      async (id: string, key: string) =>
        id === TENANT_ID && key === `tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`,
    ),
    getByTenantId: jest.fn(async () => ({
      ...brandingDto,
      ...(logoService.upload.mock.calls.length > 0 ? { logoUrl: 'http://api/logo.webp' } : {}),
    })),
    update: jest.fn(async () => ({ ...brandingDto, primaryColor: '#FFFFFF' })),
  };
  const logoService = {
    upload: jest.fn(async () => 'http://api/logo.webp'),
    remove: jest.fn(async () => undefined),
    uploadForNewTenant: jest.fn(),
    discard: jest.fn(),
    publicUrl: jest.fn(() => 'http://api/logo.webp'),
  };
  const audit = {
    log: jest.fn(async (_entry: unknown) => undefined),
  };
  let counter = 0;
  const rateLimiter = {
    increment: jest.fn(async (_scope: string, _peer: string, _window: number) => ++counter),
    remainingSeconds: jest.fn(() => 60),
  };

  const tenantModule = {
    tenantService: tenantService as unknown as TenantService,
    provisioningService: provisioningService as unknown as TenantProvisioningService,
    brandingService: brandingService as unknown as TenantBrandingService,
    logoService: logoService as unknown as TenantLogoService,
    audit: audit as unknown as AuditService,
    prisma: createTenantResolverStub() as never,
  };
  const admin = createTenantsRouter(tenantModule);
  const publicRouter = createPublicTenantsRouter({
    tenantService: tenantService as unknown as TenantService,
    provisioningService: provisioningService as unknown as TenantProvisioningService,
    brandingService: brandingService as unknown as TenantBrandingService,
    logoService: logoService as unknown as TenantLogoService,
    audit: audit as unknown as AuditService,
    rateLimiter: rateLimiter as never,
    prisma: createTenantResolverStub() as never,
    registrationEnabled: options.enabled ?? true,
    rateLimits: {
      registerMax: 2,
      slugCheckMax: 2,
      registerWindowSeconds: 60,
      slugCheckWindowSeconds: 60,
    },
  });
  const logos = createTenantLogoPublicRouter(
    new LocalTenantLogoStorage(
      options.localRoot ?? path.join(tmpdir(), 'tenant-logos-test'),
      'http://api',
    ),
    brandingService,
  );
  const app = createTestApp((_app, router) => {
    // Same order as production: membership discovery before the admin router.
    router.use('/api/v1/tenants', createMyTenantsRouter(tenantModule));
    router.use('/api/v1/tenants', admin);
    router.use('/api/v1/public/tenants', publicRouter);
    router.use(
      '/api/v1/owner',
      createOwnerTenantsRouter({
        tenantService: tenantService as unknown as TenantService,
        provisioningService: provisioningService as unknown as TenantProvisioningService,
        brandingService: brandingService as unknown as TenantBrandingService,
        logoService: logoService as unknown as TenantLogoService,
        audit: audit as unknown as AuditService,
        prisma: createTenantResolverStub() as never,
      }),
    );
    router.use('/api/v1/public/tenant-logos', logos);
  });
  return {
    app,
    tenantService,
    provisioningService,
    brandingService,
    logoService,
    audit,
    rateLimiter,
  };
}

function multipart(
  fields: Record<string, string>,
  file?: { name: string; content: Buffer; type: string },
) {
  const boundary = '----nexoTenantBoundary';
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
      ),
      file.content,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

const validFields = {
  name: 'Acme',
  slug: 'acme',
  contactEmail: 'contact@acme.test',
  ownerFullName: 'Ana Pérez',
  password: 'DemoPass123!',
  timezone: 'America/Mexico_City',
  currency: 'MXN',
  primaryColor: '#2563EB',
  secondaryColor: '#0F172A',
};

describe('authenticated tenant discovery', () => {
  it('lists the memberships of the authenticated user without a tenant header', async () => {
    const { app, provisioningService } = buildModule();

    const res = await request(app)
      .get('/api/v1/tenants/mine')
      .set('Authorization', roleToken('SUPER_ADMIN'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      memberships: [
        {
          tenant: { id: TENANT_ID, name: 'Acme', slug: 'acme', status: 'pending' },
          branding: receipt.branding,
          isOwner: true,
          role: 'Super Admin',
        },
      ],
    });
    expect(provisioningService.listUserTenants).toHaveBeenCalledWith(
      '550e8400-e29b-41d4-a716-446655440001',
    );
  });

  it('requires a valid access token', async () => {
    const { app } = buildModule();

    const res = await request(app).get('/api/v1/tenants/mine');

    expect(res.status).toBe(401);
  });
});

describe('public tenant registration', () => {
  it('responds 503 PUBLIC_REGISTRATION_DISABLED when the feature flag is off', async () => {
    const { app } = buildModule({ enabled: false });
    const post = await request(app).post('/api/v1/public/tenants').send({ name: 'x' });
    expect(post.status).toBe(503);
    expect(post.body).toEqual({
      success: false,
      error: expect.any(String),
      code: 'PUBLIC_REGISTRATION_DISABLED',
    });
    const check = await request(app).get('/api/v1/public/tenants/check-slug?slug=acme');
    expect(check.status).toBe(503);
  });

  it('registers a tenant from multipart and returns the bare 201 receipt', async () => {
    const { app, provisioningService, audit } = buildModule();
    const form = multipart(validFields, {
      name: 'logo.png',
      content: Buffer.from('png'),
      type: 'image/png',
    });

    const res = await request(app)
      .post('/api/v1/public/tenants')
      .set('Content-Type', form.contentType)
      .send(form.body);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: TENANT_ID,
      name: 'Acme',
      slug: 'acme',
      status: 'pending',
      branding: {
        primaryColor: '#2563EB',
        secondaryColor: '#0F172A',
        logoUrl: 'http://api/logo.webp',
      },
      createdAt: NOW.toISOString(),
      onboarding,
    });
    expect(provisioningService.provision).toHaveBeenCalledWith(validFields, {
      filename: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'tenant.register',
        targetId: TENANT_ID,
      }),
    );
    expect(JSON.stringify(audit.log.mock.calls[0][0])).not.toContain('contactEmail');
  });

  it('accepts a registration without a logo', async () => {
    const { app, provisioningService } = buildModule();
    const form = multipart(validFields);
    const res = await request(app)
      .post('/api/v1/public/tenants')
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(res.status).toBe(201);
    expect(res.body.branding.logoUrl).toBeUndefined();
    expect(provisioningService.provision).toHaveBeenCalledWith(validFields, undefined);
  });

  it('rejects mass assignment of status with 400', async () => {
    const { app } = buildModule();
    const form = multipart({ ...validFields, status: 'active' });
    const res = await request(app)
      .post('/api/v1/public/tenants')
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects duplicate fields instead of allowing the last part to override the first', async () => {
    const { app, provisioningService } = buildModule();
    const res = await request(app)
      .post('/api/v1/public/tenants')
      .field('slug', 'uno')
      .field('slug', 'dos')
      .field('name', 'Acme')
      .field('contactEmail', 'contact@acme.test');
    expect(res.status).toBe(400);
    expect(provisioningService.provision).not.toHaveBeenCalled();
  });

  it('rejects a non-multipart body with 400', async () => {
    const { app } = buildModule();
    const res = await request(app).post('/api/v1/public/tenants').send(validFields);
    expect(res.status).toBe(400);
  });

  it('responds 413 when the request body exceeds the logo budget', async () => {
    const { app, provisioningService } = buildModule();
    const form = multipart(validFields, {
      name: 'big.png',
      content: Buffer.alloc(3 * 1024 * 1024, 1),
      type: 'image/png',
    });
    const res = await request(app)
      .post('/api/v1/public/tenants')
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('TENANT_LOGO_TOO_LARGE');
    expect(provisioningService.provision).not.toHaveBeenCalled();
  });

  it('responds 429 RATE_LIMITED after the per-IP quota', async () => {
    const { app, provisioningService, rateLimiter } = buildModule();
    const form = multipart(validFields);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await request(app)
        .post('/api/v1/public/tenants')
        .set('Content-Type', form.contentType)
        .set('X-Forwarded-For', `192.0.2.${attempt + 1}`)
        .send(form.body);
    }
    const res = await request(app)
      .post('/api/v1/public/tenants')
      .set('Content-Type', form.contentType)
      .set('X-Forwarded-For', '192.0.2.99')
      .send(form.body);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(provisioningService.provision).toHaveBeenCalledTimes(2);
    expect(new Set(rateLimiter.increment.mock.calls.map(([, peer]) => peer)).size).toBe(1);
  });

  it('checks slug availability without exposing other companies', async () => {
    const { app, tenantService } = buildModule();
    const res = await request(app).get('/api/v1/public/tenants/check-slug?slug=acme');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: 'acme', available: true });
    expect(tenantService.checkSlug).toHaveBeenCalledWith('acme');
  });

  it('rejects an invalid or missing slug with 400', async () => {
    const { app } = buildModule();
    const missing = await request(app).get('/api/v1/public/tenants/check-slug');
    expect(missing.status).toBe(400);
    const invalid = await request(app).get(
      '/api/v1/public/tenants/check-slug?slug=' + encodeURIComponent('--'),
    );
    expect(invalid.status).toBe(400);
  });

  it('serves only referenced local logos as WebP', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tenant-logos-'));
    try {
      const key = `tenants/${TENANT_ID}/branding/${ASSET_ID}.webp`;
      const storage = new LocalTenantLogoStorage(root, 'http://api');
      await storage.put(key, Buffer.from('webp'));
      await mkdir(path.join(root, 'secret'), { recursive: true });
      await writeFile(path.join(root, 'secret', 'env'), 'TOKEN=1');
      const { app } = buildModule({ localRoot: root });

      const ok = await request(app).get(`/api/v1/public/tenant-logos/${key}`);
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toContain('image/webp');
      expect(ok.headers['cache-control']).toBe('no-store');
      expect(ok.body).toEqual(Buffer.from('webp'));

      const hidden = await request(app).get('/api/v1/public/tenant-logos/secret/env');
      expect(hidden.status).toBe(404);
      const traversal = await request(app).get(
        `/api/v1/public/tenant-logos/tenants/${TENANT_ID}/branding/..%2F..%2F..%2F..%2Fsecret%2Fenv`,
      );
      expect([403, 404]).toContain(traversal.status);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('admin tenant API', () => {
  it('requires authentication', async () => {
    const { app } = buildModule();
    const res = await request(app).get('/api/v1/tenants');
    expect(res.status).toBe(401);
  });

  it('denies every endpoint to non-platform roles', async () => {
    const { app } = buildModule();
    const calls = [
      ['get', '/api/v1/tenants'],
      ['get', `/api/v1/tenants/${TENANT_ID}`],
      ['post', '/api/v1/tenants'],
      ['patch', `/api/v1/tenants/${TENANT_ID}`],
      ['patch', `/api/v1/tenants/${TENANT_ID}/status`],
      ['get', `/api/v1/tenants/${TENANT_ID}/branding`],
      ['patch', `/api/v1/tenants/${TENANT_ID}/branding`],
      ['put', `/api/v1/tenants/${TENANT_ID}/branding/logo`],
      ['delete', `/api/v1/tenants/${TENANT_ID}/branding/logo`],
    ] as const;
    for (const [method, url] of calls) {
      const agent = request(app);
      const res = await agent[method](url).set('Authorization', roleToken('COORDINADOR')).send({});
      expect(res.status).toBe(403);
    }
  });

  it('lists tenants for SUPER_ADMIN with cursor pagination meta', async () => {
    const { app, tenantService } = buildModule();
    const res = await request(app)
      .get('/api/v1/tenants?limit=5&search=acme&status=pending')
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      tenants: [expect.objectContaining({ id: TENANT_ID })],
      meta: { count: 1, hasNextPage: false },
    });
    expect(tenantService.list).toHaveBeenCalledWith({
      cursor: undefined,
      limit: 5,
      search: 'acme',
      status: 'pending',
    });
  });

  it('rejects an invalid status filter and an invalid limit', async () => {
    const { app } = buildModule();
    const badStatus = await request(app)
      .get('/api/v1/tenants?status=destroyed')
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(badStatus.status).toBe(400);
    const badLimit = await request(app)
      .get('/api/v1/tenants?limit=101')
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(badLimit.status).toBe(400);
  });

  it('creates a tenant from JSON and audits the action with the actor', async () => {
    const { app, provisioningService, audit } = buildModule();
    const res = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .send(validFields);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: TENANT_ID,
      status: 'pending',
      contactEmail: 'contact@acme.test',
    });
    expect(provisioningService.provision).toHaveBeenCalledWith(validFields, undefined, {
      actorId: '550e8400-e29b-41d4-a716-446655440001',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'tenant.create',
        actorId: '550e8400-e29b-41d4-a716-446655440001',
        targetId: TENANT_ID,
      }),
    );
  });

  it('creates a tenant with a logo from multipart', async () => {
    const { app, provisioningService } = buildModule();
    const form = multipart(validFields, {
      name: 'a.webp',
      content: Buffer.from('webp'),
      type: 'image/webp',
    });
    const res = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(res.status).toBe(201);
    expect(provisioningService.provision).toHaveBeenCalledWith(
      validFields,
      expect.objectContaining({ mimeType: 'image/webp' }),
      expect.any(Object),
    );
  });

  it('returns 404 in the standard error envelope when the tenant does not exist', async () => {
    const { app, tenantService } = buildModule();
    tenantService.getById.mockRejectedValue(new NotFoundError('Tenant not found'));
    const res = await request(app)
      .get(`/api/v1/tenants/${TENANT_ID}`)
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'Tenant not found', code: 'NOT_FOUND' });
  });

  it('validates the id path parameter', async () => {
    const { app } = buildModule();
    const res = await request(app)
      .get('/api/v1/tenants/not-a-uuid')
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(res.status).toBe(400);
  });

  it('updates commercial info but refuses status in the generic PATCH', async () => {
    const { app, tenantService } = buildModule();
    const ok = await request(app)
      .patch(`/api/v1/tenants/${TENANT_ID}`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .send({ name: 'Acme Nuevo', contactPhone: '' });
    expect(ok.status).toBe(200);
    expect(tenantService.updateInfo).toHaveBeenCalledWith(TENANT_ID, {
      name: 'Acme Nuevo',
      contactPhone: '',
    });
    const res = await request(app)
      .patch(`/api/v1/tenants/${TENANT_ID}`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .send({ status: 'active' });
    expect(res.status).toBe(400);
    expect(tenantService.updateStatus).not.toHaveBeenCalled();
  });

  it('changes the administrative status through the dedicated endpoint', async () => {
    const { app, audit } = buildModule();
    const res = await request(app)
      .patch(`/api/v1/tenants/${TENANT_ID}/status`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .send({ status: 'active' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'tenant.status.change',
        metadata: expect.objectContaining({ to: 'active' }),
      }),
    );
  });

  it('reads and updates branding', async () => {
    const { app } = buildModule();
    const get = await request(app)
      .get(`/api/v1/tenants/${TENANT_ID}/branding`)
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(get.status).toBe(200);
    expect(get.body).toEqual({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
      updatedAt: NOW.toISOString(),
    });

    const patch = await request(app)
      .patch(`/api/v1/tenants/${TENANT_ID}/branding`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .send({ primaryColor: '#FFFFFF' });
    expect(patch.status).toBe(200);
    expect(patch.body.primaryColor).toBe('#FFFFFF');
  });

  it('uploads, replaces and deletes the logo', async () => {
    const { app, logoService } = buildModule();
    const form = multipart(
      {},
      { name: 'logo.png', content: Buffer.from('png'), type: 'image/png' },
    );
    const put = await request(app)
      .put(`/api/v1/tenants/${TENANT_ID}/branding/logo`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(put.status).toBe(200);
    expect(put.body).toEqual({
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
      logoUrl: 'http://api/logo.webp',
      updatedAt: NOW.toISOString(),
    });
    expect(logoService.upload).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({ mimeType: 'image/png' }),
    );

    const del = await request(app)
      .delete(`/api/v1/tenants/${TENANT_ID}/branding/logo`)
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(del.status).toBe(204);
    expect(logoService.remove).toHaveBeenCalledWith(TENANT_ID);
  });

  it('rejects a logo upload without exactly one logo part', async () => {
    const { app, logoService } = buildModule();
    const form = multipart({});
    const res = await request(app)
      .put(`/api/v1/tenants/${TENANT_ID}/branding/logo`)
      .set('Authorization', roleToken('SUPER_ADMIN'))
      .set('Content-Type', form.contentType)
      .send(form.body);
    expect(res.status).toBe(400);
    expect(logoService.upload).not.toHaveBeenCalled();
  });
});

describe('owner tenant context and public resend', () => {
  it('requires authentication for the owner context', async () => {
    const { app } = buildModule();
    const res = await request(app).get('/api/v1/owner/tenant');
    expect(res.status).toBe(401);
  });

  it('resolves the owner tenant from the session, never from a client id', async () => {
    const { app, provisioningService } = buildModule();
    const res = await request(app)
      .get('/api/v1/owner/tenant')
      .set('Authorization', roleToken('SUPER_ADMIN'));
    expect(res.status).toBe(200);
    expect(provisioningService.getOwnerContext).toHaveBeenCalledWith(
      '550e8400-e29b-41d4-a716-446655440001',
      TEST_TENANT_ID,
    );
    expect(res.body).toMatchObject({ tenant: { id: TENANT_ID }, accountStatus: 'active' });
  });

  it('saves validated branding only for the owner of the selected tenant', async () => {
    const { app, brandingService } = buildModule();
    const url = '/api/v1/owner/tenant/branding';
    const colors = { primaryColor: '#112233', secondaryColor: '#445566' };
    const auth = roleToken('SUPER_ADMIN');

    expect((await request(app).put(url).send(colors)).status).toBe(401);
    expect(
      (
        await request(app)
          .put(url)
          .set('Authorization', auth)
          .send({
            ...colors,
            tenantId: TENANT_ID,
          })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .put(url)
          .set('Authorization', auth)
          .send({
            ...colors,
            primaryColor: 'red',
          })
      ).status,
    ).toBe(400);
    expect(brandingService.saveForOwner).not.toHaveBeenCalled();

    const response = await request(app).put(url).set('Authorization', auth).send(colors);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ...colors, onboardingCompletedAt: NOW.toISOString() });
    expect(brandingService.saveForOwner).toHaveBeenCalledWith(
      TEST_TENANT_ID,
      '550e8400-e29b-41d4-a716-446655440001',
      colors,
      undefined,
    );
  });

  it('returns a generic 202 for resend requests without revealing accounts', async () => {
    const { app, provisioningService } = buildModule();
    const res = await request(app)
      .post('/api/v1/public/tenants/resend-invitation')
      .send({ email: 'someone@acme.test' });
    expect(res.status).toBe(202);
    expect(res.body.message).toEqual(expect.any(String));
    expect(provisioningService.resendOwnerInvitation).toHaveBeenCalledWith({
      email: 'someone@acme.test',
    });
  });
});
