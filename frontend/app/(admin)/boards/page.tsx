import { BoardsList } from '@/components/boards/BoardsList';
import { PermissionGate } from '@/components/shared/PermissionGate';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';

export default function BoardsPage() {
  return (
    <PermissionGate permission="tableros.view" fallback={<AccessDeniedState />}>
      <BoardsList />
    </PermissionGate>
  );
}
