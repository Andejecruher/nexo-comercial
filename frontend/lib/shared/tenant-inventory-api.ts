import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant inventory HTTP client (Phase 5).
 *
 * The backend is the only authorization source: every call forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never
 * an authorization) and the API revalidates membership, tenant status, the
 * `inventory` capability (including the commercial gate) and the specific
 * `tenant.inventory.*` permission on each request. Quantities travel as
 * exact decimal strings; stock only changes through movement endpoints.
 */

export const TENANT_INVENTORY_READ_PERMISSION = 'tenant.inventory.read';
export const TENANT_INVENTORY_PRODUCTS_MANAGE_PERMISSION = 'tenant.inventory.products.manage';
export const TENANT_INVENTORY_WAREHOUSES_MANAGE_PERMISSION = 'tenant.inventory.warehouses.manage';
export const TENANT_INVENTORY_MOVEMENTS_MANAGE_PERMISSION = 'tenant.inventory.movements.manage';

export interface InventoryCategory {
  id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryVariant {
  id: string;
  tenantId: string;
  productId: string;
  sku: string;
  barcode?: string;
  attributes: Record<string, string | number | boolean>;
  isDefault: boolean;
  isActive: boolean;
  minStock: string;
  referencePriceMinor?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryProduct {
  id: string;
  tenantId: string;
  categoryId?: string;
  name: string;
  description?: string;
  kind: 'physical' | 'service';
  unit: string;
  currency: string;
  isActive: boolean;
  variants: InventoryVariant[];
  createdAt: string;
  updatedAt: string;
}

export interface InventoryLocation {
  id: string;
  tenantId: string;
  warehouseId: string;
  name: string;
  code: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryWarehouse {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  address?: string;
  isActive: boolean;
  locations: InventoryLocation[];
  createdAt: string;
  updatedAt: string;
}

export interface InventoryBalance {
  id: string;
  tenantId: string;
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  warehouseId: string;
  warehouseName: string;
  locationId: string;
  locationName: string;
  quantity: string;
  updatedAt: string;
}

export interface InventoryMovementItem {
  id: string;
  variantId: string;
  sku: string;
  quantity: string;
  previousBalance?: string;
  sourceWarehouseId?: string;
  sourceLocationId?: string;
  destinationWarehouseId?: string;
  destinationLocationId?: string;
}

export interface InventoryMovement {
  id: string;
  tenantId: string;
  type: 'input' | 'output' | 'adjustment' | 'transfer' | 'reversal';
  actorId: string;
  reference?: string;
  reason?: string;
  reversesMovementId?: string;
  hasIdempotencyKey: boolean;
  items: InventoryMovementItem[];
  createdAt: string;
}

export interface InventoryAlert {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  totalQuantity: string;
  minStock: string;
  unit: string;
}

export interface InventoryDashboard {
  products: { total: number; active: number; physical: number; service: number };
  warehouses: { total: number; active: number };
  stockTotals: Array<{
    warehouseId: string;
    warehouseName: string;
    quantity: string;
    variantCount: number;
  }>;
  outOfStock: InventoryAlert[];
  lowStock: InventoryAlert[];
  recentMovements: InventoryMovement[];
}

export interface InventoryListMeta {
  nextCursor?: string;
  prevCursor?: string;
  hasNextPage: boolean;
  count: number;
  page: number;
  total: number;
}

export interface CreateInventoryProductInput {
  name: string;
  description?: string;
  categoryId?: string;
  kind?: 'physical' | 'service';
  unit?: string;
  currency: string;
  sku?: string;
  variants?: Array<{
    sku: string;
    barcode?: string;
    minStock?: string;
    referencePriceMinor?: number;
    isDefault?: boolean;
  }>;
}

export interface MovementItemInput {
  variantId: string;
  quantity?: string;
  delta?: string;
  warehouseId?: string;
  locationId?: string;
  fromWarehouseId?: string;
  fromLocationId?: string;
  toWarehouseId?: string;
  toLocationId?: string;
}

export interface CreateMovementInput {
  type: 'input' | 'output' | 'adjustment' | 'transfer';
  reference?: string;
  reason?: string;
  idempotencyKey?: string;
  items: MovementItemInput[];
}

export function isInventoryAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.inventory === true;
}

export function canReadInventory(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_INVENTORY_READ_PERMISSION);
}

export function canManageInventoryProducts(
  context: Pick<TenantWorkspaceContext, 'permissions'>,
): boolean {
  return context.permissions.includes(TENANT_INVENTORY_PRODUCTS_MANAGE_PERMISSION);
}

export function canManageInventoryWarehouses(
  context: Pick<TenantWorkspaceContext, 'permissions'>,
): boolean {
  return context.permissions.includes(TENANT_INVENTORY_WAREHOUSES_MANAGE_PERMISSION);
}

export function canRegisterInventoryMovements(
  context: Pick<TenantWorkspaceContext, 'permissions'>,
): boolean {
  return context.permissions.includes(TENANT_INVENTORY_MOVEMENTS_MANAGE_PERMISSION);
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

const BASE = '/tenant/inventory';

function pageSuffix(query: { page?: number; limit?: number; search?: string }): string {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  if (query.search) params.set('search', query.search);
  const suffix = params.toString();
  return suffix ? `?${suffix}` : '';
}

export async function getInventoryDashboard(
  tenantId: string,
  signal?: AbortSignal,
): Promise<InventoryDashboard> {
  return unwrap(
    await apiClient.get<InventoryDashboard>(`${BASE}/dashboard`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function listInventoryCategories(
  tenantId: string,
  query: { page?: number; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: InventoryCategory[] }> {
  return unwrap(
    await apiClient.get<{ items: InventoryCategory[] }>(`${BASE}/categories${pageSuffix(query)}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createInventoryCategory(
  tenantId: string,
  input: { name: string; slug?: string; description?: string },
): Promise<InventoryCategory> {
  return unwrap(
    await apiClient.post<InventoryCategory>(`${BASE}/categories`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function updateInventoryCategory(
  tenantId: string,
  id: string,
  input: { name?: string; description?: string | null; isActive?: boolean },
): Promise<InventoryCategory> {
  return unwrap(
    await apiClient.patch<InventoryCategory>(`${BASE}/categories/${id}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function listInventoryProducts(
  tenantId: string,
  query: { page?: number; limit?: number; search?: string; categoryId?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: InventoryProduct[] }> {
  const params = new URLSearchParams(pageSuffix(query));
  if (query.categoryId) params.set('categoryId', query.categoryId);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<{ items: InventoryProduct[] }>(`${BASE}/products${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createInventoryProduct(
  tenantId: string,
  input: CreateInventoryProductInput,
): Promise<InventoryProduct> {
  return unwrap(
    await apiClient.post<InventoryProduct>(`${BASE}/products`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function updateInventoryProduct(
  tenantId: string,
  id: string,
  input: {
    name?: string;
    description?: string | null;
    categoryId?: string | null;
    isActive?: boolean;
  },
): Promise<InventoryProduct> {
  return unwrap(
    await apiClient.patch<InventoryProduct>(`${BASE}/products/${id}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function addInventoryVariant(
  tenantId: string,
  productId: string,
  input: { sku: string; barcode?: string; minStock?: string; referencePriceMinor?: number },
): Promise<InventoryVariant> {
  return unwrap(
    await apiClient.post<InventoryVariant>(`${BASE}/products/${productId}/variants`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function listInventoryWarehouses(
  tenantId: string,
  query: { page?: number; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: InventoryWarehouse[] }> {
  return unwrap(
    await apiClient.get<{ items: InventoryWarehouse[] }>(`${BASE}/warehouses${pageSuffix(query)}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createInventoryWarehouse(
  tenantId: string,
  input: { name: string; code: string; address?: string },
): Promise<InventoryWarehouse> {
  return unwrap(
    await apiClient.post<InventoryWarehouse>(`${BASE}/warehouses`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function updateInventoryWarehouse(
  tenantId: string,
  id: string,
  input: { name?: string; code?: string; address?: string | null; isActive?: boolean },
): Promise<InventoryWarehouse> {
  return unwrap(
    await apiClient.patch<InventoryWarehouse>(`${BASE}/warehouses/${id}`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function createInventoryLocation(
  tenantId: string,
  warehouseId: string,
  input: { name: string; code: string },
): Promise<InventoryLocation> {
  return unwrap(
    await apiClient.post<InventoryLocation>(`${BASE}/warehouses/${warehouseId}/locations`, input, {
      headers: headers(tenantId),
    }),
  );
}

export async function listInventoryBalances(
  tenantId: string,
  query: { page?: number; limit?: number; search?: string; warehouseId?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: InventoryBalance[] }> {
  const params = new URLSearchParams(pageSuffix(query));
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<{ items: InventoryBalance[] }>(`${BASE}/balances${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function listInventoryMovements(
  tenantId: string,
  query: { page?: number; limit?: number; type?: string } = {},
  signal?: AbortSignal,
): Promise<{ items: InventoryMovement[] }> {
  const params = new URLSearchParams(pageSuffix(query));
  if (query.type) params.set('type', query.type);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<{ items: InventoryMovement[] }>(`${BASE}/movements${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createInventoryMovement(
  tenantId: string,
  input: CreateMovementInput,
): Promise<InventoryMovement> {
  const idempotencyKey = input.idempotencyKey ?? randomIdempotencyKey();
  return unwrap(
    await apiClient.post<InventoryMovement>(
      `${BASE}/movements`,
      { ...input, idempotencyKey },
      {
        headers: { ...headers(tenantId), 'Idempotency-Key': idempotencyKey },
      },
    ),
  );
}

export async function reverseInventoryMovement(
  tenantId: string,
  movementId: string,
  reason?: string,
): Promise<InventoryMovement> {
  const idempotencyKey = randomIdempotencyKey();
  return unwrap(
    await apiClient.post<InventoryMovement>(
      `${BASE}/movements/${movementId}/reverse`,
      { ...(reason ? { reason } : {}), idempotencyKey },
      { headers: { ...headers(tenantId), 'Idempotency-Key': idempotencyKey } },
    ),
  );
}

export function randomIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
