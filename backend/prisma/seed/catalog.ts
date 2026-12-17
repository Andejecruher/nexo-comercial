import type { PrismaClient, Tenant } from '@prisma/client';
import sharp from 'sharp';
import { CreateCatalogItemSchema, SetCatalogItemVariantsSchema } from '../../src/services/catalog/catalog.contract';
import { processCatalogImage } from '../../src/services/catalog/catalog-image.image';
import { catalogImageKey, CATALOG_IMAGE_MIME_TYPE, createCatalogImageStorage } from '../../src/services/catalog/catalog-image.storage';
import { counts } from './accounts';
import { demoDate, seedId, tenants, userEmail } from './dataset';
import type { TenantKey } from './dataset';

export const publicationCount = 30;
export const seedStorage = (env: NodeJS.ProcessEnv) => createCatalogImageStorage({
  driver: 'local',
  localDir: env.CATALOG_IMAGE_LOCAL_DIR ?? 'storage/catalog',
});

const statuses = ['published', 'published', 'draft', 'unpublished', 'archived'] as const;

export async function seedCatalog(prisma: PrismaClient, key: TenantKey, tenant: Tenant, env: NodeJS.ProcessEnv) {
  const tenantId = tenant.id;
  const ownerId = seedId('user', `owner.${key}`);
  const storage = seedStorage(env);
  const result = counts();
  const existing = await prisma.commercialCatalog.findUnique({ where: { tenantId } });
  const catalogId = seedId('catalog', key);
  if (existing && existing.id !== catalogId) {
    result.skipped = 1;
    return result;
  }
  if (!existing) {
    await prisma.commercialCatalog.create({
      data: {
        id: catalogId, tenantId, name: `${tenants[key].name} · Catálogo`,
        publicSlug: tenant.slug, isActive: true, contactEmail: userEmail(`sales.${key}`),
        description: 'Catálogo local con disponibilidad derivada del inventario.',
      },
    });
    result.created++;
  } else {
    result.reused++;
  }
  for (let i = 0; i < publicationCount; i++) {
    const id = seedId('catalog-item', key, i);
    const prior = await prisma.catalogItem.findUnique({ where: { id } });
    if (prior) {
      result.reused++;
      continue;
    }
    const product = await prisma.product.findUniqueOrThrow({
      where: { tenantId_id: { tenantId, id: seedId('product', key, i) } },
      include: { variants: { where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { id: 'asc' }] } },
    });
    if (!product.isActive || product.variants.length === 0) {
      result.skipped++;
      continue;
    }
    if (await prisma.catalogItem.findUnique({
      where: { catalogId_productId: { catalogId, productId: product.id } },
    })) {
      result.skipped++;
      continue;
    }
    const item = CreateCatalogItemSchema.parse({
      productId: product.id, title: product.name, categoryId: product.categoryId ?? undefined,
      description: 'Publicación sintética para probar variantes, precio y disponibilidad.',
      isFeatured: i < 2, sortOrder: i, priceVisibility: i % 5 === 2 ? 'on_request' : 'visible',
    });
    const { variants } = SetCatalogItemVariantsSchema.parse({
      variants: product.variants.map((variant, index) => ({
        variantId: variant.id, priceMinor: variant.referencePriceMinor?.toString(),
        isPublished: true, sortOrder: index,
      })),
    });
    const status = statuses[i % statuses.length]!;
    const isPublished = status === 'published';
    const imageId = seedId('catalog-image', key, i);
    const imageKey = catalogImageKey(tenantId, id, imageId);
    const source = Buffer.from(
      `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="480" fill="${tenants[key].color}"/><circle cx="${220 + i * 5}" cy="230" r="140" fill="#e2e8f0"/><path d="M0 410 H640 V480 H0Z" fill="#0f172a"/></svg>`,
    );
    const buffer = await sharp(source).png().toBuffer();
    const image = await processCatalogImage({ filename: 'synthetic.png', mimeType: 'image/png', buffer });
    const saved = await storage.read(imageKey);
    if (!saved) await storage.put(imageKey, image.contents);
    else if (!saved.equals(image.contents)) throw new Error('Existing local seed image has unexpected content.');
    // The deterministic object is safe to reuse if a process stopped after the
    // file write. The publication, its prices and image metadata commit together.
    await prisma.catalogItem.create({
      data: {
        id, tenantId, catalogId, productId: item.productId, slug: `demo-item-${i + 1}`,
        title: item.title, description: item.description, categoryId: item.categoryId ?? undefined,
        priceVisibility: item.priceVisibility, isFeatured: item.isFeatured, sortOrder: item.sortOrder,
        status, createdBy: ownerId, updatedBy: ownerId,
        publishedAt: status === 'draft' ? undefined : demoDate,
        archivedAt: status === 'archived' ? demoDate : undefined,
        variants: { create: variants.map(({ variantId, priceMinor, isPublished, sortOrder }) => ({
          variantId, priceMinor, currency: tenant.currency, isPublished, sortOrder,
        })) },
        images: { create: {
          id: imageId, storageKey: imageKey, width: image.width, height: image.height,
          mimeType: CATALOG_IMAGE_MIME_TYPE, isPrimary: status === 'draft' || isPublished, isPublished,
        } },
      },
    });
    result.created += 2 + variants.length;
  }
  return result;
}
