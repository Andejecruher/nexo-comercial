import { Badge } from '@/components/ui/badge';
import type { TenantStatus } from '@/lib/platform/tenant-management-api';

const LABELS: Record<TenantStatus, string> = {
  pending: 'Pendiente',
  active: 'Activa',
  inactive: 'Inactiva',
  suspended: 'Suspendida',
};

const VARIANTS: Record<TenantStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  pending: 'secondary',
  active: 'default',
  inactive: 'outline',
  suspended: 'destructive',
};

export function TenantStatusBadge({ status }: { status: TenantStatus }) {
  return <Badge variant={VARIANTS[status]}>{LABELS[status]}</Badge>;
}

export const TENANT_STATUS_LABELS = LABELS;
