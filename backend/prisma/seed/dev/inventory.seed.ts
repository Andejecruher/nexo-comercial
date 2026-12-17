import { PrismaClient, TenantCapabilityKey } from '@prisma/client';
import { InventoryService } from '../../../src/services/inventory/inventory.service';

/**
 * Local-only inventory demo seed (Phase 5).
 *
 * Seeds ONE demo tenant (nexo-demo-alfa, active Profesional subscription
 * whose plan already carries the `inventory` module entitlement from the
 * Phase 4 billing seed) with categories, simple and multi-variant products,
 * a service, warehouses/locations and initial stock recorded THROUGH
 * InventoryService movements — never by writing balances directly.
 *
 * Demo Beta intentionally receives nothing: its subscription is expired and
 * its plan has no inventory module, so it must stay blocked by the
 * commercial gate. Enabling the capability row here is Alfa-only.
 *
 * Idempotent: natural uniques (tenant+slug, tenant+SKU, tenant+code) and
 * fixed movement idempotency keys make a second run a no-op replay.
 * Guard rails mirror the other dev seeds: never in production, opt-in only.
 */

const DEMO_SLUG = 'nexo-demo-alfa';

export async function seedInventory(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run the inventory demo seed in production.');
  }
  if (process.env.SEED_TENANT_WORKSPACE !== '1') {
    throw new Error('Set SEED_TENANT_WORKSPACE=1 to run the local inventory demo seed.');
  }

  const tenant = await prisma.tenant.findUnique({
    where: { slug: DEMO_SLUG },
    select: { id: true, ownerId: true },
  });
  if (!tenant?.ownerId) {
    console.log('ℹ️ Inventory demo seed skipped: demo Alfa tenant not found (run workspace seed first).');
    return;
  }
  const tenantId = tenant.id;
  const actorId = tenant.ownerId;
  const service = new InventoryService(prisma as never);

  // Capability row (Alfa only). Effective access still requires the usable
  // subscription with the inventory module entitlement + RBAC permissions.
  await prisma.tenantCapability.upsert({
    where: { tenantId_capability: { tenantId, capability: TenantCapabilityKey.inventory } },
    update: { enabled: true, enabledAt: new Date(), enabledBy: actorId },
    create: {
      tenantId,
      capability: TenantCapabilityKey.inventory,
      enabled: true,
      enabledAt: new Date(),
      enabledBy: actorId,
      reason: 'Local inventory demo seed (SEED_TENANT_WORKSPACE=1)',
    },
  });

  const categoryByName = async (name: string, slug: string) => {
    const existing = await prisma.productCategory.findFirst({ where: { tenantId, slug } });
    if (existing) return existing;
    const created = await service.createCategory(tenantId, actorId, { name, slug });
    return { id: created.id };
  };
  const bebidas = await categoryByName('Bebidas', 'bebidas');
  const limpieza = await categoryByName('Limpieza', 'limpieza');

  const productByName = async (
    name: string,
    input: Parameters<typeof service.createProduct>[2],
  ): Promise<string> => {
    const existing = await prisma.product.findFirst({ where: { tenantId, name } });
    if (existing) return existing.id;
    const created = await service.createProduct(tenantId, actorId, input);
    return created.id;
  };

  const aguaId = await productByName('Agua mineral (demo)', {
    name: 'Agua mineral (demo)',
    categoryId: bebidas.id,
    currency: 'MXN',
    unit: 'piece',
    variants: [
      { sku: 'DEMO-AGUA-600', barcode: '750DEMO600', minStock: '10', referencePriceMinor: 1500, isDefault: true },
      { sku: 'DEMO-AGUA-1L', minStock: '5', referencePriceMinor: 2500 },
    ],
  });
  void aguaId;
  await productByName('Jabón líquido 1L (demo)', {
    name: 'Jabón líquido 1L (demo)',
    categoryId: limpieza.id,
    currency: 'MXN',
    unit: 'piece',
    variants: [{ sku: 'DEMO-JABON-1L', minStock: '3', referencePriceMinor: 8900, isDefault: true }],
  });
  await productByName('Refresco 355ml (demo)', {
    name: 'Refresco 355ml (demo)',
    categoryId: bebidas.id,
    currency: 'MXN',
    unit: 'piece',
    variants: [{ sku: 'DEMO-REF-355', minStock: '20', referencePriceMinor: 1800, isDefault: true }],
  });
  await productByName('Galletas demo (agotado)', {
    name: 'Galletas demo (agotado)',
    categoryId: bebidas.id,
    currency: 'MXN',
    unit: 'piece',
    variants: [{ sku: 'DEMO-GAL-01', minStock: '4', referencePriceMinor: 2200, isDefault: true }],
  });
  await productByName('Envío a domicilio (demo)', {
    name: 'Envío a domicilio (demo)',
    currency: 'MXN',
    kind: 'service',
    variants: [{ sku: 'DEMO-ENVIO', isDefault: true }],
  });

  const variantIdBySku = async (sku: string): Promise<string> => {
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { tenantId_sku: { tenantId, sku } },
    });
    return variant.id;
  };

  const warehouseByCode = async (name: string, code: string): Promise<string> => {
    const existing = await prisma.warehouse.findFirst({ where: { tenantId, code } });
    if (existing) return existing.id;
    const created = await service.createWarehouse(tenantId, actorId, { name, code });
    return created.id;
  };
  const centralId = await warehouseByCode('Almacén central (demo)', 'CENTRAL');
  const norteId = await warehouseByCode('Almacén norte (demo)', 'NORTE');

  const anaquel = await prisma.warehouseLocation.findFirst({
    where: { tenantId, warehouseId: centralId, code: 'A1' },
  });
  if (!anaquel) {
    await service.createLocation(tenantId, actorId, centralId, { name: 'Anaquel 1 (demo)', code: 'A1' });
  }

  const move = (key: string, input: Parameters<typeof service.registerMovement>[2]) =>
    service.registerMovement(tenantId, actorId, input, key);

  await move('seed-inv-alfa-in-ag600', {
    type: 'input', reference: 'SEED-INIT', reason: 'Existencia inicial demo',
    items: [{ variantId: await variantIdBySku('DEMO-AGUA-600'), quantity: '120', warehouseId: centralId }],
  });
  await move('seed-inv-alfa-in-ag1l', {
    type: 'input', reference: 'SEED-INIT', reason: 'Existencia inicial demo',
    items: [{ variantId: await variantIdBySku('DEMO-AGUA-1L'), quantity: '40', warehouseId: centralId }],
  });
  await move('seed-inv-alfa-in-jabon', {
    type: 'input', reference: 'SEED-INIT', reason: 'Existencia inicial demo',
    items: [{ variantId: await variantIdBySku('DEMO-JABON-1L'), quantity: '15', warehouseId: centralId }],
  });
  await move('seed-inv-alfa-in-ref', {
    type: 'input', reference: 'SEED-INIT', reason: 'Existencia inicial demo (bajo mínimo)',
    items: [{ variantId: await variantIdBySku('DEMO-REF-355'), quantity: '5', warehouseId: centralId }],
  });
  await move('seed-inv-alfa-trf-ag600', {
    type: 'transfer', reference: 'SEED-TRF', reason: 'Rebalanceo demo entre almacenes',
    items: [{
      variantId: await variantIdBySku('DEMO-AGUA-600'), quantity: '24',
      fromWarehouseId: centralId, toWarehouseId: norteId,
    }],
  });
  await move('seed-inv-alfa-out-ag600', {
    type: 'output', reference: 'SEED-OUT', reason: 'Salida demo',
    items: [{ variantId: await variantIdBySku('DEMO-AGUA-600'), quantity: '6', warehouseId: centralId }],
  });

  console.log('✅ Inventory demo seeded for nexo-demo-alfa (Beta intentionally untouched).');
}
