import type { StoredUser } from '@/lib/shared/auth-storage';

/**
 * Roles that grant access to the operational panel. Mirrors the backend
 * `PANEL_ACCESS_ROLES`; tenant Owners authenticate with the same JWT but have
 * no panel roles, so they must never reach `/admin`.
 */
export const PANEL_ACCESS_ROLES = [
  'SUPER_ADMIN',
  'TENANT_ADMIN',
  'COORDINADOR',
  'CAPTURISTA',
  'OPERADOR_CHAT',
  'LIDER',
] as const;

export function hasPanelAccess(
  roles: readonly string[] | undefined,
  isPlatformAdmin?: boolean,
): boolean {
  if (isPlatformAdmin === true) return true;
  return (roles ?? []).some((role) => (PANEL_ACCESS_ROLES as readonly string[]).includes(role));
}

export function isOwnerAccount(user: Pick<StoredUser, 'roles'> | undefined): boolean {
  return user !== undefined && !hasPanelAccess(user.roles);
}
