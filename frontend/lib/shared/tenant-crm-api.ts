import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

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
  return unwrapEnvelope<T>(response.data);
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

export interface TenantCrmContactInput {
  phone?: string;
  name?: string | null;
  lastName?: string | null;
  email?: string | null;
  neighborhoodId?: string;
  interests?: string[];
  consentGiven?: boolean;
}

export async function getCrmContact(
  tenantId: string,
  contactId: string,
  signal?: AbortSignal,
): Promise<TenantCrmContact> {
  const response = await apiClient.get<{ citizen: TenantCrmContact }>(
    `${BASE}/contacts/${encodeURIComponent(contactId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).citizen;
}

export async function updateCrmContact(
  tenantId: string,
  contactId: string,
  input: TenantCrmContactInput,
  signal?: AbortSignal,
): Promise<TenantCrmContact> {
  const response = await apiClient.patch<{ citizen: TenantCrmContact }>(
    `${BASE}/contacts/${encodeURIComponent(contactId)}`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).citizen;
}

/**
 * Contact deletion is intentionally NOT exposed: the backend blocks it with
 * 409 CRM_DELETE_BLOCKED_DEPENDENCY until dependent modules are isolated.
 */
export const CRM_DELETE_BLOCKED_REASON =
  'La eliminación de contactos está bloqueada por el servidor hasta aislar los módulos dependientes.';

export async function assignCrmTag(
  tenantId: string,
  contactId: string,
  tagId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/contacts/${encodeURIComponent(contactId)}/tags/${encodeURIComponent(tagId)}`,
    undefined,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function removeCrmTag(
  tenantId: string,
  contactId: string,
  tagId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.delete<unknown>(
    `${BASE}/contacts/${encodeURIComponent(contactId)}/tags/${encodeURIComponent(tagId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function bulkCrmTags(
  tenantId: string,
  input: { citizenIds: string[]; tagIds: string[]; operation: 'assign' | 'remove' },
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(`${BASE}/contacts/bulk-tags`, input, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response);
}

export async function updateCrmTag(
  tenantId: string,
  tagId: string,
  input: { name?: string; description?: string; color?: string },
  signal?: AbortSignal,
): Promise<TenantCrmTag> {
  const response = await apiClient.patch<{ tag: TenantCrmTag }>(
    `${BASE}/tags/${encodeURIComponent(tagId)}`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).tag;
}

export async function deleteCrmTag(
  tenantId: string,
  tagId: string,
  signal?: AbortSignal,
): Promise<TenantCrmTag> {
  const response = await apiClient.delete<{ tag: TenantCrmTag }>(
    `${BASE}/tags/${encodeURIComponent(tagId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).tag;
}

export interface TenantCrmDepartmentInput {
  slug: string;
  name: string;
  description?: string;
  isActive?: boolean;
  keywords?: string[];
  schedule?: unknown;
  scheduleExceptions?: unknown;
}

export async function getCrmDepartment(
  tenantId: string,
  departmentId: string,
  signal?: AbortSignal,
): Promise<TenantCrmDepartment> {
  const response = await apiClient.get<{ department: TenantCrmDepartment }>(
    `${BASE}/departments/${encodeURIComponent(departmentId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).department;
}

export async function createCrmDepartment(
  tenantId: string,
  input: TenantCrmDepartmentInput,
  signal?: AbortSignal,
): Promise<TenantCrmDepartment> {
  const response = await apiClient.post<{ department: TenantCrmDepartment }>(
    `${BASE}/departments`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).department;
}

export async function updateCrmDepartment(
  tenantId: string,
  departmentId: string,
  input: Partial<Omit<TenantCrmDepartmentInput, 'slug'>>,
  signal?: AbortSignal,
): Promise<TenantCrmDepartment> {
  const response = await apiClient.patch<{ department: TenantCrmDepartment }>(
    `${BASE}/departments/${encodeURIComponent(departmentId)}`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).department;
}

export async function deactivateCrmDepartment(
  tenantId: string,
  departmentId: string,
  signal?: AbortSignal,
): Promise<TenantCrmDepartment> {
  const response = await apiClient.post<{ department: TenantCrmDepartment }>(
    `${BASE}/departments/${encodeURIComponent(departmentId)}/deactivate`,
    undefined,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).department;
}

export async function getCrmDepartmentAvailability(
  tenantId: string,
  slug: string,
  at: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const params = new URLSearchParams({ slug, at });
  const response = await apiClient.get<unknown>(
    `${BASE}/departments/availability?${params.toString()}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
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
