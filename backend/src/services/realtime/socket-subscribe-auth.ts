import { z } from 'zod';
import { AuthorizationService } from '../authorization.service';
import type { PrismaService } from '../prisma.service';
import { hasAnyPermission } from '../../utils/authorization.util';
import {
  resolveTenantMemberAuthorization,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import {
  TENANT_CAPABILITY,
  type TenantCapabilityKey,
} from '../tenants/tenant-capability.catalog';

const ConversationIdSchema = z.string().uuid();

const VIEW_PERMISSIONS = ['conversaciones.view', 'tickets.view'] as const;

/** Minimal capability resolver: the real service or a test double. */
export interface TenantCapabilityResolver {
  isEnabledForTenant(tenantId: string, capability: TenantCapabilityKey): Promise<boolean>;
}

/**
 * Authorizes a realtime conversation subscription.
 *
 * Knowing a conversation id (or room name) is never authorization:
 * - tenant-owned conversations require an active membership, an active tenant
 *   and the tenant messaging read permission;
 * - historical conversations (tenant NULL) keep the explicit platform guard.
 */
export async function canSubscribeToConversation(
  prisma: PrismaService,
  userId: string,
  conversationId: string,
  capabilities?: TenantCapabilityResolver,
): Promise<boolean> {
  if (!ConversationIdSchema.safeParse(conversationId).success) {
    return false;
  }

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { id: true, tenantId: true },
  });
  if (!conversation) {
    return false;
  }

  if (conversation.tenantId) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: conversation.tenantId },
      select: { status: true },
    });
    if (tenant?.status !== 'active') return false;
    const authorization = await resolveTenantMemberAuthorization(
      prisma,
      conversation.tenantId,
      userId,
    );
    if (!authorization || authorization.status !== 'active' || !authorization.userActive) {
      return false;
    }
    // Realtime availability is a module capability, not a permission: an
    // active membership and tenant.messaging.read are not enough when it is
    // disabled. Missing resolver means disabled (fail closed).
    if (
      !capabilities ||
      !(await capabilities.isEnabledForTenant(
        conversation.tenantId,
        TENANT_CAPABILITY.messagingRealtime,
      ))
    ) {
      return false;
    }
    return authorization.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG);
  }

  const authorization = new AuthorizationService(prisma);
  const permissions = await authorization.getUserPermissionSlugs(userId);
  return hasAnyPermission(permissions, VIEW_PERMISSIONS);
}
