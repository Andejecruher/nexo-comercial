import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant commercial catalog HTTP client (Phase 6).
 *
 * The backend is the only authorization source: every call forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never
 * an authorization) and the API revalidates membership, tenant status, the
 * `catalog` capability (including the commercial gate) and the specific
 * `tenant.catalog.*` permission on each request. Prices are exact minor-unit
 * strings; availability is derived from inventory and never sent as stock.
 */

export const TENANT_CATALOG_READ_PERMISSION = 'tenant.catalog.read';
export const TENANT_CATALOG_MANAGE_PERMISSION = 'tenant.catalog.manage';
export const TENANT_CATALOG_PUBLISH_PERMISSION = 'tenant.catalog.publish';

export type CatalogAvailability = 'available' | 'out_of_stock' | 'on_request' | 'unavailable';
export type CatalogItemStatus = 'draft' | 'published' | 'unpublished' | 'archived';
export type CatalogPriceVisibility = 'visible' | 'hidden' | 'on_request';

export interface CatalogSettings {
  id: string;
  name: string;
  description?: string;
  publicSlug: string;
  isActive: boolean;
  contactEmail?: string;
  contactPhone?: string;
  whatsappPhone?: string;
  showPrices: boolean;
  outOfStockBehavior: 'show_unavailable' | 'hide';
  sortOrder: number;
  publicPath: string;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogDashboard {
  catalog?: CatalogSettings;
  counts: Record<CatalogItemStatus, number>;
  totalItems: number;
  totalImages: number;
}

export interface CatalogVariant {
  id: string;
  variantId: string;
  sku: string;
  attributes: Record<string, unknown>;
  label: string;
  priceMinor?: string;
  currency: string;
  isPublished: boolean;
  sortOrder: number;
  availability: CatalogAvailability;
  totalQuantity: string;
}

export interface CatalogImage {
  id: string;
  url: string;
  mimeType: string;
  width: number;
  height: number;
  sortOrder: number;
  isPrimary: boolean;
  isPublished: boolean;
  createdAt: string;
}

export interface CatalogItem {
  id: string;
  catalogId: string;
  productId: string;
  productName: string;
  productKind: 'physical' | 'service';
  categoryId?: string;
  categoryName?: string;
  categorySlug?: string;
  slug: string;
  title: string;
  description?: string;
  status: CatalogItemStatus;
  priceVisibility: CatalogPriceVisibility;
  isFeatured: boolean;
  sortOrder: number;
  publishedAt?: string;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
  availability: CatalogAvailability;
  variants: CatalogVariant[];
  images: CatalogImage[];
  minPriceMinor?: string;
  maxPriceMinor?: string;
  currency: string;
}

export interface CatalogInventoryVariant {
  id: string;
  sku: string;
  attributes: Record<string, unknown>;
  label: string;
  isDefault: boolean;
  isActive: boolean;
  totalQuantity: string;
  availability: CatalogAvailability;
}

export interface CatalogInventoryProduct {
  id: string;
  name: string;
  kind: 'physical' | 'service';
  currency: string;
  isActive: boolean;
  categoryId?: string;
  categoryName?: string;
  variants: CatalogInventoryVariant[];
}

export interface CatalogInventoryCategory {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  productCount: number;
}

export interface PublicCatalogItem {
  slug: string;
  title: string;
  description?: string;
  kind: 'physical' | 'service';
  category?: { name: string; slug: string };
  priceMinor?: string;
  currency?: string;
  priceVisibility: CatalogPriceVisibility;
  availability: CatalogAvailability;
  isFeatured: boolean;
  images: Array<{ url: string; alt: string; isPrimary: boolean }>;
  variants: Array<{
    label: string;
    attributes: Record<string, unknown>;
    priceMinor?: string;
    currency?: string;
    availability: CatalogAvailability;
  }>;
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

const BASE = '/tenant/catalog';

export function isCatalogAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.catalog === true;
}

export function canReadCatalog(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CATALOG_READ_PERMISSION);
}

export function canManageCatalog(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CATALOG_MANAGE_PERMISSION);
}

export function canPublishCatalog(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CATALOG_PUBLISH_PERMISSION);
}

export async function getCatalogDashboard(
  tenantId: string,
  signal?: AbortSignal,
): Promise<CatalogDashboard> {
  return unwrap(
    await apiClient.get<CatalogDashboard>(`${BASE}/dashboard`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function getCatalogSettings(
  tenantId: string,
  signal?: AbortSignal,
): Promise<{ catalog?: CatalogSettings }> {
  return unwrap(
    await apiClient.get<{ catalog?: CatalogSettings }>(`${BASE}/settings`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function saveCatalogSettings(
  tenantId: string,
  input: Partial<
    Pick<
      CatalogSettings,
      | 'name'
      | 'description'
      | 'publicSlug'
      | 'contactEmail'
      | 'contactPhone'
      | 'whatsappPhone'
      | 'showPrices'
      | 'outOfStockBehavior'
    >
  >,
): Promise<CatalogSettings> {
  return unwrap(
    await apiClient.put<CatalogSettings>(`${BASE}/settings`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function setCatalogActive(
  tenantId: string,
  active: boolean,
): Promise<CatalogSettings> {
  return unwrap(
    await apiClient.post<CatalogSettings>(
      `${BASE}/settings/${active ? 'activate' : 'deactivate'}`,
      {},
      { headers: headers(tenantId) },
    ),
  );
}

export async function listCatalogProducts(
  tenantId: string,
  query: { search?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: CatalogInventoryProduct[] }> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  const suffix = params.toString();
  return unwrap(
    await apiClient.get<{ items: CatalogInventoryProduct[] }>(
      `${BASE}/products${suffix ? `?${suffix}` : ''}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function listCatalogCategories(
  tenantId: string,
  signal?: AbortSignal,
): Promise<{ items: CatalogInventoryCategory[] }> {
  return unwrap(
    await apiClient.get<{ items: CatalogInventoryCategory[] }>(`${BASE}/categories`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function listCatalogItems(
  tenantId: string,
  query: { status?: CatalogItemStatus; search?: string; page?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ items: CatalogItem[]; meta?: { total?: number } }> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.search) params.set('search', query.search);
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  const suffix = params.toString();
  return unwrap(
    await apiClient.get<{ items: CatalogItem[]; meta?: { total?: number } }>(
      `${BASE}/items${suffix ? `?${suffix}` : ''}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function getCatalogItem(
  tenantId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.get<CatalogItem>(`${BASE}/items/${itemId}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createCatalogItem(
  tenantId: string,
  input: {
    productId: string;
    title: string;
    description?: string;
    categoryId?: string;
    priceVisibility?: CatalogPriceVisibility;
    isFeatured?: boolean;
    variantIds?: string[];
  },
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.post<CatalogItem>(`${BASE}/items`, input, { headers: headers(tenantId) }),
  );
}

export async function updateCatalogItem(
  tenantId: string,
  itemId: string,
  input: {
    title?: string;
    description?: string | null;
    categoryId?: string | null;
    priceVisibility?: CatalogPriceVisibility;
    isFeatured?: boolean;
    sortOrder?: number;
  },
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.patch<CatalogItem>(`${BASE}/items/${itemId}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function setCatalogVariants(
  tenantId: string,
  itemId: string,
  variants: Array<{ variantId: string; priceMinor?: string | null; isPublished?: boolean }>,
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.put<CatalogItem>(
      `${BASE}/items/${itemId}/variants`,
      { variants },
      { headers: headers(tenantId) },
    ),
  );
}

export async function updateCatalogVariant(
  tenantId: string,
  itemId: string,
  variantRowId: string,
  input: { priceMinor?: string | null; isPublished?: boolean },
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.patch<CatalogItem>(`${BASE}/items/${itemId}/variants/${variantRowId}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function transitionCatalogItem(
  tenantId: string,
  itemId: string,
  action: 'publish' | 'unpublish' | 'archive',
): Promise<CatalogItem> {
  return unwrap(
    await apiClient.post<CatalogItem>(
      `${BASE}/items/${itemId}/${action}`,
      {},
      {
        headers: headers(tenantId),
      },
    ),
  );
}

export async function previewCatalogItem(
  tenantId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<PublicCatalogItem> {
  return unwrap(
    await apiClient.get<PublicCatalogItem>(`${BASE}/items/${itemId}/preview`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function uploadCatalogImage(
  tenantId: string,
  itemId: string,
  file: File,
): Promise<CatalogImage> {
  const body = new FormData();
  body.append('image', file);
  return unwrap(
    await apiClient.post<CatalogImage>(`${BASE}/items/${itemId}/images`, body, {
      headers: headers(tenantId),
    }),
  );
}

export async function updateCatalogImage(
  tenantId: string,
  itemId: string,
  imageId: string,
  input: { sortOrder?: number; isPrimary?: boolean; isPublished?: boolean },
): Promise<CatalogImage> {
  return unwrap(
    await apiClient.patch<CatalogImage>(`${BASE}/items/${itemId}/images/${imageId}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function deleteCatalogImage(
  tenantId: string,
  itemId: string,
  imageId: string,
): Promise<void> {
  const response = await apiClient.delete<void>(`${BASE}/items/${itemId}/images/${imageId}`, {
    headers: headers(tenantId),
  });
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
}
