import { apiClient } from './api-client';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant workspace context (frontend).
 *
 * The backend is the only source of truth: the selected tenant is always
 * revalidated through `TenantContext` before private data is shown. A stored
 * preference is a UI hint, never authorization.
 */

export interface TenantCapabilities {
  crm: boolean;
  tickets: boolean;
  campaigns: boolean;
  templates: boolean;
  messagingRead: boolean;
  messagingInbound: boolean;
  messagingOutbound: boolean;
  messagingMedia: boolean;
  messagingRealtime: boolean;
  aiExecution: boolean;
  inventory: boolean;
  catalog: boolean;
}

export interface TenantBranding {
  primaryColor: string;
  secondaryColor: string;
  logoUrl?: string;
}

export interface TenantContextRole {
  id: string;
  name: string;
  slug: string;
}

export interface TenantWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  status: 'pending' | 'active' | 'inactive' | 'suspended';
  membershipId: string;
  membershipStatus: 'pending' | 'active' | 'inactive' | 'suspended';
  roles: TenantContextRole[];
  permissions: string[];
  selectable: boolean;
  operationalModulesEnabled: false;
  capabilities: TenantCapabilities;
  branding: TenantBranding;
}

export interface TenantWorkspaceContext {
  requestId: string;
  actorType: 'user';
  userId: string;
  membershipId: string;
  membershipStatus: 'active';
  tenantId: string;
  tenantSlug: string;
  roles: TenantContextRole[];
  permissions: string[];
  operationalModulesEnabled: false;
  capabilities: TenantCapabilities;
  branding: TenantBranding;
  kind: 'onboarding' | 'tenant';
  tenantStatus: 'pending' | 'active';
}

export const DISABLED_CAPABILITIES: Readonly<TenantCapabilities> = Object.freeze({
  crm: false,
  tickets: false,
  campaigns: false,
  templates: false,
  messagingRead: false,
  messagingInbound: false,
  messagingOutbound: false,
  messagingMedia: false,
  messagingRealtime: false,
  aiExecution: false,
  inventory: false,
  catalog: false,
});

export const DEFAULT_BRANDING: Readonly<TenantBranding> = Object.freeze({
  primaryColor: '#2563EB',
  secondaryColor: '#0F172A',
});

export function disabledCapabilities(): TenantCapabilities {
  return { ...DISABLED_CAPABILITIES };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

/** Tenants the authenticated identity is a member of (authorized by the API). */
export async function listAuthorizedTenants(
  signal?: AbortSignal,
): Promise<TenantWorkspaceSummary[]> {
  const response = await apiClient.get<{ tenants: TenantWorkspaceSummary[] }>('/auth/tenants', {
    signal,
  });
  return unwrap(response).tenants;
}

/** Resolves (and authorizes) a tenant context for the authenticated identity. */
export async function selectTenantContext(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantWorkspaceContext> {
  const response = await apiClient.post<TenantWorkspaceContext>(
    '/auth/tenant/select',
    { tenantId },
    { signal, headers: { 'X-Tenant-ID': tenantId } },
  );
  return unwrap(response);
}

/** Re-reads the context through the tenant middleware (defense in depth). */
export async function revalidateTenantContext(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantWorkspaceContext> {
  const response = await apiClient.get<TenantWorkspaceContext>('/auth/tenant/context', {
    signal,
    headers: { 'X-Tenant-ID': tenantId },
  });
  return unwrap(response);
}
