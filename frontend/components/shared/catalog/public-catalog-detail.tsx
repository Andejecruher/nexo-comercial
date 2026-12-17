'use client';

import Link from 'next/link';
import { ArrowLeft, Share2 } from 'lucide-react';
import {
  formatMinorUnits,
  whatsappHref,
  type PublicCatalog,
  type PublicCatalogItem,
} from '@/lib/shared/public-catalog-api';
import { CatalogAvailabilityBadge, CatalogPrice } from './public-catalog-view';

async function shareLink(title: string, url: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch {
      // fall through to clipboard
    }
  }
  await navigator.clipboard?.writeText(url);
}

export function PublicCatalogDetail({
  catalog,
  item,
}: {
  catalog: PublicCatalog;
  item: PublicCatalogItem;
}) {
  const primary = item.images.find((image) => image.isPrimary) ?? item.images[0];
  const whatsapp = catalog.contact.whatsappPhone
    ? whatsappHref(
        catalog.contact.whatsappPhone,
        `Hola ${catalog.name}, me interesa "${item.title}" que vi en su catálogo.`,
      )
    : undefined;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link
            href={`/catalogo/${catalog.slug}`}
            className="inline-flex items-center gap-2 text-sm font-medium hover:underline"
          >
            <ArrowLeft className="size-4" /> {catalog.name}
          </Link>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
            onClick={() => void shareLink(item.title, window.location.href)}
          >
            <Share2 className="size-4" /> Compartir
          </button>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-8 px-4 py-8 sm:px-6 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="aspect-[4/3] overflow-hidden rounded-lg border bg-muted">
            {primary ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={primary.url} alt={primary.alt} className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                Sin imagen
              </div>
            )}
          </div>
          {item.images.length > 1 ? (
            <div className="grid grid-cols-4 gap-2">
              {item.images.map((image) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={image.url}
                  src={image.url}
                  alt={image.alt}
                  className="aspect-square w-full rounded-md border object-cover"
                />
              ))}
            </div>
          ) : null}
        </div>

        <div className="space-y-4">
          {item.category ? (
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {item.category.name}
            </p>
          ) : null}
          <h1 className="text-2xl font-bold tracking-tight">{item.title}</h1>
          <div className="flex flex-wrap items-center gap-3">
            <CatalogPrice item={item} showPrices={catalog.showPrices} />
            <CatalogAvailabilityBadge availability={item.availability} />
            <span className="text-xs text-muted-foreground">
              {item.kind === 'service' ? 'Servicio' : 'Producto físico'}
            </span>
          </div>
          {item.description ? (
            <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
              {item.description}
            </p>
          ) : null}

          {item.variants.length > 0 ? (
            <section aria-labelledby="variants-title" className="space-y-2">
              <h2 id="variants-title" className="text-sm font-semibold">
                Presentaciones
              </h2>
              <ul className="divide-y rounded-md border">
                {item.variants.map((variant, index) => (
                  <li
                    key={`${variant.label}-${index}`}
                    className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                  >
                    <span className="font-medium">{variant.label}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        {variant.priceMinor !== undefined && catalog.showPrices
                          ? formatMinorUnits(
                              variant.priceMinor,
                              variant.currency ?? catalog.currency,
                            )
                          : item.priceVisibility === 'on_request'
                            ? 'Bajo consulta'
                            : 'Sin precio'}
                      </span>
                      <CatalogAvailabilityBadge availability={variant.availability} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="space-y-2 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Contacto comercial</h2>
            {catalog.contact.email ? (
              <p className="text-sm">
                Correo:{' '}
                <a className="underline" href={`mailto:${catalog.contact.email}`}>
                  {catalog.contact.email}
                </a>
              </p>
            ) : null}
            {catalog.contact.phone ? (
              <p className="text-sm">Teléfono: {catalog.contact.phone}</p>
            ) : null}
            {whatsapp ? (
              <a
                href={whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex rounded-md px-4 py-2 text-sm font-medium text-white"
                style={{ backgroundColor: catalog.branding.primaryColor }}
              >
                Consultar por WhatsApp
              </a>
            ) : (
              <p className="text-xs text-muted-foreground">
                La empresa no publicó un número de WhatsApp comercial.
              </p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
