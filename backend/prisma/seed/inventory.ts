import type { PrismaClient } from '@prisma/client';
import { InventoryService } from '../../src/services/inventory/inventory.service';
import type { PrismaService } from '../../src/services/prisma.service';
import { counts } from './accounts';
import { namespace, seedId } from './dataset';
import type { TenantKey } from './dataset';

export const productCount = 50;
export const warehouseNames = ['Central', 'Norte', 'Mostrador'] as const;
const categories = ['Bebidas', 'Limpieza', 'Oficina', 'Accesorios'] as const;
const categoryId = (key: TenantKey, index: number) => seedId('category', key, index % categories.length);
export const movementPrefix = (key: TenantKey) => `${namespace}-${key}-stock-`;

async function seedInventorySetup(prisma: PrismaClient, key: TenantKey, tenantId: string) {
  return prisma.$transaction(async (tx) => {
    const result = counts();
    const category = await tx.productCategory.createMany({
      data: categories.map((name, i) => ({ id: categoryId(key, i), tenantId, name, slug: `demo-${name.toLowerCase()}` })),
      skipDuplicates: true,
    });
    result.created += category.count;
    result.reused += categories.length - category.count;
    await tx.productCategory.findMany({ where: { tenantId, id: { in: categories.map((_, i) => categoryId(key, i)) } } })
      .then((rows) => {
        if (rows.length !== categories.length) throw new Error('Seed category key collision.');
      });
    for (const [index, name] of warehouseNames.entries()) {
      const id = seedId('warehouse', key, index);
      if (await tx.warehouse.findUnique({ where: { id } })) {
        result.reused += 4;
        continue;
      }
      await tx.warehouse.create({ data: {
        id, tenantId, name: `Almacén ${name}`, code: `DEMO-${index + 1}`, address: `Ubicación sintética ${index + 1}`,
        locations: { create: ['MAIN', 'A1', 'B1'].map((code) => ({
          id: seedId('location', key, index, code), code,
          name: code === 'MAIN' ? 'Principal' : `Anaquel ${code}`, isDefault: code === 'MAIN',
        })) },
      } });
      result.created += 4;
    }
    for (let index = 0; index < productCount; index++) {
      const id = seedId('product', key, index);
      const variants = index < 25 ? 2 : 1;
      if (await tx.product.findUnique({ where: { id } })) {
        result.reused += 1 + variants;
        continue;
      }
      const category = categories[index % categories.length];
      await tx.product.create({
        data: {
          id, tenantId, categoryId: categoryId(key, index),
          name: `${category} · Artículo ${index + 1}`, description: 'Producto sintético de demostración.',
          unit: 'piece', currency: 'MXN', isActive: index !== productCount - 1,
          variants: { create: Array.from({ length: variants }, (_, variant) => ({
            id: seedId('variant', key, index, variant),
            sku: `DEMO-${index + 1}-${variant + 1}`,
            barcode: `DEMO-BAR-${index + 1}-${variant + 1}`,
            attributes: variants > 1 ? { presentation: variant === 0 ? 'Unidad' : 'Paquete' } : undefined,
            minStock: '5.000', referencePriceMinor: BigInt(1500 + index * 100 + variant * 400),
            isDefault: variant === 0,
          })) },
        },
      });
      result.created += 1 + variants;
    }
    return result;
  }, { timeout: 30_000 });
}

export async function seedInventory(prisma: PrismaClient, key: TenantKey, tenantId: string) {
  const result = await seedInventorySetup(prisma, key, tenantId);
  const service = new InventoryService(prisma as PrismaService);
  const ownerId = seedId('user', `owner.${key}`);
  const prefix = movementPrefix(key);
  const existing = await prisma.inventoryMovement.findMany({
    where: { tenantId, idempotencyKey: { startsWith: prefix } },
    select: { id: true, idempotencyKey: true },
  });
  const movements = new Map(existing.map(({ id, idempotencyKey }) => [idempotencyKey, id]));
  const register = async (suffix: string, input: Parameters<InventoryService['registerMovement']>[2]) => {
    const idempotencyKey = `${prefix}${suffix}`;
    const prior = movements.get(idempotencyKey);
    if (prior) {
      result.reused++;
      return prior;
    }
    const movement = await service.registerMovement(tenantId, ownerId, { ...input, reference: namespace }, idempotencyKey);
    result.created++;
    return movement.id;
  };
  for (let i = 0; i < productCount - 1; i++) {
    const variantId = seedId('variant', key, i, 0);
    const warehouseId = seedId('warehouse', key, i % 3);
    const initial = i <= 25 ? '20.000' : i % 2 === 0 ? '2.000' : '12.000';
    const items = [{ variantId, warehouseId, quantity: initial }];
    if (i < 25) items.push({ variantId: seedId('variant', key, i, 1), warehouseId, quantity: '12.500' });
    await register(`${i}-input`, { type: 'input', items });
    if (i <= 25 || i % 2 === 0) {
      await register(`${i}-output`, { type: 'output', items: [{ variantId, warehouseId, quantity: '2.000' }] });
    } else {
      await register(`${i}-adjustment`, {
        type: 'adjustment', reason: 'Synthetic inventory count',
        items: [{ variantId, warehouseId, delta: '-1.250' }],
      });
    }
    if (i > 25) continue;
    const transferred = await register(`${i}-transfer`, {
      type: 'transfer',
      items: [{
        variantId, quantity: '4.000', fromWarehouseId: warehouseId,
        toWarehouseId: seedId('warehouse', key, (i + 1) % 3),
        toLocationId: seedId('location', key, (i + 1) % 3, 'A1'),
      }],
    });
    const reversalKey = `${prefix}${i}-reversal`;
    if (movements.has(reversalKey)) {
      result.reused++;
    } else if (await prisma.inventoryMovement.findFirst({ where: { tenantId, reversesMovementId: transferred } })) {
      result.skipped++;
    } else {
      await service.reverseMovement(tenantId, ownerId, transferred, { reason: 'Synthetic transfer reversal' }, reversalKey);
      result.created++;
    }
  }
  return result;
}
