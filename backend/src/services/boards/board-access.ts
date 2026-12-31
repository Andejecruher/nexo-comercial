import { AsyncLocalStorage } from 'node:async_hooks';
import type { Board, BoardItem, Prisma } from '@prisma/client';
import { requireTenantId } from '../../database/tenant-context';

export interface BoardActor {
  userId?: string;
  admin: boolean;
  roles: string[];
  groupIds: string[];
  groups?: { id: string; slug: string }[];
}
export const publicActor: BoardActor = { admin: false, roles: [], groupIds: [] };
export async function resolveBoardActor(
  db: Prisma.TransactionClient,
  userId: string,
): Promise<BoardActor> {
  const tenantId = requireTenantId();
  const [membership, assignments, platform] = await Promise.all([
    db.tenantMembership.findFirst({
      where: { tenantId, userId, status: 'active' },
      include: { role: true },
    }),
    db.userRole.findMany({ where: { tenantId, userId }, include: { role: true } }),
    db.platformUserRole.findFirst({
      where: { userId, role: { slug: 'super-admin', tenantId: null } },
    }),
  ]);
  const tenantRoles = membership
    ? [...(membership.role ? [membership.role] : []), ...assignments.map((a) => a.role)].filter(
        (r) => r.tenantId === tenantId || r.tenantId === null,
      )
    : [];
  const roles = [...new Set(tenantRoles.map((r) => r.slug))];
  return {
    userId,
    roles,
    groups: tenantRoles.map(({ id, slug }) => ({ id, slug })),
    admin: !!platform || !!membership?.isOwner || roles.includes('tenant-admin'),
    groupIds: [...new Set(tenantRoles.map((r) => r.id))],
  };
}
export function boardVisible(board: Board, actor: BoardActor): boolean {
  return (
    actor.admin ||
    board.visibility === 'public' ||
    (!!actor.userId &&
      (actor.userId === board.ownerUserId ||
        (board.visibility === 'shared' &&
          (board.sharedUserIds.includes(actor.userId) ||
            actor.roles.some((r) => board.sharedRoles.includes(r))))))
  );
}
export function rowVisible(board: Board, item: BoardItem, actor: BoardActor): boolean {
  return (
    !board.rowLevelSecurityEnabled ||
    actor.admin ||
    (!!actor.userId &&
      (item.ownerUserId === actor.userId ||
        item.scopeGroupIds.some((id) => actor.groupIds.includes(id))))
  );
}

const actorContext = new AsyncLocalStorage<{ tenantId: string; actor: BoardActor }>();
export const currentBoardActor = (): BoardActor => {
  const context = actorContext.getStore();
  return context?.tenantId === requireTenantId() ? context.actor : publicActor;
};
export const runWithBoardActor = <T>(actor: BoardActor, fn: () => T): T =>
  actorContext.run({ tenantId: requireTenantId(), actor }, fn);
