import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant messaging HTTP client (Phase 2.9F).
 *
 * The backend is the only authorization source. This module only forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never an
 * authorization) and offers UI helpers. Every call still revalidates the
 * membership, tenant status, the messaging capability and the messaging
 * permission server-side, so a stale client can never read or write another
 * tenant. Outbound sends additionally pass the server-owned outbound gate,
 * which is disabled by default: a 403 here is a legitimate blocked state, not
 * a client error to hide.
 */

export const TENANT_MESSAGING_READ_PERMISSION = 'tenant.messaging.read';
export const TENANT_MESSAGING_SEND_PERMISSION = 'tenant.messaging.send';
export const TENANT_CONVERSATIONS_MANAGE_PERMISSION = 'tenant.conversations.manage';

export interface TenantConversationCitizen {
  id: string;
  name?: string | null;
  phone?: string | null;
  lastName?: string | null;
}

export interface TenantConversation {
  id: string;
  citizenId: string;
  citizen?: TenantConversationCitizen | null;
  status: string;
  channel: string;
  assignedDept?: string | null;
  assignedUserId?: string | null;
  flowState?: string | null;
  attendanceMode?: string | null;
  communicationLineId?: string | null;
  departmentSlug?: string | null;
  createdAt: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

export interface TenantConversationList {
  items: TenantConversation[];
  nextCursor?: string | null;
  hasNextPage?: boolean;
}

export interface TenantConversationMessage {
  id: string;
  body: string;
  direction: 'inbound' | 'outbound' | string;
  messageType?: string;
  createdAt: string;
  sendByUserId?: string | null;
  sender?: { id: string; fullName?: string | null; email?: string } | null;
  meta?: Record<string, unknown>;
}

export interface TenantConversationMessageList {
  items: TenantConversationMessage[];
  hasNextPage?: boolean;
}

export function isMessagingReadable(capabilities: TenantCapabilities): boolean {
  return capabilities.messagingRead === true;
}

export function canReadMessaging(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION);
}

export function canManageConversations(
  context: Pick<TenantWorkspaceContext, 'permissions'>,
): boolean {
  return context.permissions.includes(TENANT_CONVERSATIONS_MANAGE_PERMISSION);
}

export function canSendMessaging(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION);
}

/** UI hint only: the server-owned outbound gate still decides operationally. */
export function canAttemptOutboundSend(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return workspace.capabilities.messagingOutbound === true && canSendMessaging(workspace);
}

export function shouldLoadMessaging(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return isMessagingReadable(workspace.capabilities) && canReadMessaging(workspace);
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

const BASE = '/tenant/messaging';

export async function listTenantConversations(
  tenantId: string,
  query: {
    limit?: number;
    cursor?: string;
    search?: string;
    inboxStatus?: 'active' | 'inactive';
    communicationLineId?: string;
  } = {},
  signal?: AbortSignal,
): Promise<TenantConversationList> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.search) params.set('search', query.search);
  if (query.inboxStatus) params.set('inboxStatus', query.inboxStatus);
  if (query.communicationLineId) params.set('communicationLineId', query.communicationLineId);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<TenantConversationList>(`${BASE}/conversations${suffix}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function getTenantConversation(
  tenantId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<TenantConversation> {
  const response = await apiClient.get<{ conversation: TenantConversation }>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).conversation;
}

export async function listTenantConversationMessages(
  tenantId: string,
  conversationId: string,
  query: { limit?: number; cursor?: string } = {},
  signal?: AbortSignal,
): Promise<TenantConversationMessageList> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return unwrap(
    await apiClient.get<TenantConversationMessageList>(
      `${BASE}/conversations/${encodeURIComponent(conversationId)}/messages${suffix}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function sendTenantConversationMessage(
  tenantId: string,
  conversationId: string,
  body: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/messages`,
    { body },
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function markTenantConversationRead(
  tenantId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/read`,
    undefined,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function updateTenantConversationStatus(
  tenantId: string,
  conversationId: string,
  status: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/status`,
    { status },
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function assignTenantConversation(
  tenantId: string,
  conversationId: string,
  input: { userId: string; departmentSlug?: string },
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/assign`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function transferTenantConversation(
  tenantId: string,
  conversationId: string,
  input: { departmentSlug: string; reason?: string },
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/transfer`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}

export async function releaseTenantConversation(
  tenantId: string,
  conversationId: string,
  input: { reason?: string } = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await apiClient.post<unknown>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/release`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response);
}
