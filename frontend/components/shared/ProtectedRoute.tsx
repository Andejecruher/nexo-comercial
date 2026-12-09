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
import { Loader2 } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** Path al que redirigir si no hay sesión. Default: '/login' */
  redirectTo?: string;
  /**
   * When true (default) the route is panel-only: authenticated users without a
   * panel role (tenant Owners) are sent to the onboarding welcome instead.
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
  const ownerWithoutPanelRole =
    requirePanelRole &&
    status === 'authenticated' &&
    user !== undefined &&
    !hasPanelAccess(user.roles);

  useEffect(() => {
    if (status === 'unauthenticated') {
      const dest = `${redirectTo}?redirectTo=${encodeURIComponent(pathname)}`;
      router.push(dest);
      return;
    }
    if (ownerWithoutPanelRole) {
      router.push('/onboarding/welcome');
    }
  }, [status, router, pathname, redirectTo, ownerWithoutPanelRole]);

  if (ownerWithoutPanelRole) {
    return null;
  }

  if (status === 'loading' || status === 'refreshing') {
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
