'use client';

/**
 * usePermissions — Nexo Comercial
 *
 * Hook RBAC. Expone los guards del usuario autenticado.
 * Consume los roles del user almacenado en auth-storage.
 */

import {
  createGuards,
  hasPermission,
  type Guards,
  type Permission,
} from '@/lib/shared/auth-guards';
import { authStorage } from '@/lib/shared/auth-storage';
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/hooks/shared/useAuth';
import { useOptionalTenant } from '@/hooks/shared/useTenant';

export interface UsePermissionsReturn {
  guards: Guards;
  can: (permission: Permission) => boolean;
  roles: string[];
  isPlatformAdmin: boolean;
}

export function usePermissions(): UsePermissionsReturn {
  const { user } = useAuth();
  const tenantPermissions = useOptionalTenant()?.activeTenant?.permissions;

  const roles = useMemo(() => {
    return user?.roles ?? authStorage.getUser()?.roles ?? [];
  }, [user]);

  const permissions = useMemo(
    () => tenantPermissions ?? user?.permissions ?? authStorage.getUser()?.permissions ?? [],
    [tenantPermissions, user],
  );

  const isPlatformAdmin = useMemo(
    () => user?.isPlatformAdmin ?? authStorage.getUser()?.isPlatformAdmin ?? false,
    [user],
  );

  const guards = useMemo(
    () => createGuards(roles, permissions, isPlatformAdmin),
    [roles, permissions, isPlatformAdmin],
  );

  const can = useCallback(
    (permission: Permission) => isPlatformAdmin || hasPermission(permissions, permission),
    [permissions, isPlatformAdmin],
  );

  return { guards, can, roles, isPlatformAdmin };
}

export { createGuards, hasPermission };
export type { Guards, Permission };
