import { TenantCrmDetailView } from '@/components/workspace/tenant-crm-detail-view';

interface CitizenProfilePageProps {
  params: Promise<{ id: string }>;
}

export default async function CitizenProfilePage({ params }: CitizenProfilePageProps) {
  const { id } = await params;
  return (
    <div className="h-full">
      <TenantCrmDetailView contactId={id} />
    </div>
  );
}
