import type { Metadata } from 'next';
import { cache } from 'react';
import { CatalogUnavailable } from '@/components/shared/catalog/catalog-unavailable';
import { PublicCatalogDetail } from '@/components/shared/catalog/public-catalog-detail';
import {
  getPublicCatalog,
  getPublicCatalogItem,
  type PublicCatalog,
  type PublicCatalogItem,
} from '@/lib/shared/public-catalog-api';

export const dynamic = 'force-dynamic';

const cachedCatalog = cache(async (slug: string): Promise<PublicCatalog | undefined> => {
  try {
    return await getPublicCatalog(slug);
  } catch {
    return undefined;
  }
});

const cachedItem = cache(
  async (slug: string, productSlug: string): Promise<PublicCatalogItem | undefined> => {
    try {
      return await getPublicCatalogItem(slug, productSlug);
    } catch {
      return undefined;
    }
  },
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string; productSlug: string }>;
}): Promise<Metadata> {
  const { tenantSlug, productSlug } = await params;
  const [catalog, item] = await Promise.all([
    cachedCatalog(tenantSlug),
    cachedItem(tenantSlug, productSlug),
  ]);
  if (!catalog || !item) {
    return {
      title: 'Producto no disponible',
      description: 'Este producto no está disponible.',
      robots: { index: false, follow: false },
    };
  }
  const image = item.images.find((entry) => entry.isPrimary) ?? item.images[0];
  return {
    title: `${item.title} — ${catalog.name}`,
    description: item.description ?? `${item.title} en el catálogo de ${catalog.name}.`,
    alternates: { canonical: `/catalogo/${catalog.slug}/${item.slug}` },
    openGraph: {
      title: `${item.title} — ${catalog.name}`,
      description: item.description ?? `${item.title} en el catálogo de ${catalog.name}.`,
      type: 'website',
      ...(image ? { images: [{ url: image.url, alt: image.alt }] } : {}),
    },
  };
}

export default async function PublicCatalogItemPage({
  params,
}: {
  params: Promise<{ tenantSlug: string; productSlug: string }>;
}) {
  const { tenantSlug, productSlug } = await params;
  const [catalog, item] = await Promise.all([
    cachedCatalog(tenantSlug),
    cachedItem(tenantSlug, productSlug),
  ]);
  if (!catalog || !item) return <CatalogUnavailable />;
  return <PublicCatalogDetail catalog={catalog} item={item} />;
}
