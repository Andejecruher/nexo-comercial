import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assignTenantConversation,
  canAttemptOutboundSend,
  canManageConversations,
  canReadMessaging,
  listTenantConversations,
  listTenantConversationMessages,
  markTenantConversationRead,
  releaseTenantConversation,
  shouldLoadMessaging,
  transferTenantConversation,
  updateTenantConversationStatus,
} from '@/lib/shared/tenant-messaging-api';
import type { TenantWorkspaceContext } from '@/lib/shared/tenant-workspace-api';

const mockGet = vi.hoisted(() => vi.fn());
const mockPost = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/api-client', () => ({
  apiClient: { get: mockGet, post: mockPost },
}));

const ALL_OFF = {
  crm: false,
  messagingRead: false,
  messagingInbound: false,
  messagingOutbound: false,
  messagingMedia: false,
  tickets: false,
  campaigns: false,
  templates: false,
  messagingRealtime: false,
  aiExecution: false,
  inventory: false,
  catalog: false,
} as const;

function workspace(partial: Partial<TenantWorkspaceContext>): TenantWorkspaceContext {
  return {
    requestId: 'r',
    actorType: 'user',
    userId: 'u',
    membershipId: 'm',
    membershipStatus: 'active',
    tenantId: 'tenant-a',
    tenantSlug: 'a',
    roles: [],
    permissions: [],
    operationalModulesEnabled: false,
    capabilities: { ...ALL_OFF },
    branding: { primaryColor: '#111111', secondaryColor: '#222222' },
    kind: 'tenant',
    tenantStatus: 'active',
    ...partial,
  };
}

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

describe('tenant messaging client', () => {
  it('forwards only the selected tenant header on list', async () => {
    mockGet.mockResolvedValue({ ok: true, data: { items: [] } });
    await listTenantConversations('tenant-a', { limit: 5, search: 'ana' });
    expect(mockGet).toHaveBeenCalledWith('/tenant/messaging/conversations?limit=5&search=ana', {
      headers: { 'X-Tenant-ID': 'tenant-a' },
      signal: undefined,
    });
  });

  it('passes the AbortSignal through reads and writes', async () => {
    const controller = new AbortController();
    mockGet.mockResolvedValue({ ok: true, data: { items: [] } });
    mockPost.mockResolvedValue({ ok: true, data: { success: true } });

    await listTenantConversationMessages('tenant-a', 'conv-1', { limit: 10 }, controller.signal);
    await markTenantConversationRead('tenant-a', 'conv-1', controller.signal);
    await updateTenantConversationStatus('tenant-a', 'conv-1', 'open', controller.signal);
    await assignTenantConversation('tenant-a', 'conv-1', { userId: 'user-2' }, controller.signal);
    await transferTenantConversation(
      'tenant-a',
      'conv-1',
      { departmentSlug: 'ventas' },
      controller.signal,
    );
    await releaseTenantConversation('tenant-a', 'conv-1', {}, controller.signal);

    for (const call of [...mockGet.mock.calls, ...mockPost.mock.calls]) {
      const opts = call[0].startsWith('/tenant/messaging/conversations/conv-1/messages')
        ? call[1]
        : call[2];
      expect(opts.signal).toBe(controller.signal);
      expect(opts.headers).toEqual({ 'X-Tenant-ID': 'tenant-a' });
    }
  });

  it('requires capability and permission independently', () => {
    const readOnly = workspace({ permissions: ['tenant.messaging.read'] });
    expect(canReadMessaging(readOnly)).toBe(true);
    expect(shouldLoadMessaging(readOnly)).toBe(false);
    expect(
      shouldLoadMessaging(
        workspace({
          permissions: ['tenant.messaging.read'],
          capabilities: { ...ALL_OFF, messagingRead: true },
        }),
      ),
    ).toBe(true);
    expect(
      shouldLoadMessaging(workspace({ capabilities: { ...ALL_OFF, messagingRead: true } })),
    ).toBe(false);
  });

  it('outbound hint requires permission and capability; manage is separate', () => {
    const sendPerm = workspace({ permissions: ['tenant.messaging.send'] });
    expect(canAttemptOutboundSend(sendPerm)).toBe(false);
    expect(
      canAttemptOutboundSend(
        workspace({
          permissions: ['tenant.messaging.send'],
          capabilities: { ...ALL_OFF, messagingOutbound: true },
        }),
      ),
    ).toBe(true);
    expect(canManageConversations(workspace({ permissions: ['tenant.messaging.read'] }))).toBe(
      false,
    );
    expect(
      canManageConversations(workspace({ permissions: ['tenant.conversations.manage'] })),
    ).toBe(true);
  });
});
