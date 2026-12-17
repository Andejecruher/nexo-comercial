import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import request from 'supertest';
import { TenantStatus } from '@prisma/client';
import { TenantBrandingRepository } from '../../repositories';
import { createTenantInventoryRouter } from '../../routes/tenant-inventory.routes';
import { createCommercialCapabilityGate } from '../../services/billing/commercial-access';
import { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';

/**
 * Phase 5 inventory over real PostgreSQL: transactional movements, balance
 * locking under concurrency, idempotency, reversals, multi-tenant isolation,
 * RBAC separation and the commercial gate (capability + plan module +
 * subscription state). Prints nothing external; runs fully locally.
 */

const prisma = new PrismaService();
const prefix = `inv-${randomUUID().slice(0, 8)}`;
let app: ReturnType<typeof createTestApp>;
let root: string;

let tenantA = '';
let tenantB = '';
let ownerAId = '';
let ownerTokenA = '';
let readerTokenA = '';
let ownerTokenB = '';
let ownerTokenExpired = '';
let outsiderToken = '';

let categoryId = '';
let productId = '';
let variantId = '';
let serviceVariantId = '';
let warehouseA = '';
let warehouseB = '';

const PERMISSIONS = [
  'tenant.workspace.read',
  'tenant.inventory.read',
  'tenant.inventory.products.manage',
  'tenant.inventory.warehouses.manage',
  'tenant.inventory.movements.manage',
] as const;

async function makeUser(label: string) {
  const user = await prisma.user.create({
    data: {
      email: `${prefix}-${label}@example.test`,
      hashedPassword: 'unused',
      fullName: `Inv ${label}`,
      isActive: true,
    },
  });
  return user;
}

async function grantMembership(tenantId: string, userId: string, slugs: readonly string[]) {
  const membership = await prisma.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await prisma.tenantRole.create({
    data: { tenantId, name: `Role ${membership.id.slice(0, 6)}`, slug: `role-${membership.id.slice(0, 8)}` },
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

async function makePlan(slugSuffix: string, withInventoryModule: boolean) {
  const plan = await prisma.plan.create({
    data: { slug: `${prefix}-${slugSuffix}`, name: `Plan ${slugSuffix}`, status: 'published' },
  });
  const version = await prisma.planVersion.create({
    data: { planId: plan.id, version: 1, status: 'published', publishedAt: new Date() },
  });
  const price = await prisma.planPrice.create({
    data: { planVersionId: version.id, billingPeriod: 'monthly', currency: 'MXN', amountMinor: 1000n },
  });
  if (withInventoryModule) {
    await prisma.planEntitlement.create({
      data: { planVersionId: version.id, kind: 'module', moduleKey: 'inventory' },
    });
  }
  return { planId: plan.id, versionId: version.id, priceId: price.id };
}

async function makeTenant(
  label: string,
  plan: { versionId: string; priceId: string },
  subscription: 'active' | 'expired',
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
      status: TenantStatus.active,
      legacyCommercialExempt: false,
    },
  });
  await prisma.tenantCapability.create({
    data: { tenantId: tenant.id, capability: 'inventory', enabled: true, enabledAt: new Date(), enabledBy: owner.id, reason: 'test fixture' },
  });
  const now = Date.now();
  await prisma.subscription.create({
    data: {
      tenantId: tenant.id,
      planVersionId: plan.versionId,
      planPriceId: plan.priceId,
      status: subscription,
      currentPeriodStart: new Date(now - 30 * 86_400_000),
      currentPeriodEnd: new Date(now + (subscription === 'active' ? 30 : -1) * 86_400_000),
    },
  });
  await grantMembership(tenant.id, owner.id, PERMISSIONS);
  return { tenantId: tenant.id, ownerId: owner.id };
}

const tokenFor = (user: { id: string; email: string; fullName: string | null }) =>
  `Bearer ${signAccessToken({ id: user.id, email: user.email, fullName: user.fullName ?? '', roles: [] })}`;

const asA = (req: request.Test) => req.set('Authorization', ownerTokenA).set('X-Tenant-ID', tenantA);

beforeAll(async () => {
  for (const slug of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { slug },
      update: { isActive: true },
      create: { name: slug, slug, module: 'tenant', isActive: true, isSystem: true },
    });
  }
  root = await mkdtemp(path.join(tmpdir(), 'inventory-'));
  const logo = new TenantLogoService(new LocalTenantLogoStorage(root, 'http://api.test'), new TenantBrandingRepository(prisma));
  const capabilities = new TenantCapabilityService(prisma, {}, createCommercialCapabilityGate(prisma));
  const contexts = new TenantContextService(prisma, logo, capabilities);
  app = createTestApp((_app, router) => {
    router.use('/api/v1/tenant/inventory', createTenantInventoryRouter({ contexts, prisma, capabilities }));
  });

  const planWithInventory = await makePlan('with-inv', true);
  const planWithoutInventory = await makePlan('without-inv', false);

  const a = await makeTenant('a', planWithInventory, 'active');
  tenantA = a.tenantId;
  ownerAId = a.ownerId;
  const ownerA = await prisma.user.findUniqueOrThrow({ where: { id: ownerAId } });
  ownerTokenA = tokenFor(ownerA);

  const reader = await makeUser('a-reader');
  await grantMembership(tenantA, reader.id, ['tenant.workspace.read', 'tenant.inventory.read']);
  readerTokenA = tokenFor(reader);

  const b = await makeTenant('b', planWithInventory, 'active');
  tenantB = b.tenantId;
  ownerTokenB = tokenFor(await prisma.user.findUniqueOrThrow({ where: { id: b.ownerId } }));

  const expired = await makeTenant('expired', planWithInventory, 'expired');
  ownerTokenExpired = tokenFor(await prisma.user.findUniqueOrThrow({ where: { id: expired.ownerId } }));

  const noInv = await makeTenant('noinv', planWithoutInventory, 'active');
  void noInv;
  // second active tenant without inventory entitlement for gate assertion
  const outsider = await makeUser('outsider');
  outsiderToken = tokenFor(outsider);
  // stash no-inventory tenant for its own test via module-level extra
  (globalThis as Record<string, unknown>).__invNoEntitlementOwner = tokenFor(
    await prisma.user.findUniqueOrThrow({ where: { id: noInv.ownerId } }),
  );
  (globalThis as Record<string, unknown>).__invNoEntitlementTenant = noInv.tenantId;
});

afterAll(async () => {
  const prefixed = await prisma.tenant.findMany({ where: { slug: { startsWith: prefix } }, select: { id: true } });
  const tenantIds = [...new Set([...(tenantA ? [tenantA] : []), ...(tenantB ? [tenantB] : []), ...prefixed.map((t) => t.id)])];
  await prisma.inventoryMovementItem.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.inventoryMovement.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.inventoryBalance.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.productVariant.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.product.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.productCategory.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.warehouseLocation.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.warehouse.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.auditLog.deleteMany({ where: { metadata: { path: ['tenantId'], string_contains: tenantA } } }).catch(() => undefined);
  await prisma.subscription.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantCapability.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantMembershipRole.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantRole.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenantBranding.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  if (root) await rm(root, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe('Phase 5 tenant inventory (PostgreSQL)', () => {
  test('master data: category, product with variants, warehouse with default location', async () => {
    const category = await asA(request(app).post('/api/v1/tenant/inventory/categories'))
      .send({ name: 'Bebidas', slug: 'bebidas' });
    expect(category.status).toBe(201);
    categoryId = category.body.data.id;

    const dupSlug = await asA(request(app).post('/api/v1/tenant/inventory/categories'))
      .send({ name: 'Bebidas 2', slug: 'bebidas' });
    expect(dupSlug.status).toBe(409);

    const product = await asA(request(app).post('/api/v1/tenant/inventory/products')).send({
      name: 'Agua mineral 600ml',
      categoryId,
      currency: 'MXN',
      unit: 'piece',
      variants: [
        { sku: `${prefix}-AGUA-600`, barcode: '7501001', minStock: '5', referencePriceMinor: 1500, isDefault: true },
        { sku: `${prefix}-AGUA-1L`, minStock: '2', referencePriceMinor: 2500 },
      ],
    });
    expect(product.status).toBe(201);
    productId = product.body.data.id;
    expect(product.body.data.variants).toHaveLength(2);
    variantId = product.body.data.variants.find((v: { sku: string }) => v.sku.endsWith('AGUA-600')).id;

    const dupSku = await asA(request(app).post('/api/v1/tenant/inventory/products')).send({
      name: 'Clon', currency: 'MXN', sku: `${prefix}-AGUA-600`,
    });
    expect(dupSku.status).toBe(409);

    const service = await asA(request(app).post('/api/v1/tenant/inventory/products')).send({
      name: 'Envío local', currency: 'MXN', kind: 'service', sku: `${prefix}-ENVIO`,
    });
    expect(service.status).toBe(201);
    serviceVariantId = service.body.data.variants[0].id;

    const warehouse = await asA(request(app).post('/api/v1/tenant/inventory/warehouses')).send({
      name: 'Almacén central', code: 'CENTRAL',
    });
    expect(warehouse.status).toBe(201);
    warehouseA = warehouse.body.data.id;
    expect(warehouse.body.data.locations).toHaveLength(1);
    expect(warehouse.body.data.locations[0].isDefault).toBe(true);

    const warehouse2 = await asA(request(app).post('/api/v1/tenant/inventory/warehouses')).send({
      name: 'Almacén norte', code: 'NORTE',
    });
    warehouseB = warehouse2.body.data.id;

    const location = await asA(request(app).post(`/api/v1/tenant/inventory/warehouses/${warehouseA}/locations`)).send({
      name: 'Anaquel 2', code: 'A2',
    });
    expect(location.status).toBe(201);
    expect(location.body.data.code).toBe('A2');
  });

  test('movements: input, output, transfer, adjustment, reversal and balances', async () => {
    const input = await asA(request(app).post('/api/v1/tenant/inventory/movements/input'))
      .set('Idempotency-Key', `${prefix}-in-1`)
      .send({
        type: 'input', reference: 'COMP-1', reason: 'Initial stock',
        items: [{ variantId, quantity: '20', warehouseId: warehouseA }],
      });
    expect(input.status).toBe(201);
    const inputId = input.body.data.id;

    // Idempotent replay returns the same movement without duplicating stock.
    const replay = await asA(request(app).post('/api/v1/tenant/inventory/movements/input'))
      .set('Idempotency-Key', `${prefix}-in-1`)
      .send({
        type: 'input', reference: 'COMP-1', reason: 'Initial stock',
        items: [{ variantId, quantity: '20', warehouseId: warehouseA }],
      });
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(inputId);

    // Same key, different payload: rejected.
    const conflicted = await asA(request(app).post('/api/v1/tenant/inventory/movements/input'))
      .set('Idempotency-Key', `${prefix}-in-1`)
      .send({
        type: 'input', reference: 'COMP-1', reason: 'Initial stock',
        items: [{ variantId, quantity: '21', warehouseId: warehouseA }],
      });
    expect(conflicted.status).toBe(409);
    expect(conflicted.body.code).toBe('INVENTORY_IDEMPOTENCY_KEY_CONFLICT');

    const output = await asA(request(app).post('/api/v1/tenant/inventory/movements/output')).send({
      type: 'output', reason: 'Sale',
      items: [{ variantId, quantity: '6', warehouseId: warehouseA }],
    });
    expect(output.status).toBe(201);

    const insufficient = await asA(request(app).post('/api/v1/tenant/inventory/movements/output')).send({
      type: 'output', reason: 'Oversell',
      items: [{ variantId, quantity: '100', warehouseId: warehouseA }],
    });
    expect(insufficient.status).toBe(409);
    expect(insufficient.body.code).toBe('INVENTORY_INSUFFICIENT_STOCK');

    const transfer = await asA(request(app).post('/api/v1/tenant/inventory/movements/transfer')).send({
      type: 'transfer', reason: 'Rebalance',
      items: [{ variantId, quantity: '4', fromWarehouseId: warehouseA, toWarehouseId: warehouseB }],
    });
    expect(transfer.status).toBe(201);

    const samePoint = await asA(request(app).post('/api/v1/tenant/inventory/movements/transfer')).send({
      type: 'transfer',
      items: [{ variantId, quantity: '1', fromWarehouseId: warehouseA, toWarehouseId: warehouseA }],
    });
    expect(samePoint.status).toBe(400);

    const adjustment = await asA(request(app).post('/api/v1/tenant/inventory/movements/adjustment')).send({
      type: 'adjustment', reason: 'Conteo físico: faltaban 2',
      items: [{ variantId, delta: '-2', warehouseId: warehouseA }],
    });
    expect(adjustment.status).toBe(201);
    // Authoritative previous balance: 20 - 6 - 4 = 10 at CENTRAL default location.
    expect(adjustment.body.data.items[0].previousBalance).toBe('10');

    const reversal = await asA(request(app).post(`/api/v1/tenant/inventory/movements/${inputId}/reverse`)).send({
      reason: 'Compra devuelta' });
    // Reversing the +20 input would need 20 at CENTRAL but only 8 remain
    // (10 - 2 adjustment): must fail cleanly, never go negative.
    expect(reversal.status).toBe(409);

    const balances = await asA(request(app).get('/api/v1/tenant/inventory/balances'))
      .query({ variantId, limit: 50 });
    expect(balances.status).toBe(200);
    const byWarehouse = Object.fromEntries(
      balances.body.data.items.map((b: { warehouseId: string; quantity: string }) => [b.warehouseId, b.quantity]),
    );
    expect(byWarehouse[warehouseA]).toBe('8');
    expect(byWarehouse[warehouseB]).toBe('4');
  });

  test('reversal compensates exactly once and cannot be repeated', async () => {
    const input = await asA(request(app).post('/api/v1/tenant/inventory/movements/input')).send({
      type: 'input', reason: 'Extra',
      items: [{ variantId, quantity: '3', warehouseId: warehouseB }],
    });
    // warehouseB has its own default location; input without locationId uses it.
    expect(input.status).toBe(201);
    const reversal = await asA(request(app).post(`/api/v1/tenant/inventory/movements/${input.body.data.id}/reverse`)).send({
      reason: 'Error de captura' });
    expect(reversal.status).toBe(201);
    expect(reversal.body.data.type).toBe('reversal');

    const again = await asA(request(app).post(`/api/v1/tenant/inventory/movements/${input.body.data.id}/reverse`)).send({
      reason: 'Otra vez' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INVENTORY_ALREADY_REVERSED');
  });

  test('services never move stock; cross-tenant ids are invisible', async () => {
    const serviceMove = await asA(request(app).post('/api/v1/tenant/inventory/movements/input')).send({
      type: 'input',
      items: [{ variantId: serviceVariantId, quantity: '1', warehouseId: warehouseA }],
    });
    expect(serviceMove.status).toBe(409);
    expect(serviceMove.body.code).toBe('INVENTORY_SERVICE_NO_STOCK');

    // Tenant B warehouse id used from tenant A: not found inside A.
    const cross = await asA(request(app).get('/api/v1/tenant/inventory/balances')).query({ warehouseId: warehouseB });
    expect(cross.status).toBe(200);
    expect(cross.body.data.items.every((b: { warehouseId: string }) => b.warehouseId === warehouseB)).toBe(true);

    const bCreated = await request(app).post('/api/v1/tenant/inventory/warehouses')
      .set('Authorization', ownerTokenB).set('X-Tenant-ID', tenantB)
      .send({ name: 'Almacén B', code: 'B-CENTRAL' });
    expect(bCreated.status).toBe(201);
    const bWarehouseId = bCreated.body.data.id;
    const crossMove = await asA(request(app).post('/api/v1/tenant/inventory/movements/input')).send({
      type: 'input',
      items: [{ variantId, quantity: '1', warehouseId: bWarehouseId }],
    });
    expect(crossMove.status).toBe(404);
  });

  test('concurrency: two parallel outputs of 7 against stock 8 — exactly one wins', async () => {
    const send = () => asA(request(app).post('/api/v1/tenant/inventory/movements/output')).send({
      type: 'output', reason: 'Race',
      items: [{ variantId, quantity: '7', warehouseId: warehouseA }],
    });
    const [one, two] = await Promise.all([send(), send()]);
    const statuses = [one.status, two.status].sort();
    expect(statuses).toEqual([201, 409]);

    const balances = await asA(request(app).get('/api/v1/tenant/inventory/balances'))
      .query({ variantId, warehouseId: warehouseA, limit: 50 });
    const total = balances.body.data.items.reduce(
      (acc: number, b: { quantity: string }) => acc + Number(b.quantity), 0,
    );
    expect(total).toBe(1);
  });

  test('dashboard alerts: low stock after race, out-of-stock variant detected', async () => {
    // Drop total below the variant minimum (5): currently 1 (A) + 4 (B).
    const drop = await asA(request(app).post('/api/v1/tenant/inventory/movements/output')).send({
      type: 'output', reason: 'Trigger low-stock alert',
      items: [{ variantId, quantity: '1', warehouseId: warehouseB }],
    });
    expect(drop.status).toBe(201);
    const dashboard = await asA(request(app).get('/api/v1/tenant/inventory/dashboard'));
    expect(dashboard.status).toBe(200);
    const skus = dashboard.body.data.lowStock.map((a: { sku: string }) => a.sku);
    expect(skus.length).toBeGreaterThan(0);
    // The second variant never received stock.
    expect(dashboard.body.data.outOfStock.length).toBeGreaterThan(0);
  });

  test('authorization: reader cannot write; outsider has no context', async () => {
    const read = await request(app).get('/api/v1/tenant/inventory/products')
      .set('Authorization', readerTokenA).set('X-Tenant-ID', tenantA);
    expect(read.status).toBe(200);

    const write = await request(app).post('/api/v1/tenant/inventory/movements/input')
      .set('Authorization', readerTokenA).set('X-Tenant-ID', tenantA)
      .send({ type: 'input', items: [{ variantId, quantity: '1', warehouseId: warehouseA }] });
    expect(write.status).toBe(403);

    const outsider = await request(app).get('/api/v1/tenant/inventory/products')
      .set('Authorization', outsiderToken).set('X-Tenant-ID', tenantA);
    expect(outsider.status).toBe(403);
  });

  test('commercial gate: expired subscription and plan without inventory module are blocked', async () => {
    const expiredTenant = await prisma.tenant.findFirstOrThrow({ where: { slug: `${prefix}-expired` } });
    const expired = await request(app).get('/api/v1/tenant/inventory/dashboard')
      .set('Authorization', ownerTokenExpired).set('X-Tenant-ID', expiredTenant.id);
    expect(expired.status).toBe(403);
    expect(expired.body.code).toBe('TENANT_CAPABILITY_DISABLED');

    const noEntitlementToken = (globalThis as Record<string, unknown>).__invNoEntitlementOwner as string;
    const noEntitlementTenant = (globalThis as Record<string, unknown>).__invNoEntitlementTenant as string;
    const blocked = await request(app).get('/api/v1/tenant/inventory/dashboard')
      .set('Authorization', noEntitlementToken).set('X-Tenant-ID', noEntitlementTenant);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TENANT_CAPABILITY_DISABLED');
  });

  test('tenantId in payload is rejected (strict schemas)', async () => {
    const res = await asA(request(app).post('/api/v1/tenant/inventory/categories'))
      .send({ name: 'X', slug: 'x', tenantId: tenantB });
    expect(res.status).toBe(400);
  });
});
