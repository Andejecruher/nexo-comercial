'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/shared/useAuth';
import { hasPlatformAccess } from '@/lib/platform/platform-access';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';
import { Button } from '@/components/ui/button';

/**
 * Client-side gate for the platform administration experience. It complements
 * the backend authorization; it never substitutes it. Tenant members are shown
 * an explicit denial instead of being silently redirected into a foreign area.
 */
export function PlatformGuard({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push(`/login?redirectTo=${encodeURIComponent(pathname)}`);
    }
  }, [status, router, pathname]);

  if (status === 'loading' || status === 'refreshing') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Cargando" />
      </div>
    );
  }

  if (status === 'unauthenticated') return null;

  if (!hasPlatformAccess(user?.roles)) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-6">
        <AccessDeniedState
          title="Esta área es solo para operadores de plataforma"
          description="La administración central de Nexo Comercial no forma parte de tu espacio de trabajo. Si pertenecés a una empresa, continuá en el panel de tu empresa."
          action={
            <Button asChild variant="default">
              <Link href="/admin">Ir a mi espacio de trabajo</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return <>{children}</>;
}
