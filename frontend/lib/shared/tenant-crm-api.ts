import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';

/**
 * Tenant CRM HTTP client (Phase 2.3.2).
 *
 * The backend is the only authorization source. This module only forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never an
 * authorization) and offers UI helpers. Every call still revalidates the
 * membership, the tenant status, the `crm` capability and the CRM permission
 * server-side, so a stale client can never read or write another tenant.
 */

export const TENANT_CRM_READ_PERMISSION = 'tenant.crm.read';
export const TENANT_CRM_WRITE_PERMISSION = 'tenant.crm.write';

export interface TenantCrmContact {
  id: string;
  phone?: string;
  name?: string;
  lastName?: string;
  email?: string;
  sourceChannel: string;
  leadStatus: string;
  consentGiven: boolean;
  neighborhood?: string;
  neighborhoodId?: string;
  interests: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TenantCrmTag {
  id: string;
  name: string;
  description?: string;
  color?: string;
  createdAt: string;
}

export interface TenantCrmDepartment {
  id: string;
  slug: string;
  name: string;
  description?: string;
  isActive: boolean;
  keywords: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TenantCrmMeta {
  nextCursor?: string;
  hasNextPage: boolean;
  count: number;
}

export interface TenantCrmContactList {
  citizens: TenantCrmContact[];
  meta: TenantCrmMeta;
}

export interface TenantCrmTagList {
  items: TenantCrmTag[];
  meta: TenantCrmMeta;
}

export interface TenantCrmDepartmentList {
  items: TenantCrmDepartment[];
  meta: TenantCrmMeta;
}

export interface TenantCrmNeighborhood {
  id: string;
  name: string;
  postalCode?: string;
  municipality?: string;
}

/** Module availability is not authorization: both checks are still required. */
export function isCrmAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.crm === true;
}

export function canReadCrm(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CRM_READ_PERMISSION);
}

export function canWriteCrm(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CRM_WRITE_PERMISSION);
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return response.data;
}

const BASE = '/tenant/crm';

export async function listCrmContacts(
  tenantId: string,
  query: { cursor?: string; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<TenantCrmContactList> {
  const params = new URLSearchParams();
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search) params.set('search', query.search);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<TenantCrmContactList>(`${BASE}/contacts${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createCrmContact(
  tenantId: string,
  input: { phone: string; name?: string; lastName?: string; email?: string },
  signal?: AbortSignal,
): Promise<TenantCrmContact> {
  const response = await apiClient.post<{ citizen: TenantCrmContact }>(`${BASE}/contacts`, input, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response).citizen;
}

export async function listCrmTags(
  tenantId: string,
  query: { cursor?: string; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<TenantCrmTagList> {
  const params = new URLSearchParams();
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search) params.set('search', query.search);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<TenantCrmTagList>(`${BASE}/tags${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function createCrmTag(
  tenantId: string,
  input: { name: string; description?: string; color?: string },
  signal?: AbortSignal,
): Promise<TenantCrmTag> {
  const response = await apiClient.post<{ tag: TenantCrmTag }>(`${BASE}/tags`, input, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response).tag;
}

export async function listCrmDepartments(
  tenantId: string,
  query: { cursor?: string; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<TenantCrmDepartmentList> {
  const params = new URLSearchParams();
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search) params.set('search', query.search);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<TenantCrmDepartmentList>(`${BASE}/departments${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

/** Shared geographic catalog: read-only from a tenant workspace. */
export async function listCrmNeighborhoods(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantCrmNeighborhood[]> {
  const response = await apiClient.get<{ items: TenantCrmNeighborhood[] }>(
    `${BASE}/neighborhoods`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).items;
}
