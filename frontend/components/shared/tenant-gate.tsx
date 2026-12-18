'use client';

import { TenantBrandingProvider } from '@/components/shared/tenant-branding-provider';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/shared/useAuth';
import { useTenant } from '@/hooks/shared/useTenant';
import { Building2, Loader2, LogOut, RefreshCw } from 'lucide-react';

function TenantScreen({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
        <Building2 className="mx-auto h-10 w-10 text-primary" />
        <h1 className="mt-4 text-lg font-semibold text-foreground">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{description}</p>
        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">{children}</div>
      </div>
    </div>
  );
}

/**
 * Waits for the tenant list before mounting tenant-dependent UI, applies the
 * active tenant branding and handles the recoverable failure states.
 */
export function TenantGate({ children }: { children: React.ReactNode }) {
  const { status, error, activeTenant, refreshTenants } = useTenant();
  const { user, logout } = useAuth();
  const isPlatformAdmin = user?.roles.includes('SUPER_ADMIN') ?? false;

  if (status === 'idle' || status === 'loading') {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <TenantScreen
        title="No pudimos cargar tus empresas"
        description={error ?? 'Revisá tu conexión e intentá nuevamente.'}
      >
        <Button onClick={() => void refreshTenants()}>
          <RefreshCw className="h-4 w-4" />
          Reintentar
        </Button>
        <Button variant="outline" onClick={() => void logout()}>
          <LogOut className="h-4 w-4" />
          Cerrar sesión
        </Button>
      </TenantScreen>
    );
  }

  if (status === 'empty') {
    if (!isPlatformAdmin) {
      return (
        <TenantScreen
          title="Sin empresa asignada"
          description="Tu cuenta todavía no está asociada a ninguna empresa activa. Pedile al administrador que te invite o revise tu membresía."
        >
          <Button variant="outline" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" />
            Cerrar sesión
          </Button>
        </TenantScreen>
      );
    }
    // Platform operators do not belong to a tenant: without a header the
    // backend runs platform routes in system mode.
    return <>{children}</>;
  }

  if (!activeTenant) return <>{children}</>;

  return (
    <TenantBrandingProvider
      primaryColor={activeTenant.branding.primaryColor}
      secondaryColor={activeTenant.branding.secondaryColor}
      applyToDocument
      className="contents"
    >
      {children}
    </TenantBrandingProvider>
  );
}

/**
 * Remounts the panel subtree when the tenant changes, discarding every
 * mount-time fetch and local state instead of showing the previous tenant's data.
 */
export function TenantScope({ children }: { children: React.ReactNode }) {
  const { activeTenant } = useTenant();
  return (
    <div key={activeTenant?.tenant.id ?? 'platform'} className="contents">
      {children}
    </div>
  );
}
