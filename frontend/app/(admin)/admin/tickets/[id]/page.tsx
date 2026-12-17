import { TenantTicketDetailView } from '@/components/workspace/tenant-ticket-detail-view';

interface TicketDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminTicketDetailPage({ params }: TicketDetailPageProps) {
  const { id } = await params;
  return (
    <div className="h-full">
      <TenantTicketDetailView ticketId={id} />
    </div>
  );
}
