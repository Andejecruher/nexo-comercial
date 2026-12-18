import type { TenantMembership } from '@/lib/shared/tenant-api';

/**
 * Selection rules for the active workspace: keep the last saved tenant while
 * it is still valid; otherwise prefer an active tenant and finally the first
 * membership returned by the backend.
 */
export function pickActiveTenant(
  tenants: TenantMembership[],
  savedTenantId: string | undefined,
): TenantMembership | undefined {
  if (tenants.length === 0) return undefined;
  const saved = savedTenantId
    ? tenants.find((membership) => membership.tenant.id === savedTenantId)
    : undefined;
  if (saved) return saved;
  return tenants.find((membership) => membership.tenant.status === 'active') ?? tenants[0];
}
