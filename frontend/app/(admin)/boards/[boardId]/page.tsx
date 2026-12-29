import { BoardDetail } from '@/components/boards/BoardDetail';
import { PermissionGate } from '@/components/shared/PermissionGate';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  return (
    <PermissionGate permission="tableros.view" fallback={<AccessDeniedState />}>
      <BoardDetail boardId={boardId} />
    </PermissionGate>
  );
}
