import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countUnreadTenantNotifications,
  isNotificationEventCurrent,
  listTenantNotifications,
  markAllTenantNotificationsRead,
  markTenantNotificationRead,
  shouldLoadTenantNotifications,
  tenantNotificationCacheKey,
} from '@/lib/shared/tenant-notifications-api';

const mockGet = vi.hoisted(() => vi.fn());
const mockPost = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/api-client', () => ({
  apiClient: { get: mockGet, post: mockPost },
}));

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

describe('tenant notification client', () => {
  it('forwards the selected workspace and never a recipient', async () => {
    mockGet.mockResolvedValue({
      ok: true,
      data: { data: [], meta: { nextCursor: null, hasNextPage: false } },
    });

    await listTenantNotifications('tenant-a', { limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/tenant/notifications?limit=10', {
      headers: { 'X-Tenant-ID': 'tenant-a' },
      signal: undefined,
    });
  });

  it('passes the AbortSignal through every operation', async () => {
    const controller = new AbortController();
    mockGet.mockResolvedValue({ ok: true, data: { data: { unread: 0 } } });
    mockPost.mockResolvedValue({ ok: true, data: { data: { updated: 0 } } });

    await countUnreadTenantNotifications('tenant-a', controller.signal);
    await markAllTenantNotificationsRead('tenant-a', controller.signal);

    expect(mockGet.mock.calls[0][1].signal).toBe(controller.signal);
    expect(mockPost.mock.calls[0][2].signal).toBe(controller.signal);
  });

  it('marks one notification inside the workspace path', async () => {
    mockPost.mockResolvedValue({
      ok: true,
      data: { data: { id: 'n-1', readAt: '2026-01-01T00:00:00.000Z' } },
    });

    const result = await markTenantNotificationRead('tenant-a', 'n-1');

    expect(mockPost.mock.calls[0][0]).toBe('/tenant/notifications/n-1/read');
    expect(result.id).toBe('n-1');
  });

  it('keys caches by workspace and recipient', () => {
    expect(tenantNotificationCacheKey('tenant-a', 'user-1')).not.toBe(
      tenantNotificationCacheKey('tenant-b', 'user-1'),
    );
  });

  it('requires both the capability and a ticket permission', () => {
    const capabilities = {
      crm: false,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      tickets: true,
      campaigns: false,
      templates: false,
      messagingRealtime: false,
      aiExecution: false,
      inventory: false,
      catalog: false,
    };
    expect(
      shouldLoadTenantNotifications({ permissions: ['tenant.tickets.read'], capabilities }),
    ).toBe(true);
    expect(
      shouldLoadTenantNotifications({ permissions: ['tenant.messaging.read'], capabilities }),
    ).toBe(false);
    expect(
      shouldLoadTenantNotifications({
        permissions: ['tenant.tickets.read'],
        capabilities: { ...capabilities, tickets: false },
      }),
    ).toBe(false);
  });

  it('discards late events without rewinding the feed', () => {
    const current = { occurredAt: '2026-01-01T10:00:00.000Z', id: 'b' };
    expect(
      isNotificationEventCurrent(current, { occurredAt: '2026-01-01T09:59:59.000Z', id: 'z' }),
    ).toBe(false);
    expect(
      isNotificationEventCurrent(current, { occurredAt: '2026-01-01T10:00:00.000Z', id: 'c' }),
    ).toBe(true);
    expect(
      isNotificationEventCurrent(current, { occurredAt: '2026-01-01T10:00:01.000Z', id: 'a' }),
    ).toBe(true);
    expect(isNotificationEventCurrent(undefined, current)).toBe(true);
  });
});
