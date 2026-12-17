import { PrismaClient, TenantCapabilityKey } from '@prisma/client';
import sharp from 'sharp';
import { CatalogService } from '../../../src/services/catalog/catalog.service';
import {
  createCatalogImageStorage,
  type CatalogImageStorage,
} from '../../../src/services/catalog/catalog-image.storage';
import { env } from '../../../src/config/env.config';

/**
 * Local-only commercial catalog demo seed (Phase 6).
 *
 * Alfa (usable Profesional subscription + `catalog` capability row) receives a
 * fully configured storefront: published products, a draft, an out-of-stock
 * item, a multi-variant product, a service with "price on request", prices,
 * categories and a synthetic local image. Beta receives an active catalog
 * fixture too, but its expired subscription keeps it publicly invisible.
 *
 * Stock is never written here: availability comes from the Phase 5 inventory
 * seed. Idempotent by natural uniques (tenant catalog, catalog+product, item
 * image count) and guarded like the other dev seeds (never in production,
 * opt-in only).
 */

const ALFA_SLUG = 'nexo-demo-alfa';
const BETA_SLUG = 'nexo-demo-beta';

async function syntheticImage(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 640, height: 480, channels: 3, background: color } })
    .png()
    .toBuffer();
}

async function attachImage(
  prisma: PrismaClient,
  service: CatalogService,
  tenantId: string,
  itemId: string,
  color: { r: number; g: number; b: number },
): Promise<void> {
  const existing = await prisma.catalogImage.count({
    where: { tenantId, catalogItemId: itemId },
  });
  if (existing > 0) return;
  const png = await syntheticImage(color);
  const image = await service.addImage(tenantId, itemId, {
    filename: 'demo.png',
    mimeType: 'image/png',
    buffer: png,
  });
  await service.updateImage(tenantId, itemId, image.id, { isPrimary: true, isPublished: true });
}

export async function seedCatalog(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run the catalog demo seed in production.');
  }
  if (process.env.SEED_TENANT_WORKSPACE !== '1') {
    throw new Error('Set SEED_TENANT_WORKSPACE=1 to run the local catalog demo seed.');
  }

  const storage: CatalogImageStorage = createCatalogImageStorage({
    driver: env.CATALOG_IMAGE_STORAGE_DRIVER,
    localDir: env.CATALOG_IMAGE_LOCAL_DIR,
  });
  const service = new CatalogService(prisma as never, storage);

  const alfa = await prisma.tenant.findUnique({
    where: { slug: ALFA_SLUG },
    select: { id: true, ownerId: true },
  });
  if (!alfa?.ownerId) {
    console.log('ℹ️ Catalog demo seed skipped: demo Alfa tenant not found.');
    return;
  }
  const tenantId = alfa.id;
  const actorId = alfa.ownerId;

  await prisma.tenantCapability.upsert({
    where: { tenantId_capability: { tenantId, capability: TenantCapabilityKey.catalog } },
    update: { enabled: true, enabledAt: new Date(), enabledBy: actorId },
    create: {
      tenantId,
      capability: TenantCapabilityKey.catalog,
      enabled: true,
      enabledAt: new Date(),
      enabledBy: actorId,
      reason: 'Local catalog demo seed (SEED_TENANT_WORKSPACE=1)',
    },
  });

  await service.saveSettings(tenantId, {
    name: 'Nexo Demo Alfa — Tienda',
    description: 'Catálogo comercial de demostración de Nexo Demo Alfa.',
    publicSlug: ALFA_SLUG,
    contactEmail: 'ventas.alfa@demo.local',
    contactPhone: '+52 155 0000 0001',
    whatsappPhone: '+5215500000001',
    showPrices: true,
    outOfStockBehavior: 'show_unavailable',
  });
  await service.setCatalogActive(tenantId, true);

  const productByName = async (name: string) => {
    const product = await prisma.product.findFirst({
      where: { tenantId, name },
      include: { variants: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } },
    });
    if (!product) throw new Error(`Catalog seed requires inventory product "${name}".`);
    return product;
  };
  const ensureItem = async (
    productName: string,
    input: { title: string; description?: string; priceVisibility?: 'visible' | 'hidden' | 'on_request'; featured?: boolean },
  ) => {
    const product = await productByName(productName);
    const catalog = await prisma.commercialCatalog.findUniqueOrThrow({ where: { tenantId } });
    const existing = await prisma.catalogItem.findUnique({
      where: { catalogId_productId: { catalogId: catalog.id, productId: product.id } },
      select: { id: true },
    });
    if (existing) return { itemId: existing.id, product };
    const item = await service.createItem(tenantId, actorId, {
      productId: product.id,
      title: input.title,
      description: input.description,
      categoryId: product.categoryId ?? undefined,
      priceVisibility: input.priceVisibility ?? 'visible',
      isFeatured: input.featured ?? false,
    });
    return { itemId: item.id, product };
  };

  const agua = await ensureItem('Agua mineral (demo)', {
    title: 'Agua mineral',
    description: 'Agua mineral en presentaciones de 600 ml y 1 L.',
    featured: true,
  });
  await service.setItemVariants(tenantId, actorId, agua.itemId, [
    { variantId: agua.product.variants[0]!.id, priceMinor: 1500n, isPublished: true },
    { variantId: agua.product.variants[1]!.id, priceMinor: 2500n, isPublished: true },
  ]);
  await service.publishItem(tenantId, actorId, agua.itemId);
  await attachImage(prisma, service, tenantId, agua.itemId, { r: 56, g: 189, b: 248 });

  const jabon = await ensureItem('Jabón líquido 1L (demo)', {
    title: 'Jabón líquido 1 L',
    description: 'Borrador: falta precio y foto definitiva.',
  });
  await service.setItemVariants(tenantId, actorId, jabon.itemId, [
    { variantId: jabon.product.variants[0]!.id, priceMinor: null, isPublished: true },
  ]);

  const refresco = await ensureItem('Refresco 355ml (demo)', {
    title: 'Refresco 355 ml',
    description: 'Existencia limitada: se muestra agotado al llegar a cero.',
  });
  await service.setItemVariants(tenantId, actorId, refresco.itemId, [
    { variantId: refresco.product.variants[0]!.id, priceMinor: 1800n, isPublished: true },
  ]);
  await service.publishItem(tenantId, actorId, refresco.itemId);
  await attachImage(prisma, service, tenantId, refresco.itemId, { r: 248, g: 113, b: 113 });

  const galletas = await ensureItem('Galletas demo (agotado)', {
    title: 'Galletas (agotadas)',
    description: 'Producto sin existencia: el catálogo lo muestra como agotado.',
  });
  await service.setItemVariants(tenantId, actorId, galletas.itemId, [
    { variantId: galletas.product.variants[0]!.id, priceMinor: 2200n, isPublished: true },
  ]);
  await service.publishItem(tenantId, actorId, galletas.itemId);

  const envio = await ensureItem('Envío a domicilio (demo)', {
    title: 'Envío a domicilio',
    description: 'Servicio de entrega local: precio bajo consulta.',
    priceVisibility: 'on_request',
  });
  await service.setItemVariants(tenantId, actorId, envio.itemId, [
    { variantId: envio.product.variants[0]!.id, priceMinor: null, isPublished: true },
  ]);
  await service.publishItem(tenantId, actorId, envio.itemId);

  // Beta: active catalog fixture that must stay publicly invisible because
  // its subscription is expired and its plan has no catalog entitlement.
  const beta = await prisma.tenant.findUnique({
    where: { slug: BETA_SLUG },
    select: { id: true, ownerId: true },
  });
  if (beta?.ownerId) {
    await prisma.tenantCapability.upsert({
      where: {
        tenantId_capability: { tenantId: beta.id, capability: TenantCapabilityKey.catalog },
      },
      update: {},
      create: {
        tenantId: beta.id,
        capability: TenantCapabilityKey.catalog,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: beta.ownerId,
        reason: 'Local catalog demo fixture (blocked by expired subscription)',
      },
    });
    await service.saveSettings(beta.id, {
      name: 'Nexo Demo Beta — Catálogo',
      publicSlug: BETA_SLUG,
      showPrices: true,
      outOfStockBehavior: 'show_unavailable',
    });
    await service.setCatalogActive(beta.id, true);
  }

  console.log('✅ Catalog demo seeded (Alfa usable, Beta fixture blocked by subscription).');
}
