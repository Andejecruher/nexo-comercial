import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { canSubscribeToConversation } from '../../../services/realtime/socket-subscribe-auth';

jest.mock('../../../services/authorization.service', () => ({
  AuthorizationService: jest.fn().mockImplementation(() => ({
    getUserPermissionSlugs: jest.fn(),
  })),
}));

import { AuthorizationService } from '../../../services/authorization.service';

describe('canSubscribeToConversation', () => {
  const conversationFindUnique = jest.fn<() => Promise<{ id: string; tenantId?: string | null } | null>>();
  const tenantFindUnique = jest.fn<() => Promise<{ status: string } | null>>();
  const membershipFindUnique = jest.fn<() => Promise<unknown>>();
  const prisma = {
    conversation: { findUnique: conversationFindUnique },
    tenant: { findUnique: tenantFindUnique },
    tenantMembership: { findUnique: membershipFindUnique },
  } as never;
  const capabilities = {
    isEnabledForTenant: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    conversationFindUnique.mockResolvedValue({ id: '550e8400-e29b-41d4-a716-446655440001' });
    (AuthorizationService as unknown as jest.Mock).mockImplementation(() => ({
      getUserPermissionSlugs: jest.fn<() => Promise<string[]>>().mockResolvedValue(['conversaciones.view']),
    }));
  });

  it('rejects a non-uuid conversation id', async () => {
    await expect(canSubscribeToConversation(prisma, 'user-1', 'not-a-uuid')).resolves.toBe(false);
    expect(conversationFindUnique).not.toHaveBeenCalled();
  });

  it('rejects when the conversation does not exist', async () => {
    conversationFindUnique.mockResolvedValueOnce(null);
    await expect(
      canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
    ).resolves.toBe(false);
  });

  it('allows an admin with conversaciones.view', async () => {
    await expect(
      canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
    ).resolves.toBe(true);
  });

  it('rejects when the user lacks view permissions', async () => {
    (AuthorizationService as unknown as jest.Mock).mockImplementation(() => ({
      getUserPermissionSlugs: jest.fn<() => Promise<string[]>>().mockResolvedValue(['citizens.view']),
    }));
    await expect(
      canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
    ).resolves.toBe(false);
  });

  describe('tenant-owned conversations', () => {
    const tenantId = '550e8400-e29b-41d4-a716-4466554400aa';
    beforeEach(() => {
      conversationFindUnique.mockResolvedValue({
        id: '550e8400-e29b-41d4-a716-446655440001',
        tenantId,
      });
      tenantFindUnique.mockResolvedValue({ status: 'active' });
    });

    function membership(slugs: string[]) {
      membershipFindUnique.mockResolvedValue({
        id: 'membership-1',
        status: 'active',
        user: { isActive: true },
        tenantRoles: [
          { tenantRole: { permissions: slugs.map((slug) => ({ permission: { slug } })) } },
        ],
      });
    }

    it('rejects a user without membership even with global panel permissions', async () => {
      membershipFindUnique.mockResolvedValue(null);
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
      ).resolves.toBe(false);
    });

    it('rejects a suspended membership', async () => {
      membershipFindUnique.mockResolvedValue({
        id: 'membership-1',
        status: 'suspended',
        user: { isActive: true },
        tenantRoles: [
          {
            tenantRole: {
              permissions: [{ permission: { slug: 'tenant.messaging.read' } }],
            },
          },
        ],
      });
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
      ).resolves.toBe(false);
    });

    it('rejects when the tenant is suspended', async () => {
      membership(['tenant.messaging.read']);
      tenantFindUnique.mockResolvedValue({ status: 'suspended' });
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
      ).resolves.toBe(false);
    });

    it('allows an active member with tenant.messaging.read', async () => {
      membership(['tenant.messaging.read']);
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
      ).resolves.toBe(true);
    });

    it('rejects a member without tenant.messaging.read', async () => {
      membership(['tenant.workspace.read']);
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', capabilities),
      ).resolves.toBe(false);
    });

    it('rejects an authorized member when the realtime capability is disabled', async () => {
      membership(['tenant.messaging.read']);
      const disabled = {
        isEnabledForTenant: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      };
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001', disabled),
      ).resolves.toBe(false);
      expect(disabled.isEnabledForTenant).toHaveBeenCalledWith(tenantId, 'messaging_realtime');
    });

    it('fails closed when no capability resolver is provided', async () => {
      membership(['tenant.messaging.read']);
      await expect(
        canSubscribeToConversation(prisma, 'user-1', '550e8400-e29b-41d4-a716-446655440001'),
      ).resolves.toBe(false);
    });
  });
});
