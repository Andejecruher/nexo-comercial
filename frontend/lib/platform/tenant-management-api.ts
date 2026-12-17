import { z } from 'zod';
import { apiClient, ApiError, type ApiResponse } from '@/lib/shared/api-client';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Platform tenant administration API client.
 *
 * The backend is the source of truth for platform authorization
 * (`requireRole(['SUPER_ADMIN'])`). Responses are validated before reaching
 * the UI so an unexpected contract fails visibly instead of rendering garbage.
 */

const tenantStatus = z.enum(['pending', 'active', 'inactive', 'suspended']);

const brandingSchema = z.object({
  primaryColor: z.string(),
  secondaryColor: z.string(),
  logoUrl: z.string().optional(),
});

const tenantBaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: tenantStatus,
  branding: brandingSchema,
  createdAt: z.string(),
});

export const tenantSummarySchema = tenantBaseSchema;
export const tenantDetailSchema = tenantBaseSchema.extend({
  contactEmail: z.string(),
  ownerId: z.string().optional(),
  contactPhone: z.string().optional(),
  timezone: z.string(),
  currency: z.string(),
  updatedAt: z.string(),
});

export const tenantListSchema = z.object({
  tenants: z.array(tenantSummarySchema),
  meta: z.object({
    count: z.number(),
    hasNextPage: z.boolean(),
    nextCursor: z.string().optional(),
  }),
});

export const tenantCapabilitySchema = z.object({
  capability: z.string(),
  enabled: z.boolean(),
  globallyAvailable: z.boolean(),
  effectivelyEnabled: z.boolean(),
  enabledAt: z.string().nullable(),
  enabledBy: z.string().nullable(),
  reason: z.string().nullable(),
});

export type TenantStatus = z.infer<typeof tenantStatus>;
export type PlatformTenantSummary = z.infer<typeof tenantSummarySchema>;
export type PlatformTenantDetail = z.infer<typeof tenantDetailSchema>;
export type TenantListMeta = z.infer<typeof tenantListSchema>['meta'];
export type TenantCapabilityRow = z.infer<typeof tenantCapabilitySchema>;

export const TENANT_STATUSES: readonly TenantStatus[] = [
  'pending',
  'active',
  'inactive',
  'suspended',
] as const;

function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.ok) throw new ApiError(response.status, response.message);
  return unwrapEnvelope<T>(response.data);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('La respuesta del servidor no es válida.');
  return result.data;
}

export interface ListTenantsParams {
  search?: string;
  status?: TenantStatus;
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}

export async function listTenants(
  params: ListTenantsParams = {},
): Promise<{ tenants: PlatformTenantSummary[]; meta: TenantListMeta }> {
  const query = new URLSearchParams();
  if (params.search) query.set('search', params.search);
  if (params.status) query.set('status', params.status);
  if (params.cursor) query.set('cursor', params.cursor);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  const response = await apiClient.get<unknown>(`/tenants${suffix}`, {
    signal: params.signal,
  });
  return parse(tenantListSchema, unwrap(response));
}

export async function getTenant(id: string, signal?: AbortSignal): Promise<PlatformTenantDetail> {
  const response = await apiClient.get<unknown>(`/tenants/${encodeURIComponent(id)}`, { signal });
  return parse(tenantDetailSchema, unwrap(response));
}

export async function listTenantCapabilities(
  id: string,
  signal?: AbortSignal,
): Promise<TenantCapabilityRow[]> {
  const response = await apiClient.get<unknown>(`/tenants/${encodeURIComponent(id)}/capabilities`, {
    signal,
  });
  const parsed = parse(
    z.object({ capabilities: z.array(tenantCapabilitySchema) }),
    unwrap(response),
  );
  return parsed.capabilities;
}

export async function setTenantCapability(
  id: string,
  capability: string,
  enabled: boolean,
  reason?: string,
): Promise<{ capability: string; enabled: boolean }> {
  const response = await apiClient.put<unknown>(
    `/tenants/${encodeURIComponent(id)}/capabilities/${encodeURIComponent(capability)}`,
    { enabled, ...(reason ? { reason } : {}) },
  );
  return parse(
    z.object({ capability: z.string(), enabled: z.boolean() }).passthrough(),
    unwrap(response),
  );
}

export async function updateTenantStatus(
  id: string,
  status: TenantStatus,
  reason?: string,
): Promise<PlatformTenantDetail> {
  const response = await apiClient.patch<unknown>(`/tenants/${encodeURIComponent(id)}/status`, {
    status,
    ...(reason ? { reason } : {}),
  });
  return parse(tenantDetailSchema, unwrap(response));
}
