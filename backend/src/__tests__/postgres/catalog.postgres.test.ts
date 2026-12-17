import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import request from 'supertest';
import sharp from 'sharp';
import { TenantStatus } from '@prisma/client';
import { createTenantCatalogRouter } from '../../routes/tenant-catalog.routes';
import {
  createPublicCatalogImageRouter,
  createPublicCatalogRouter,
} from '../../routes/public-catalog.routes';
import { createCommercialCapabilityGate } from '../../services/billing/commercial-access';
import { PrismaService } from '../../services/prisma.service';
import { CatalogService } from '../../services/catalog/catalog.service';
import { LocalCatalogImageStorage } from '../../services/catalog/catalog-image.storage';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { TenantBrandingRepository } from '../../repositories';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';

/**
 * Phase 6 commercial catalog over real PostgreSQL: tenant isolation, RBAC,
 * capability + commercial gate, public allowlist, inventory-derived
 * availability, image validation and effective revocation of public access.
 */

const prisma = new PrismaService();
const prefix = `cat-${randomUUID().slice(0, 8)}`;
let app: ReturnType<typeof createTestApp>;
let root: string;
let catalogService: CatalogService;

let tenantA = '';
let tenantB = '';
let tenantSuspended = '';
let tenantExpired = '';
let tenantNoCatalog = '';
let ownerTokenA = '';
let readerTokenA = '';
let ownerTokenB = '';
let ownerTokenSuspended = '';
let ownerTokenExpired = '';
let ownerTokenNoCatalog = '';

let productId = '';
let variantId = '';
let serviceProductId = '';
let serviceVariantId = '';
let categoryId = '';
let itemId = '';
let draftItemId = '';
let imageKey = '';
let imageId = '';
let publicSlug = '';

const PERMISSIONS = [
  'tenant.workspace.read',
  'tenant.catalog.read',
  'tenant.catalog.manage',
  'tenant.catalog.publish',
] as const;

async function makeUser(label: string) {
  return prisma.user.create({
    data: {
      email: `${prefix}-${label}@example.test`,
      hashedPassword: 'unused',
      fullName: `Catalog ${label}`,
      isActive: true,
    },
  });
}

async function grantMembership(tenantId: string, userId: string, slugs: readonly string[]) {
  const membership = await prisma.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await prisma.tenantRole.create({
    data: {
      tenantId,
      name: `Role ${membership.id.slice(0, 6)}`,
      slug: `role-${membership.id.slice(0, 8)}`,
    },
  });
  for (const slug of slugs) {
    const permission = await prisma.permission.findUniqueOrThrow({ where: { slug } });
    await prisma.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await prisma.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  return membership;
}

async function makePlan(suffix: string, withCatalogModule: boolean) {
  const plan = await prisma.plan.create({
    data: { slug: `${prefix}-${suffix}`, name: `Plan ${suffix}`, status: 'published' },
  });
  const version = await prisma.planVersion.create({
    data: { planId: plan.id, version: 1, status: 'published', publishedAt: new Date() },
  });
  const price = await prisma.planPrice.create({
    data: {
      planVersionId: version.id,
      billingPeriod: 'monthly',
      currency: 'MXN',
      amountMinor: 1000n,
    },
  });
  if (withCatalogModule) {
    await prisma.planEntitlement.create({
      data: { planVersionId: version.id, kind: 'module', moduleKey: 'catalog' },
    });
  }
  return { versionId: version.id, priceId: price.id };
}

async function makeTenant(
  label: string,
  plan: { versionId: string; priceId: string },
  options: { subscription: 'active' | 'expired'; status?: TenantStatus; capability?: boolean },
): Promise<{ tenantId: string; ownerId: string }> {
  const owner = await makeUser(`${label}-owner`);
  const tenant = await prisma.tenant.create({
    data: {
      name: `Tenant ${label}`,
      slug: `${prefix}-${label}`,
      contactEmail: owner.email,
      timezone: 'America/Mexico_City',
      currency: 'MXN',
      ownerId: owner.id,
      status: options.status ?? TenantStatus.active,
      legacyCommercialExempt: false,
    },
  });
  if (options.capability !== false) {
    await prisma.tenantCapability.create({
      data: {
        tenantId: tenant.id,
        capability: 'catalog',
        enabled: true,
        enabledAt: new Date(),
        enabledBy: owner.id,
        reason: 'test fixture',
      },
    });
  }
  const now = Date.now();
  await prisma.subscription.create({
    data: {
      tenantId: tenant.id,
      planVersionId: plan.versionId,
      planPriceId: plan.priceId,
      status: options.subscription,
      currentPeriodStart: new Date(now - 30 * 86_400_000),
      currentPeriodEnd: new Date(
        now + (options.subscription === 'active' ? 30 : -1) * 86_400_000,
      ),
    },
  });
  await grantMembership(tenant.id, owner.id, PERMISSIONS);
  return { tenantId: tenant.id, ownerId: owner.id };
}

const tokenFor = (user: { id: string; email: string; fullName: string | null }) =>
  `Bearer ${signAccessToken({ id: user.id, email: user.email, fullName: user.fullName ?? '', roles: [] })}`;

const asA = (req: request.Test) =>
  req.set('Authorization', ownerTokenA).set('X-Tenant-ID', tenantA);

async function makeProduct(name: string, sku: string, kind: 'physical' | 'service' = 'physical') {
  const category = await prisma.productCategory.upsert({
    where: { tenantId_slug: { tenantId: tenantA, slug: 'bebidas' } },
    update: {},
    create: { tenantId: tenantA, name: 'Bebidas', slug: 'bebidas' },
  });
  categoryId = category.id;
  const product = await prisma.product.create({
    data: {
      tenantId: tenantA,
      categoryId: category.id,
      name,
      kind,
      currency: 'MXN',
      variants: {
        create: { sku, isDefault: true },
      },
    },
    include: { variants: true },
  });
  return { productId: product.id, variantId: product.variants[0]!.id };
}

beforeAll(async () => {
  for (const slug of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { slug },
      update: { isActive: true },
      create: { name: slug, slug, module: 'tenant', isActive: true, isSystem: true },
    });
  }
  root = await mkdtemp(path.join(tmpdir(), 'catalog-'));
  const logo = new TenantLogoService(
    new LocalTenantLogoStorage(root, 'http://api.test'),
    new TenantBrandingRepository(prisma),
  );
  const capabilities = new TenantCapabilityService(
    prisma,
    {},
    createCommercialCapabilityGate(prisma),
  );
  const contexts = new TenantContextService(prisma, logo, capabilities);
  const storage = new LocalCatalogImageStorage(root);
  catalogService = new CatalogService(prisma, storage, capabilities);
  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/catalog',
      createTenantCatalogRouter({ contexts, prisma, storage, capabilities }),
    );
    router.use('/api/v1/public/catalogs', createPublicCatalogRouter({ service: catalogService }));
    router.use(
      '/api/v1/public/catalog-images',
      createPublicCatalogImageRouter({ service: catalogService }),
    );
  });

  const plan = await makePlan('with-catalog', true);
  const planWithout = await makePlan('without-catalog', false);

  const a = await makeTenant('a', plan, { subscription: 'active' });
  tenantA = a.tenantId;
  ownerTokenA = tokenFor(await prisma.user.findUniqueOrThrow({ where: { id: a.ownerId } }));
  const reader = await makeUser('a-reader');
  await grantMembership(tenantA, reader.id, ['tenant.workspace.read', 'tenant.catalog.read']);
  readerTokenA = tokenFor(reader);

  const b = await makeTenant('b', plan, { subscription: 'active' });
  tenantB = b.tenantId;
  ownerTokenB = tokenFor(await prisma.user.findUniqueOrThrow({ where: { id: b.ownerId } }));

  const suspended = await makeTenant('suspended', plan, {
    subscription: 'active',
    status: TenantStatus.suspended,
  });
  tenantSuspended = suspended.tenantId;
  ownerTokenSuspended = tokenFor(
    await prisma.user.findUniqueOrThrow({ where: { id: suspended.ownerId } }),
  );

  const expired = await makeTenant('expired', plan, { subscription: 'expired' });
  tenantExpired = expired.tenantId;
  ownerTokenExpired = tokenFor(
    await prisma.user.findUniqueOrThrow({ where: { id: expired.ownerId } }),
  );

  const noCatalog = await makeTenant('nocatalog', planWithout, { subscription: 'active' });
  tenantNoCatalog = noCatalog.tenantId;
  ownerTokenNoCatalog = tokenFor(
    await prisma.user.findUniqueOrThrow({ where: { id: noCatalog.ownerId } }),
  );

  const physical = await makeProduct('Agua mineral', `${prefix}-AGUA`);
  productId = physical.productId;
  variantId = physical.variantId;
  const service = await makeProduct('Envío', `${prefix}-ENVIO`, 'service');
  serviceProductId = service.productId;
  serviceVariantId = service.variantId;

  const warehouse = await prisma.warehouse.create({
    data: { tenantId: tenantA, name: 'Central', code: 'CENTRAL' },
  });
  const location = await prisma.warehouseLocation.create({
    data: {
      tenantId: tenantA,
      warehouseId: warehouse.id,
      name: 'Default',
      code: 'A1',
      isDefault: true,
    },
  });
  await prisma.inventoryBalance.create({
    data: {
      tenantId: tenantA,
      variantId,
      warehouseId: warehouse.id,
      locationId: location.id,
      quantity: 5,
    },
  });
});

afterAll(async () => {
  const tenants = await prisma.tenant.findMany({
    where: { slug: { startsWith: prefix } },
    select: { id: true },
  });
  const tenantIds = tenants.map((tenant) => tenant.id);
  await prisma.catalogImage.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.catalogItemVariant.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.catalogItem.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.commercialCatalog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.inventoryBalance.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.warehouseLocation.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.warehouse.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.productVariant.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.product.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.productCategory.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.subscription.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantCapability.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantMembershipRole.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantRole.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantBranding.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.planEntitlement.deleteMany({
    where: { planVersion: { plan: { slug: { startsWith: prefix } } } },
  });
  await prisma.planPrice.deleteMany({ where: { planVersion: { plan: { slug: { startsWith: prefix } } } } });
  await prisma.planVersion.deleteMany({ where: { plan: { slug: { startsWith: prefix } } } });
  await prisma.plan.deleteMany({ where: { slug: { startsWith: prefix } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  if (root) await rm(root, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe('Phase 6 commercial catalog (PostgreSQL)', () => {
  test('settings: create, unique public slug and activation', async () => {
    publicSlug = `${prefix}-tienda`;
    const created = await asA(request(app).put('/api/v1/tenant/catalog/settings')).send({
      name: 'Tienda Alfa',
      description: 'Catálogo de prueba',
      publicSlug,
      contactEmail: 'ventas@example.test',
      whatsappPhone: '+5215500000000',
      showPrices: true,
      outOfStockBehavior: 'show_unavailable',
    });
    expect(created.status).toBe(200);
    expect(created.body.data.publicSlug).toBe(publicSlug);

    await asA(request(app).post('/api/v1/tenant/catalog/settings/activate')).expect(200);

    const clash = await request(app)
      .put('/api/v1/tenant/catalog/settings')
      .set('Authorization', ownerTokenB)
      .set('X-Tenant-ID', tenantB)
      .send({ name: 'Tienda B', publicSlug, showPrices: true, outOfStockBehavior: 'hide' });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('CATALOG_SLUG_TAKEN');
  });

  test('publication lifecycle: create draft, duplicate policy, variants and prices', async () => {
    const created = await asA(request(app).post('/api/v1/tenant/catalog/items')).send({
      productId,
      title: 'Agua mineral',
      description: 'Presentación de 600 ml',
      categoryId,
    });
    expect(created.status).toBe(201);
    itemId = created.body.data.id;
    expect(created.body.data.status).toBe('draft');

    const duplicate = await asA(request(app).post('/api/v1/tenant/catalog/items')).send({
      productId,
      title: 'Agua duplicada',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('CATALOG_ITEM_ALREADY_EXISTS');

    const variants = await asA(
      request(app).put(`/api/v1/tenant/catalog/items/${itemId}/variants`),
    ).send({ variants: [{ variantId, priceMinor: '1500', isPublished: true }] });
    expect(variants.status).toBe(200);
    expect(variants.body.data.variants[0].priceMinor).toBe('1500');

    const foreignVariant = await asA(
      request(app).put(`/api/v1/tenant/catalog/items/${itemId}/variants`),
    ).send({ variants: [{ variantId: serviceVariantId, priceMinor: '100' }] });
    expect(foreignVariant.status).toBe(400);

    const invalidPrice = await asA(
      request(app).put(`/api/v1/tenant/catalog/items/${itemId}/variants`),
    ).send({ variants: [{ variantId, priceMinor: -1 }] });
    expect(invalidPrice.status).toBe(400);

    const serviceItem = await asA(request(app).post('/api/v1/tenant/catalog/items')).send({
      productId: serviceProductId,
      title: 'Envío a domicilio',
      priceVisibility: 'on_request',
    });
    expect(serviceItem.status).toBe(201);
    await asA(
      request(app).put(`/api/v1/tenant/catalog/items/${serviceItem.body.data.id}/variants`),
    ).send({ variants: [{ variantId: serviceVariantId, priceMinor: null }] });

    const draft = await asA(request(app).post('/api/v1/tenant/catalog/items')).send({
      productId: (await makeProduct('Borrador', `${prefix}-DRAFT`)).productId,
      title: 'Borrador privado',
    });
    expect(draft.status).toBe(201);
    draftItemId = draft.body.data.id;

    await asA(
      request(app).patch(
        `/api/v1/tenant/catalog/items/${draftItemId}/variants/${draft.body.data.variants[0].id}`,
      ),
    ).send({ isPublished: false });

    const noVariants = await asA(
      request(app).post(`/api/v1/tenant/catalog/items/${draftItemId}/publish`),
    );
    expect(noVariants.status).toBe(409);
    expect(noVariants.body.code).toBe('CATALOG_ITEM_WITHOUT_VARIANTS');
  });

  test('image upload: content validation, server key and public access tied to publication', async () => {
    const png = await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 10, g: 100, b: 200 } },
    })
      .png()
      .toBuffer();

    const hostile = await asA(
      request(app)
        .post(`/api/v1/tenant/catalog/items/${itemId}/images`)
        .set('Content-Type', 'multipart/form-data; boundary=XBOUNDARYX')
        .send(
          Buffer.concat([
            Buffer.from(
              '--XBOUNDARYX\r\nContent-Disposition: form-data; name="image"; filename="evil.svg"\r\nContent-Type: image/svg+xml\r\n\r\n',
            ),
            Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
            Buffer.from('\r\n--XBOUNDARYX--\r\n'),
          ]),
        ),
    );
    expect(hostile.status).toBe(415);

    const upload = await asA(
      request(app)
        .post(`/api/v1/tenant/catalog/items/${itemId}/images`)
        .set('Content-Type', 'multipart/form-data; boundary=XBOUNDARYX')
        .send(
          Buffer.concat([
            Buffer.from(
              '--XBOUNDARYX\r\nContent-Disposition: form-data; name="image"; filename="../../etc/passwd"\r\nContent-Type: image/png\r\n\r\n',
            ),
            png,
            Buffer.from('\r\n--XBOUNDARYX--\r\n'),
          ]),
        ),
    );
    expect(upload.status).toBe(201);
    const image = upload.body.data;
    expect(image.url).toMatch(
      /\/api\/v1\/public\/catalog-images\/[0-9a-f-]{36}\.webp$/,
    );
    imageId = image.id;
    expect(image.storageKey).toBeUndefined();
    const row = await prisma.catalogImage.findUniqueOrThrow({ where: { id: image.id } });
    imageKey = row.storageKey;
    expect(imageKey).toMatch(
      new RegExp(`^tenants/${tenantA}/catalog/${itemId}/[0-9a-f-]{36}\\.webp$`),
    );

    await asA(request(app).patch(`/api/v1/tenant/catalog/items/${itemId}/images/${image.id}`)).send({
      isPrimary: true,
      isPublished: true,
    });

    // Draft item: the image is not public yet.
    await request(app)
      .get(`/api/v1/public/catalog-images/${imageId}.webp`)
      .expect(404);
  });

  test('publish and public storefront: search, category, detail and allowlist DTO', async () => {
    const published = await asA(
      request(app).post(`/api/v1/tenant/catalog/items/${itemId}/publish`),
    );
    expect(published.status).toBe(200);
    expect(published.body.data.status).toBe('published');

    const storefront = await request(app).get(`/api/v1/public/catalogs/${publicSlug}`);
    expect(storefront.status).toBe(200);
    expect(storefront.body.data.name).toBe('Tienda Alfa');
    expect(storefront.body.data.categories).toEqual([
      expect.objectContaining({ slug: 'bebidas', count: 1 }),
    ]);

    const list = await request(app).get(`/api/v1/public/catalogs/${publicSlug}/items`);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);
    const item = list.body.data.items[0];
    expect(item.slug).toBe('agua-mineral');
    expect(item.availability).toBe('available');
    expect(item.priceMinor).toBe('1500');
    // Allowlist: no internal identifiers, stock, costs, storage keys or audit.
    for (const forbidden of [
      'id',
      'tenantId',
      'productId',
      'storageKey',
      'totalQuantity',
      'cost',
      'createdBy',
    ]) {
      expect(item).not.toHaveProperty(forbidden);
    }
    expect(item.variants[0]).not.toHaveProperty('variantId');
    expect(item.variants[0]).not.toHaveProperty('id');
    expect(item.variants[0]).not.toHaveProperty('sku');
    expect(JSON.stringify(list.body)).not.toContain(tenantA);
    expect(JSON.stringify(list.body)).not.toContain(imageKey);

    const search = await request(app).get(
      `/api/v1/public/catalogs/${publicSlug}/items?search=agua`,
    );
    expect(search.body.data.items).toHaveLength(1);
    const noMatch = await request(app).get(
      `/api/v1/public/catalogs/${publicSlug}/items?search=inexistente`,
    );
    expect(noMatch.body.data.items).toHaveLength(0);
    const byCategory = await request(app).get(
      `/api/v1/public/catalogs/${publicSlug}/items?category=bebidas`,
    );
    expect(byCategory.body.data.items).toHaveLength(1);

    const detail = await request(app).get(
      `/api/v1/public/catalogs/${publicSlug}/items/agua-mineral`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.data.variants[0].label).toBeTruthy();
    expect(detail.body.data.images).toHaveLength(1);

    const image = await request(app).get(`/api/v1/public/catalog-images/${imageId}.webp`);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toContain('image/webp');

    // Draft is never public, even with a valid catalog.
    await request(app)
      .get(`/api/v1/public/catalogs/${publicSlug}/items/borrador-privado`)
      .expect(404);
  });

  test('availability comes from inventory and updates after stock changes', async () => {
    await prisma.inventoryBalance.updateMany({
      where: { tenantId: tenantA, variantId },
      data: { quantity: 0 },
    });
    const list = await request(app).get(`/api/v1/public/catalogs/${publicSlug}/items`);
    expect(list.body.data.items[0].availability).toBe('out_of_stock');

    // Catalog configured to hide out-of-stock products.
    await asA(request(app).put('/api/v1/tenant/catalog/settings')).send({
      outOfStockBehavior: 'hide',
    });
    const hidden = await request(app).get(`/api/v1/public/catalogs/${publicSlug}/items`);
    expect(hidden.body.data.items).toHaveLength(0);
    await asA(request(app).put('/api/v1/tenant/catalog/settings')).send({
      outOfStockBehavior: 'show_unavailable',
    });
  });

  test('unpublish revokes both the publication and its previously issued image link', async () => {
    const unpublished = await asA(
      request(app).post(`/api/v1/tenant/catalog/items/${itemId}/unpublish`),
    );
    expect(unpublished.status).toBe(200);
    expect(unpublished.body.data.status).toBe('unpublished');
    await request(app).get(`/api/v1/public/catalogs/${publicSlug}/items`).expect(200).expect((res) => {
      expect(res.body.data.items).toHaveLength(0);
    });
    await request(app)
      .get(`/api/v1/public/catalogs/${publicSlug}/items/agua-mineral`)
      .expect(404);
    await request(app).get(`/api/v1/public/catalog-images/${imageId}.webp`).expect(404);
  });

  test('cross-tenant access is rejected for reads and writes', async () => {
    await request(app)
      .get(`/api/v1/tenant/catalog/items/${itemId}`)
      .set('Authorization', ownerTokenB)
      .set('X-Tenant-ID', tenantB)
      .expect(404);
    await request(app)
      .patch(`/api/v1/tenant/catalog/items/${itemId}`)
      .set('Authorization', ownerTokenB)
      .set('X-Tenant-ID', tenantB)
      .send({ title: 'Robado' })
      .expect(404);
    await request(app)
      .delete(`/api/v1/tenant/catalog/items/${itemId}/images/${imageId}`)
      .set('Authorization', ownerTokenB)
      .set('X-Tenant-ID', tenantB)
      .expect(404);
  });

  test('reader can read but cannot edit or publish', async () => {
    await request(app)
      .get('/api/v1/tenant/catalog/items')
      .set('Authorization', readerTokenA)
      .set('X-Tenant-ID', tenantA)
      .expect(200);
    await request(app)
      .patch(`/api/v1/tenant/catalog/items/${itemId}`)
      .set('Authorization', readerTokenA)
      .set('X-Tenant-ID', tenantA)
      .send({ title: 'No autorizado' })
      .expect(403);
    await request(app)
      .post(`/api/v1/tenant/catalog/items/${itemId}/publish`)
      .set('Authorization', readerTokenA)
      .set('X-Tenant-ID', tenantA)
      .expect(403);
  });

  test('capability and commercial gate: no catalog in plan, expired subscription, suspended tenant', async () => {
    const noCatalog = await request(app)
      .get('/api/v1/tenant/catalog/items')
      .set('Authorization', ownerTokenNoCatalog)
      .set('X-Tenant-ID', tenantNoCatalog);
    expect(noCatalog.status).toBe(403);
    expect(noCatalog.body.code).toBe('TENANT_CAPABILITY_DISABLED');

    const expired = await request(app)
      .get('/api/v1/tenant/catalog/items')
      .set('Authorization', ownerTokenExpired)
      .set('X-Tenant-ID', tenantExpired);
    expect(expired.status).toBe(403);

    const suspended = await request(app)
      .get('/api/v1/tenant/catalog/items')
      .set('Authorization', ownerTokenSuspended)
      .set('X-Tenant-ID', tenantSuspended);
    expect([401, 403]).toContain(suspended.status);

    // Even if their catalogs existed and were active, public access is denied
    // with the same generic 404 as an unknown slug.
    for (const tenantId of [tenantExpired, tenantSuspended]) {
      const slug = `${prefix}-blocked-${tenantId.slice(0, 6)}`;
      await prisma.commercialCatalog.create({
        data: {
          tenantId,
          name: 'Bloqueado',
          publicSlug: slug,
          isActive: true,
        },
      });
      await request(app).get(`/api/v1/public/catalogs/${slug}`).expect(404);
    }
  });

  test('path traversal and unknown image keys return generic 404', async () => {
    await request(app)
      .get('/api/v1/public/catalog-images/..%2F..%2Fsecret.webp')
      .expect(404);
    await request(app)
      .get(`/api/v1/public/catalog-images/${randomUUID()}.webp`)
      .expect(404);
  });

  test('hostile description is stored and returned as plain text, never HTML', async () => {
    const hostile = '<script>alert("x")</script><img src=x onerror=alert(1)>';
    await asA(request(app).patch(`/api/v1/tenant/catalog/items/${itemId}`)).send({
      description: hostile,
    });
    const detail = await asA(request(app).get(`/api/v1/tenant/catalog/items/${itemId}`));
    expect(detail.body.data.description).toBe(hostile);
  });
});
