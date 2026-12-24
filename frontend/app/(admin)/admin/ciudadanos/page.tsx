import { CitizensView } from '@/components/ciudadanos/citizens-view';
import { CONTACTS_PAGE_COPY } from '@/lib/shared/citizen-page-copy';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: { absolute: CONTACTS_PAGE_COPY.title },
  description: CONTACTS_PAGE_COPY.subtitle,
};

export default function AdminCiudadanosPage() {
  return (
    <div className="h-full">
      <CitizensView />
    </div>
  );
}
