import { OrdersPage } from '@/components/orders/orders-page';
import { PermissionGate } from '@/components/shared/PermissionGate';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';

export default function Page() {
  return (
    <PermissionGate permission="pedidos.view" fallback={<AccessDeniedState />}>
      <OrdersPage />
    </PermissionGate>
  );
}
