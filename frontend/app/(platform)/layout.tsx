import type { Metadata } from 'next';
import { PlatformGuard } from '@/components/platform/platform-guard';
import { PlatformLayout } from '@/components/platform/platform-layout';

export const metadata: Metadata = {
  title: 'Administración de plataforma',
  robots: { index: false, follow: false },
};

export default function PlatformRouteLayout({ children }: { children: React.ReactNode }) {
  return (
    <PlatformGuard>
      <PlatformLayout>{children}</PlatformLayout>
    </PlatformGuard>
  );
}
