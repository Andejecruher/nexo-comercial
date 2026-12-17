'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Search, Share2, Store } from 'lucide-react';
import {
  formatMinorUnits,
  listPublicCatalogItems,
  whatsappHref,
  type PublicCatalog,
  type PublicCatalogItem,
} from '@/lib/shared/public-catalog-api';

const AVAILABILITY_LABEL: Record<PublicCatalogItem['availability'], string> = {
  available: 'Disponible',
  out_of_stock: 'Agotado',
  on_request: 'Bajo consulta',
  unavailable: 'No disponible',
};

const availabilityClass: Record<PublicCatalogItem['availability'], string> = {
  available: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  out_of_stock: 'bg-red-500/15 text-red-700 dark:text-red-300',
  on_request: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  unavailable: 'bg-muted text-muted-foreground',
};

export function CatalogAvailabilityBadge({
  availability,
}: {
  availability: PublicCatalogItem['availability'];
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${availabilityClass[availability]}`}
    >
      {AVAILABILITY_LABEL[availability]}
    </span>
  );
}

export function CatalogPrice({
  item,
  showPrices,
}: {
  item: Pick<PublicCatalogItem, 'priceMinor' | 'currency' | 'priceVisibility'>;
  showPrices: boolean;
}) {
  if (!showPrices || item.priceVisibility === 'hidden') {
    return <span className="text-sm text-muted-foreground">Precio no publicado</span>;
  }
  if (item.priceVisibility === 'on_request' || item.priceMinor === undefined) {
    return <span className="text-sm font-medium">Precio bajo consulta</span>;
  }
  return (
    <span className="text-sm font-semibold">
      {formatMinorUnits(item.priceMinor, item.currency ?? 'MXN')}
    </span>
  );
}

async function shareLink(title: string, url: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch {
      // User cancelled or share is unavailable: fall through to copy.
    }
  }
  await navigator.clipboard?.writeText(url);
}

export function PublicCatalogView({
  catalog,
  initialItems,
}: {
  catalog: PublicCatalog;
  initialItems: PublicCatalogItem[];
}) {
  const [items, setItems] = useState(initialItems);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = async (next: { search?: string; category?: string }) => {
    setLoading(true);
    setError(undefined);
    try {
      const result = await listPublicCatalogItems(catalog.slug, {
        search: next.search || undefined,
        category: next.category || undefined,
        limit: 48,
      });
      setItems(result.items);
    } catch {
      setError('No se pudieron cargar las publicaciones.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setItems(initialItems);
  }, [initialItems]);

  const featured = useMemo(() => items.filter((item) => item.isFeatured), [items]);
  const whatsapp = catalog.contact.whatsappPhone
    ? whatsappHref(
        catalog.contact.whatsappPhone,
        `Hola ${catalog.name}, vi su catálogo y quiero consultar por un producto.`,
      )
    : undefined;

  return (
    <div className="min-h-screen bg-background">
      <header
        className="border-b"
        style={{
          background: `linear-gradient(135deg, ${catalog.branding.primaryColor}18, ${catalog.branding.secondaryColor}12)`,
        }}
      >
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {catalog.branding.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={catalog.branding.logoUrl}
                  alt={`Logotipo de ${catalog.name}`}
                  className="h-12 w-12 rounded-lg object-contain"
                />
              ) : (
                <span
                  className="flex h-12 w-12 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: catalog.branding.primaryColor }}
                  aria-hidden="true"
                >
                  <Store className="size-6" />
                </span>
              )}
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{catalog.name}</h1>
                {catalog.description ? (
                  <p className="max-w-2xl text-sm text-muted-foreground">{catalog.description}</p>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border bg-background px-3 py-1.5 text-sm hover:bg-muted"
                onClick={() => void shareLink(catalog.name, window.location.href)}
              >
                <Share2 className="size-4" /> Compartir
              </button>
              {whatsapp ? (
                <a
                  href={whatsapp}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium text-white"
                  style={{ backgroundColor: catalog.branding.primaryColor }}
                >
                  Consultar por WhatsApp
                </a>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            {catalog.contact.email ? <span>{catalog.contact.email}</span> : null}
            {catalog.contact.phone ? <span>{catalog.contact.phone}</span> : null}
          </div>

          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void load({ search, category });
            }}
            role="search"
          >
            <label className="relative min-w-56 flex-1">
              <span className="sr-only">Buscar productos</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar en el catálogo…"
                className="w-full rounded-md border bg-background py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring/40"
              />
            </label>
            <button
              type="submit"
              className="rounded-md px-4 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: catalog.branding.primaryColor }}
              disabled={loading}
            >
              {loading ? 'Buscando…' : 'Buscar'}
            </button>
          </form>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6">
        {catalog.categories.length > 0 ? (
          <nav aria-label="Categorías" className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setCategory('');
                void load({ search, category: '' });
              }}
              className={`rounded-full border px-3 py-1 text-sm ${category === '' ? 'bg-foreground text-background' : 'hover:bg-muted'}`}
            >
              Todo ({catalog.categories.reduce((sum, entry) => sum + entry.count, 0)})
            </button>
            {catalog.categories.map((entry) => (
              <button
                key={entry.slug}
                type="button"
                onClick={() => {
                  setCategory(entry.slug);
                  void load({ search, category: entry.slug });
                }}
                className={`rounded-full border px-3 py-1 text-sm ${category === entry.slug ? 'bg-foreground text-background' : 'hover:bg-muted'}`}
              >
                {entry.name} ({entry.count})
              </button>
            ))}
          </nav>
        ) : null}

        {featured.length > 0 && category === '' && search === '' ? (
          <section aria-labelledby="featured-title" className="space-y-3">
            <h2 id="featured-title" className="text-lg font-semibold">
              Destacados
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {featured.map((item) => (
                <CatalogCard key={item.slug} catalog={catalog} item={item} />
              ))}
            </div>
          </section>
        ) : null}

        <section aria-labelledby="catalog-title" className="space-y-3">
          <h2 id="catalog-title" className="text-lg font-semibold">
            Productos y servicios
          </h2>
          {error ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {items.length === 0 ? (
            <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">
              No hay publicaciones disponibles en este momento.
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((item) => (
                <CatalogCard key={item.slug} catalog={catalog} item={item} />
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t py-6 text-center text-xs text-muted-foreground">
        {catalog.name} · Catálogo comercial
      </footer>
    </div>
  );
}

function CatalogCard({ catalog, item }: { catalog: PublicCatalog; item: PublicCatalogItem }) {
  const image = item.images.find((entry) => entry.isPrimary) ?? item.images[0];
  return (
    <Link
      href={`/catalogo/${catalog.slug}/${item.slug}`}
      className="group flex flex-col overflow-hidden rounded-lg border bg-card transition hover:shadow-md"
    >
      <div className="aspect-[4/3] overflow-hidden bg-muted">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={image.url}
            alt={image.alt}
            loading="lazy"
            className="h-full w-full object-cover transition group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <Store className="size-8" aria-hidden="true" />
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-2 font-medium">{item.title}</h3>
          {item.isFeatured ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
              Destacado
            </span>
          ) : null}
        </div>
        {item.category ? (
          <p className="text-xs text-muted-foreground">{item.category.name}</p>
        ) : null}
        <div className="mt-auto flex items-center justify-between gap-2 pt-2">
          <CatalogPrice item={item} showPrices={catalog.showPrices} />
          <CatalogAvailabilityBadge availability={item.availability} />
        </div>
      </div>
    </Link>
  );
}
