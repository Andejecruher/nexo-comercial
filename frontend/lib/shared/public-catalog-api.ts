/**
 * Public storefront HTTP client (Phase 6).
 *
 * Unauthenticated by design: it never touches the auth storage nor the tenant
 * workspace provider. The backend re-evaluates visibility on every request and
 * returns only allowlisted public DTOs.
 */
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000';
const API_PREFIX = '/api/v1';

export interface PublicCatalog {
  slug: string;
  name: string;
  description?: string;
  branding: { primaryColor: string; secondaryColor: string; logoUrl?: string };
  contact: { email?: string; phone?: string; whatsappPhone?: string };
  showPrices: boolean;
  outOfStockBehavior: 'show_unavailable' | 'hide';
  currency: string;
  categories: Array<{ name: string; slug: string; count: number }>;
  updatedAt: string;
}

export interface PublicCatalogItem {
  slug: string;
  title: string;
  description?: string;
  kind: 'physical' | 'service';
  category?: { name: string; slug: string };
  priceMinor?: string;
  currency?: string;
  priceVisibility: 'visible' | 'hidden' | 'on_request';
  availability: 'available' | 'out_of_stock' | 'on_request' | 'unavailable';
  isFeatured: boolean;
  images: Array<{ url: string; alt: string; isPrimary: boolean }>;
  variants: Array<{
    label: string;
    attributes: Record<string, unknown>;
    priceMinor?: string;
    currency?: string;
    availability: 'available' | 'out_of_stock' | 'on_request' | 'unavailable';
  }>;
}

async function publicGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${API_PREFIX}${path}`, {
      signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new Error('No se pudo conectar con el catálogo.');
  }
  if (!response.ok) {
    if (response.status === 404) throw new Error('CATALOG_NOT_FOUND');
    throw new Error(`No se pudo cargar el catálogo (HTTP ${response.status}).`);
  }
  const json = (await response.json()) as { success?: boolean; data?: T };
  if (!json.success || json.data === undefined) throw new Error('Respuesta inválida del catálogo.');
  return json.data;
}

export function getPublicCatalog(slug: string, signal?: AbortSignal): Promise<PublicCatalog> {
  return publicGet<PublicCatalog>(`/public/catalogs/${encodeURIComponent(slug)}`, signal);
}

export function listPublicCatalogItems(
  slug: string,
  query: { search?: string; category?: string; page?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ items: PublicCatalogItem[] }> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.category) params.set('category', query.category);
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  const suffix = params.toString();
  return publicGet<{ items: PublicCatalogItem[] }>(
    `/public/catalogs/${encodeURIComponent(slug)}/items${suffix ? `?${suffix}` : ''}`,
    signal,
  );
}

export function getPublicCatalogItem(
  slug: string,
  productSlug: string,
  signal?: AbortSignal,
): Promise<PublicCatalogItem> {
  return publicGet<PublicCatalogItem>(
    `/public/catalogs/${encodeURIComponent(slug)}/items/${encodeURIComponent(productSlug)}`,
    signal,
  );
}

/** Formats exact minor units without floating point. */
export function formatMinorUnits(amountMinor: string, currency: string): string {
  const digits = amountMinor.replace(/^0+(?=\d)/, '');
  const padded = digits.padStart(3, '0');
  const integer = padded.slice(0, -2);
  const fraction = padded.slice(-2);
  return `${currency} ${integer}.${fraction}`;
}

/** Builds a wa.me link with a fully encoded query message. */
export function whatsappHref(phone: string, message: string): string {
  const digits = phone.replace(/[^0-9]/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
