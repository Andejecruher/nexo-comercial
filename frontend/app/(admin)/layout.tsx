import { TenantWorkspaceProvider } from '@/components/shared/tenant-workspace-provider';
import { TenantWorkspaceSwitcher } from '@/components/shared/tenant-workspace-switcher';
import { AdminLayout } from '@/components/shared/admin-layout';
import { ProtectedRoute } from '@/components/shared/ProtectedRoute';
import { RealtimeNotificationsLayer } from '@/components/shared/providers/realtime-notifications-layer';
import { RealtimeProvider } from '@/components/shared/providers/realtime-provider';
import { createPageMetadata } from '@/lib/shared/seo';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  ...createPageMetadata({
    title: 'Panel administrativo',
    description: 'Panel interno de Nexo Comercial.',
    path: '/admin',
    openGraphTitle: 'Nexo Comercial — Panel',
  }),
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default function AdminLayoutWrapper({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <TenantWorkspaceProvider>
        <RealtimeProvider>
          <div className="mx-auto w-full max-w-7xl px-4 pt-3">
            <TenantWorkspaceSwitcher />
          </div>
          <AdminLayout>{children}</AdminLayout>
          <RealtimeNotificationsLayer />
        </RealtimeProvider>
      </TenantWorkspaceProvider>
    </ProtectedRoute>
  );
}
