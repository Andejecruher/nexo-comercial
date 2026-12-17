'use client';

/**
 * ProtectedRoute — Nexo Comercial
 *
 * Wrapper que verifica autenticación antes de renderizar children.
 * Si el usuario no está autenticado, redirige a /login preservando el path actual.
 *
 * Uso:
 *   <ProtectedRoute>
 *     <AdminLayout>...</AdminLayout>
 *   </ProtectedRoute>
 */

import { useAuth } from '@/hooks/shared/useAuth';
import { hasPanelAccess } from '@/lib/shared/panel-access';
import { listAuthorizedTenants } from '@/lib/shared/tenant-workspace-api';
import { Loader2 } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** Path al que redirigir si no hay sesión. Default: '/login' */
  redirectTo?: string;
  /**
   * When true (default) the route is panel-only: users without a panel role
   * must additionally be a member of at least one workspace (tenant Owners)
   * or they are sent to the onboarding welcome instead.
   */
  requirePanelRole?: boolean;
}

export function ProtectedRoute({
  children,
  redirectTo = '/login',
  requirePanelRole = true,
}: ProtectedRouteProps) {
  const { status, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const needsWorkspaceCheck =
    requirePanelRole &&
    status === 'authenticated' &&
    user !== undefined &&
    !hasPanelAccess(user.roles);
  const [workspaceAccess, setWorkspaceAccess] = useState<'unknown' | 'granted' | 'denied'>(
    'unknown',
  );

  useEffect(() => {
    if (!needsWorkspaceCheck) {
      setWorkspaceAccess('unknown');
      return;
    }
    let active = true;
    setWorkspaceAccess('unknown');
    listAuthorizedTenants()
      .then((tenants) => {
        if (active) setWorkspaceAccess(tenants.length > 0 ? 'granted' : 'denied');
      })
      .catch(() => {
        if (active) setWorkspaceAccess('denied');
      });
    return () => {
      active = false;
    };
  }, [needsWorkspaceCheck, user?.id]);

  const blockedWithoutWorkspace = needsWorkspaceCheck && workspaceAccess === 'denied';

  useEffect(() => {
    if (status === 'unauthenticated') {
      const dest = `${redirectTo}?redirectTo=${encodeURIComponent(pathname)}`;
      router.push(dest);
      return;
    }
    if (blockedWithoutWorkspace) {
      router.push('/onboarding/welcome');
    }
  }, [status, router, pathname, redirectTo, blockedWithoutWorkspace]);

  if (blockedWithoutWorkspace) {
    return null;
  }

  if (
    status === 'loading' ||
    status === 'refreshing' ||
    (needsWorkspaceCheck && workspaceAccess === 'unknown')
  ) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  if (status === 'unauthenticated') {
    // Renderizar vacío mientras se procesa el redirect
    return null;
  }

  return <>{children}</>;
}
