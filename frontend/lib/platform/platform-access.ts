/**
 * Platform administration access.
 *
 * Platform administration is a separate experience from a tenant workspace:
 * it is reserved for platform operators. Tenant Owners and tenant roles never
 * reach it, even when they hold a valid session. The backend enforces the same
 * boundary with `requireRole(['SUPER_ADMIN'])` on the tenant-management API;
 * this helper only decides what the UI renders.
 */
export const PLATFORM_ACCESS_ROLES = ['SUPER_ADMIN'] as const;

export function hasPlatformAccess(roles: readonly string[] | undefined): boolean {
  return (roles ?? []).some((role) => (PLATFORM_ACCESS_ROLES as readonly string[]).includes(role));
}
