import { z } from 'zod';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { AuthorizationService } from '../authorization.service';
import type { PrismaService } from '../prisma.service';
import { hasAnyPermission } from '../../utils/authorization.util';

const ConversationIdSchema = z.string().uuid();

const VIEW_PERMISSIONS = ['conversaciones.view', 'tickets.view'] as const;

/**
 * Authorizes a socket subscription to a conversation.
 *
 * With a tenant id (the one resolved on the handshake) both the conversation
 * lookup and the permission query run inside that tenant context, so the
 * Prisma isolation extension rejects conversations of any other tenant.
 */
export async function canSubscribeToConversation(
  prisma: PrismaService,
  userId: string,
  conversationId: string,
  tenantId?: string,
): Promise<boolean> {
  if (!ConversationIdSchema.safeParse(conversationId).success) {
    return false;
  }

  const lookupConversation = () =>
    prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true },
    });

  const conversation = tenantId
    ? await runWithTenant(tenantId, lookupConversation)
    : await runAsSystem(lookupConversation, 'realtime:subscribe-conversation');
  if (!conversation) {
    return false;
  }

  const authorization = new AuthorizationService(prisma);
  const loadPermissions = () => authorization.getUserPermissionSlugs(userId);
  const permissions = tenantId
    ? await runWithTenant(tenantId, loadPermissions)
    : await runAsSystem(loadPermissions, 'realtime:subscribe-permissions');
  return hasAnyPermission(permissions, VIEW_PERMISSIONS);
}
