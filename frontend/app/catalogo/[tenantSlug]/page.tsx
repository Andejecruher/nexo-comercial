import type { Metadata } from 'next';
import { cache } from 'react';
import { CatalogUnavailable } from '@/components/shared/catalog/catalog-unavailable';
import { PublicCatalogView } from '@/components/shared/catalog/public-catalog-view';
import {
  getPublicCatalog,
  listPublicCatalogItems,
  type PublicCatalog,
} from '@/lib/shared/public-catalog-api';

export const dynamic = 'force-dynamic';

const cachedCatalog = cache(async (slug: string): Promise<PublicCatalog | undefined> => {
  try {
    return await getPublicCatalog(slug);
  } catch {
    return undefined;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}): Promise<Metadata> {
  const { tenantSlug } = await params;
  const catalog = await cachedCatalog(tenantSlug);
  if (!catalog) {
    return {
      title: 'Catálogo no disponible',
      description: 'Este catálogo no está disponible.',
      robots: { index: false, follow: false },
    };
  }
  const image = catalog.branding.logoUrl;
  return {
    title: `${catalog.name} — Catálogo`,
    description: catalog.description ?? `Catálogo comercial de ${catalog.name}.`,
    alternates: { canonical: `/catalogo/${catalog.slug}` },
    // Publication is revocable, so nothing here may be cached as indexable.
    robots: { index: true, follow: true },
    openGraph: {
      title: `${catalog.name} — Catálogo`,
      description: catalog.description ?? `Catálogo comercial de ${catalog.name}.`,
      type: 'website',
      ...(image ? { images: [{ url: image, alt: catalog.name }] } : {}),
    },
  };
}

export default async function PublicCatalogPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  const catalog = await cachedCatalog(tenantSlug);
  if (!catalog) return <CatalogUnavailable />;
  const items = await listPublicCatalogItems(tenantSlug, { limit: 48 })
    .then((result) => result.items)
    .catch(() => undefined);
  if (!items) return <CatalogUnavailable />;
  return <PublicCatalogView catalog={catalog} initialItems={items} />;
}
