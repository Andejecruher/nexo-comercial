import { AdminLayout } from '@/components/shared/admin-layout';
import { BoardsNavigationSection } from '@/components/boards/BoardsNavigationSection';
import { ProtectedRoute } from '@/components/shared/ProtectedRoute';
import { RealtimeNotificationsLayer } from '@/components/shared/providers/realtime-notifications-layer';
import { RealtimeProvider } from '@/components/shared/providers/realtime-provider';
import { TenantGate, TenantScope } from '@/components/shared/tenant-gate';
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
      <TenantGate>
        <RealtimeProvider>
          <TenantScope>
            <AdminLayout navigationExtension={<BoardsNavigationSection />}>{children}</AdminLayout>
          </TenantScope>
          <RealtimeNotificationsLayer />
        </RealtimeProvider>
      </TenantGate>
    </ProtectedRoute>
  );
}
