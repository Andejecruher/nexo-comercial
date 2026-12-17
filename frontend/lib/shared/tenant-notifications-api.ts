import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant-scoped ticket notification client (Phase 2.5F).
 *
 * The workspace id is forwarded as `X-Tenant-ID` (a context request, never an
 * authorization) and the recipient is always the authenticated user resolved
 * from the token. No function accepts a recipient or a tenant in a body: the
 * backend feed is per-recipient and per-tenant.
 *
 * This module is intentionally ticket-only. A notification store must be keyed
 * by workspace (see `tenantNotificationCacheKey`) so a dual user never mixes
 * companies in the UI cache.
 */

export interface TenantNotification {
  id: string;
  type: string;
  ticketId: string;
  conversationId: string | null;
  departmentSlug: string | null;
  priority: string | null;
  occurredAt: string;
  createdAt: string;
  readAt: string | null;
}

export interface TenantNotificationPage {
  data: TenantNotification[];
  meta: { nextCursor: string | null; hasNextPage: boolean };
}

export interface TenantNotificationListQuery {
  cursor?: string;
  limit?: number;
}

export function shouldLoadTenantNotifications(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  const capabilities = workspace.capabilities as TenantCapabilities;
  const canRead =
    workspace.permissions.includes('tenant.tickets.read') ||
    workspace.permissions.includes('tenant.tickets.manage');
  return capabilities.tickets === true && canRead;
}

/** Cache key: workspace + recipient. Never a global notification key. */
export function tenantNotificationCacheKey(tenantId: string, userId: string): string {
  return `tenant:${tenantId}:user:${userId}:ticket-notifications`;
}

/**
 * Discards a late realtime event: only a strictly newer (or equal timestamp,
 * greater id) event may replace the current cursor. This prevents an event
 * delivered out of order from rewinding a workspace feed.
 */
export function isNotificationEventCurrent(
  current: { occurredAt: string; id: string } | undefined,
  incoming: { occurredAt: string; id: string },
): boolean {
  if (!current) return true;
  const currentAt = Date.parse(current.occurredAt);
  const incomingAt = Date.parse(incoming.occurredAt);
  if (incomingAt !== currentAt) return incomingAt > currentAt;
  return incoming.id > current.id;
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

function queryString(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const suffix = params.toString();
  return suffix ? `?${suffix}` : '';
}

const BASE = '/tenant/notifications';

export async function listTenantNotifications(
  tenantId: string,
  query: TenantNotificationListQuery = {},
  signal?: AbortSignal,
): Promise<TenantNotificationPage> {
  return unwrap(
    await apiClient.get<TenantNotificationPage>(`${BASE}${queryString({ ...query })}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function countUnreadTenantNotifications(
  tenantId: string,
  signal?: AbortSignal,
): Promise<number> {
  const response = await apiClient.get<{ data: { unread: number } }>(`${BASE}/unread-count`, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response).data.unread;
}

export async function markTenantNotificationRead(
  tenantId: string,
  notificationId: string,
  signal?: AbortSignal,
): Promise<{ id: string; readAt: string }> {
  const response = await apiClient.post<{ data: { id: string; readAt: string } }>(
    `${BASE}/${encodeURIComponent(notificationId)}/read`,
    {},
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).data;
}

export async function markAllTenantNotificationsRead(
  tenantId: string,
  signal?: AbortSignal,
): Promise<number> {
  const response = await apiClient.post<{ data: { updated: number } }>(
    `${BASE}/read-all`,
    {},
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).data.updated;
}
