import { CitizenProfilePageView } from '@/components/ciudadanos/citizen-profile-page-view';
import { CONTACT_PROFILE_PAGE_COPY } from '@/lib/shared/citizen-page-copy';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: { absolute: CONTACT_PROFILE_PAGE_COPY.title },
  description: CONTACT_PROFILE_PAGE_COPY.subtitle,
};

interface CitizenProfilePageProps {
  params: Promise<{ id: string }>;
}

export default async function CitizenProfilePage({ params }: CitizenProfilePageProps) {
  const { id } = await params;

  return (
    <div className="h-full">
      <CitizenProfilePageView citizenId={id} />
    </div>
  );
}
