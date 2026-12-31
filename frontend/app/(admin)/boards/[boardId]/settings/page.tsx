import { BoardSettings } from '@/components/boards/BoardSettings';
import { PermissionGate } from '@/components/shared/PermissionGate';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';

export default async function BoardSettingsPage({
  params,
}: {
  params: Promise<{ boardId: string }>;
}) {
  const { boardId } = await params;
  return (
    <PermissionGate permission="tableros.view" fallback={<AccessDeniedState />}>
      <BoardSettings boardId={boardId} />
    </PermissionGate>
  );
}
