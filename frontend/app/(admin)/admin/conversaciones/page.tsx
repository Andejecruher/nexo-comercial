import { TenantConversationsView } from '@/components/workspace/tenant-conversations-view';
import { Suspense } from 'react';

export default function AdminInboxPage() {
  return (
    <div className="h-full min-h-0 min-w-0 overflow-hidden">
      <Suspense fallback={<div className="h-full bg-background" />}>
        <TenantConversationsView />
      </Suspense>
    </div>
  );
}
