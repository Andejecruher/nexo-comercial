import { z } from 'zod';
import { apiClient, ApiError, type ApiResponse } from '@/lib/shared/api-client';
import {
  tenantDetailSchema,
  type PlatformTenantDetail,
  type TenantStatus,
} from './tenant-management-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Platform administration API client (Phase 3).
 * Backend (`/platform/*`, SUPER_ADMIN) is the authorization boundary;
 * every response is zod-validated before it reaches the UI.
 */

function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.ok) throw new ApiError(response.status, response.message);
  return unwrapEnvelope<T>(response.data);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('La respuesta del servidor no es válida.');
  return result.data;
}

// ── General tenant update / branding (reuses /tenants) ──────────────────────

export async function updateTenantInfo(
  id: string,
  input: {
    name?: string;
    contactEmail?: string;
    contactPhone?: string | null;
    timezone?: string;
    currency?: string;
  },
): Promise<PlatformTenantDetail> {
  const response = await apiClient.patch<unknown>(`/tenants/${encodeURIComponent(id)}`, input);
  return parse(tenantDetailSchema, unwrap(response));
}

export async function updateTenantBranding(
  id: string,
  input: { primaryColor?: string; secondaryColor?: string },
): Promise<PlatformTenantDetail['branding'] & { updatedAt: string }> {
  const response = await apiClient.patch<unknown>(
    `/tenants/${encodeURIComponent(id)}/branding`,
    input,
  );
  return parse(
    z.object({
      primaryColor: z.string(),
      secondaryColor: z.string(),
      logoUrl: z.string().optional(),
      updatedAt: z.string(),
    }),
    unwrap(response),
  );
}

// ── Summary ───────────────────────────────────────────────────────────────────

export const platformSummarySchema = z.object({
  tenants: z.object({
    total: z.number(),
    pending: z.number(),
    active: z.number(),
    inactive: z.number(),
    suspended: z.number(),
  }),
  users: z.number(),
  activeMemberships: z.number(),
  capabilities: z.array(z.object({ capability: z.string(), enabledTenants: z.number() })),
  usageByUnit: z.array(
    z.object({
      unit: z.string(),
      consumed: z.string(),
      reserved: z.string(),
      uncertain: z.string(),
      overage: z.string(),
    }),
  ),
  incidents: z.object({ suspendedTenants: z.number(), pendingTenants: z.number() }),
  recentTenants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      status: z.string(),
      createdAt: z.string(),
    }),
  ),
  recentAudit: z.array(
    z
      .object({
        id: z.string(),
        action: z.string(),
        targetType: z.string(),
        targetId: z.string().nullable(),
        actorId: z.string().nullable(),
        createdAt: z.string(),
      })
      .passthrough(),
  ),
});
export type PlatformSummary = z.infer<typeof platformSummarySchema>;

export async function getPlatformSummary(signal?: AbortSignal): Promise<PlatformSummary> {
  const response = await apiClient.get<unknown>('/platform/summary', { signal });
  return parse(platformSummarySchema, unwrap(response));
}

// ── Users ─────────────────────────────────────────────────────────────────────

export const platformUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  memberships: z.array(
    z.object({
      id: z.string(),
      tenantId: z.string(),
      tenantSlug: z.string(),
      tenantName: z.string(),
      status: z.string(),
      roles: z.array(z.object({ slug: z.string(), name: z.string() })),
    }),
  ),
});
export type PlatformUser = z.infer<typeof platformUserSchema>;

export async function listPlatformUsers(params: {
  search?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}) {
  const query = new URLSearchParams();
  if (params.search) query.set('search', params.search);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const response = await apiClient.get<unknown>(`/platform/users?${query.toString()}`, {
    signal: params.signal,
  });
  return parse(
    z.object({ total: z.number(), users: z.array(platformUserSchema) }),
    unwrap(response),
  );
}

// ── Memberships ───────────────────────────────────────────────────────────────

export const membershipSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  userId: z.string(),
  status: z.string(),
  joinedAt: z.string().nullable(),
  createdAt: z.string(),
  isOwner: z.boolean(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    fullName: z.string().nullable(),
    isActive: z.boolean(),
    createdAt: z.string(),
  }),
  roles: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })),
  invitation: z.object({ status: z.string(), expiresAt: z.string() }).nullable(),
});
export type TenantMembershipRow = z.infer<typeof membershipSchema>;

export async function listMemberships(tenantId: string, signal?: AbortSignal) {
  const response = await apiClient.get<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships`,
    { signal },
  );
  return parse(
    z.object({ ownerId: z.string().nullable(), memberships: z.array(membershipSchema) }),
    unwrap(response),
  );
}

export async function inviteMember(
  tenantId: string,
  input: { email: string; fullName?: string; roleIds?: string[] },
): Promise<{
  membershipId: string;
  userId: string;
  userCreated: boolean;
  status: string;
  invitationStatus: string;
}> {
  const response = await apiClient.post<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships`,
    input,
  );
  return parse(
    z.object({
      membershipId: z.string(),
      userId: z.string(),
      userCreated: z.boolean(),
      status: z.string(),
      invitationStatus: z.string(),
    }),
    unwrap(response),
  );
}

export async function resendMemberInvitation(tenantId: string, membershipId: string) {
  const response = await apiClient.post<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships/${encodeURIComponent(membershipId)}/resend-invitation`,
    {},
  );
  return parse(
    z.object({ membershipId: z.string(), invitationStatus: z.string() }),
    unwrap(response),
  );
}

export async function setMembershipStatus(
  tenantId: string,
  membershipId: string,
  input: { status: 'active' | 'inactive' | 'suspended'; reason?: string },
) {
  const response = await apiClient.patch<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships/${encodeURIComponent(membershipId)}/status`,
    input,
  );
  return parse(z.object({ membershipId: z.string(), status: z.string() }), unwrap(response));
}

export async function assignMembershipRole(tenantId: string, membershipId: string, roleId: string) {
  const response = await apiClient.put<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships/${encodeURIComponent(membershipId)}/roles/${encodeURIComponent(roleId)}`,
    {},
  );
  return parse(
    z.object({ membershipId: z.string(), roleId: z.string(), assigned: z.boolean() }),
    unwrap(response),
  );
}

export async function removeMembershipRole(tenantId: string, membershipId: string, roleId: string) {
  const response = await apiClient.delete<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/memberships/${encodeURIComponent(membershipId)}/roles/${encodeURIComponent(roleId)}`,
  );
  return parse(
    z.object({ membershipId: z.string(), roleId: z.string(), assigned: z.boolean() }),
    unwrap(response),
  );
}

// ── Roles ─────────────────────────────────────────────────────────────────────

export const tenantRoleSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  isOwnerRole: z.boolean(),
  memberCount: z.number().optional(),
  permissions: z.array(z.string()).optional(),
});
export type TenantRoleRow = z.infer<typeof tenantRoleSchema>;

export async function listTenantRoles(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantRoleRow[]> {
  const response = await apiClient.get<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/roles`,
    { signal },
  );
  return parse(z.object({ roles: z.array(tenantRoleSchema) }), unwrap(response)).roles;
}

export async function createTenantRole(
  tenantId: string,
  input: { name: string; description?: string; permissionSlugs?: string[] },
) {
  const response = await apiClient.post<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/roles`,
    input,
  );
  return parse(tenantRoleSchema, unwrap(response));
}

export async function updateTenantRole(
  tenantId: string,
  roleId: string,
  input: { name?: string; description?: string | null; permissionSlugs?: string[] },
) {
  const response = await apiClient.patch<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/roles/${encodeURIComponent(roleId)}`,
    input,
  );
  return parse(tenantRoleSchema.passthrough(), unwrap(response));
}

export async function listTenantPermissions(signal?: AbortSignal) {
  const response = await apiClient.get<unknown>('/platform/tenant-permissions', { signal });
  return parse(
    z.object({
      permissions: z.array(
        z.object({
          id: z.string(),
          slug: z.string(),
          name: z.string(),
          module: z.string(),
          description: z.string().nullable(),
        }),
      ),
    }),
    unwrap(response),
  ).permissions;
}
export type TenantPermissionRow = Awaited<ReturnType<typeof listTenantPermissions>>[number];

// ── Budgets & usage ───────────────────────────────────────────────────────────

export const budgetPolicySchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  providerId: z.string().nullable(),
  operation: z.string(),
  unit: z.string(),
  periodKind: z.string(),
  limitAmount: z.string(),
  version: z.number(),
  effectiveFrom: z.string(),
  effectiveUntil: z.string().nullable(),
  status: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
});
export type BudgetPolicyRow = z.infer<typeof budgetPolicySchema>;

export async function listBudgetPolicies(
  tenantId: string,
  signal?: AbortSignal,
): Promise<BudgetPolicyRow[]> {
  const response = await apiClient.get<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/budget-policies`,
    { signal },
  );
  return parse(z.object({ policies: z.array(budgetPolicySchema) }), unwrap(response)).policies;
}

export async function createBudgetPolicy(
  tenantId: string,
  input: {
    providerId?: string | null;
    operation: string;
    unit: string;
    periodKind: 'daily' | 'monthly';
    limitAmount: string;
    status?: 'active' | 'disabled';
    effectiveFrom?: string;
    effectiveUntil?: string | null;
  },
) {
  const response = await apiClient.post<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/budget-policies`,
    input,
  );
  return parse(budgetPolicySchema, unwrap(response));
}

export async function disableBudgetPolicy(tenantId: string, policyId: string) {
  const response = await apiClient.post<unknown>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/budget-policies/${encodeURIComponent(policyId)}/disable`,
    {},
  );
  return parse(z.object({ id: z.string(), status: z.string() }), unwrap(response));
}

export async function getBudgetCatalogues(signal?: AbortSignal) {
  const response = await apiClient.get<unknown>('/platform/budget-catalogues', { signal });
  return parse(
    z.object({ operations: z.array(z.string()), units: z.array(z.string()) }),
    unwrap(response),
  );
}

export const usagePeriodSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  tenantSlug: z.string().nullable(),
  tenantName: z.string().nullable(),
  providerId: z.string(),
  operation: z.string(),
  unit: z.string(),
  periodStart: z.string(),
  periodEnd: z.string(),
  policyVersion: z.number(),
  limit: z.string(),
  reserved: z.string(),
  consumed: z.string(),
  uncertain: z.string(),
  overage: z.string(),
  available: z.string(),
  reservationCount: z.number(),
});
export type UsagePeriodRow = z.infer<typeof usagePeriodSchema>;

export async function listUsage(params: {
  tenantId?: string;
  operation?: string;
  unit?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}) {
  const query = new URLSearchParams();
  if (params.tenantId) query.set('tenantId', params.tenantId);
  if (params.operation) query.set('operation', params.operation);
  if (params.unit) query.set('unit', params.unit);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const response = await apiClient.get<unknown>(`/platform/usage?${query.toString()}`, {
    signal: params.signal,
  });
  return parse(
    z.object({ total: z.number(), periods: z.array(usagePeriodSchema) }),
    unwrap(response),
  );
}

// ── Provider credentials (metadata only) ──────────────────────────────────────

export const providerCredentialSchema = z.object({
  id: z.string(),
  ownerScope: z.string(),
  tenantId: z.string().nullable(),
  lineId: z.string().nullable(),
  providerId: z.string(),
  purpose: z.string(),
  credentialKind: z.string(),
  revision: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  latestVersion: z
    .object({
      version: z.number(),
      state: z.string(),
      activatedAt: z.string().nullable(),
      createdAt: z.string(),
    })
    .nullable(),
});
export type ProviderCredentialRow = z.infer<typeof providerCredentialSchema>;

export async function listProviderCredentials(params: {
  tenantId?: string;
  providerId?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}) {
  const query = new URLSearchParams();
  if (params.tenantId) query.set('tenantId', params.tenantId);
  if (params.providerId) query.set('providerId', params.providerId);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const response = await apiClient.get<unknown>(
    `/platform/provider-credentials?${query.toString()}`,
    { signal: params.signal },
  );
  return parse(
    z.object({ total: z.number(), credentials: z.array(providerCredentialSchema) }),
    unwrap(response),
  );
}

// ── Audit ─────────────────────────────────────────────────────────────────────

export const auditEntrySchema = z.object({
  id: z.string(),
  actorId: z.string().nullable(),
  actor: z
    .object({ id: z.string(), email: z.string(), fullName: z.string().nullable() })
    .nullable()
    .optional(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  correlationId: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditEntryRow = z.infer<typeof auditEntrySchema>;

export async function listAuditLogs(params: {
  tenantId?: string;
  actorId?: string;
  action?: string;
  targetType?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}) {
  const query = new URLSearchParams();
  if (params.tenantId) query.set('tenantId', params.tenantId);
  if (params.actorId) query.set('actorId', params.actorId);
  if (params.action) query.set('action', params.action);
  if (params.targetType) query.set('targetType', params.targetType);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const response = await apiClient.get<unknown>(`/platform/audit-logs?${query.toString()}`, {
    signal: params.signal,
  });
  return parse(
    z.object({ total: z.number(), entries: z.array(auditEntrySchema) }),
    unwrap(response),
  );
}

export type { TenantStatus };
