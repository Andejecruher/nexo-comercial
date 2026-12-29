import { Inventory } from '@/components/inventory/Inventory';
import { PermissionGate } from '@/components/shared/PermissionGate';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';

export default function InventoryPage() {
  return (
    <PermissionGate permission="inventario.view" fallback={<AccessDeniedState />}>
      <Inventory />
    </PermissionGate>
  );
}
