import { TenantCampaignsView } from '@/components/workspace/tenant-campaigns-view';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await params;
  return <TenantCampaignsView />;
}
