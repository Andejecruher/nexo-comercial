import { BoardDetail } from '@/components/boards/BoardDetail';
export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  return <BoardDetail boardId={boardId} />;
}
