import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant tickets HTTP client (Phase 2.5D).
 *
 * The backend is the only authorization source. This module only forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never an
 * authorization) and exposes UI helpers. Every call still revalidates the
 * membership, tenant status, `tickets` capability and ticket permission
 * server-side, so a stale client can never read or write another tenant.
 *
 * Implemented operations: list, detail, messages, create, status transition,
 * close, assignment/reassignment, explicit unassignment and department
 * transfer. Reopen and deletion remain unavailable.
 */

export const TENANT_TICKETS_READ_PERMISSION = 'tenant.tickets.read';
export const TENANT_TICKETS_MANAGE_PERMISSION = 'tenant.tickets.manage';

export type TenantTicketStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
export type TenantTicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type TenantTicketSource = 'WHATSAPP' | 'WEB' | 'OTHER';

export interface TenantTicketConversation {
  id: string;
  citizenId: string;
  status: string;
  channel: string;
  assignedDept: string | null;
  assignedUserId: string | null;
  flowState: string | null;
  departmentSlug: string | null;
  createdAt: string;
  updatedAt: string;
  citizen: { id: string; name: string | null; phone: string | null } | null;
}

export type TenantTicketAssigneeEligibilityReason =
  | 'NOT_A_MEMBER'
  | 'USER_INACTIVE'
  | 'MEMBERSHIP_INACTIVE';

/**
 * Derived server-side from the current user/membership state, never stored on
 * the ticket. A suspended assignee stays visible for traceability but is not
 * eligible for new work.
 */
export interface TenantTicketAssigneeEligibility {
  eligible: boolean;
  reason: TenantTicketAssigneeEligibilityReason | null;
}

export interface TenantTicket {
  id: string;
  folio: string;
  conversationId: string;
  citizenId: string;
  citizenName: string | null;
  citizenPhone: string | null;
  channel: string | null;
  flowState: string | null;
  conversationStatus: string | null;
  status: TenantTicketStatus;
  priority: TenantTicketPriority;
  source: TenantTicketSource;
  departmentSlug: string | null;
  assignedUserId: string | null;
  assigneeEligibility?: TenantTicketAssigneeEligibility | null;
  title: string | null;
  description: string | null;
  closeReason: string | null;
  closeSummary: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  conversation?: TenantTicketConversation | null;
}

export interface TenantTicketPagination {
  totalItems: number;
  totalPages: number;
  currentPage: number;
  itemsPerPage: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface TenantTicketList {
  data: TenantTicket[];
  pagination: TenantTicketPagination;
}

export interface TenantTicketMessageList {
  items: unknown[];
  meta: { nextCursor: string | null; hasNextPage: boolean };
}

export interface TenantTicketListQuery {
  page?: number;
  limit?: number;
  sortBy?: 'updatedAt' | 'createdAt' | 'priority';
  sort?: 'asc' | 'desc';
  citizenId?: string;
  status?: TenantTicketStatus;
  priority?: TenantTicketPriority;
  departmentSlug?: string;
  assignedUserId?: string;
  search?: string;
}

export interface TenantTicketCreateInput {
  conversationId: string;
  citizenId: string;
  title?: string;
  description?: string;
  priority?: TenantTicketPriority;
  source?: TenantTicketSource;
  departmentSlug?: string;
}

/** `userId: null` explicitly unassigns; omitting it leaves the assignee as-is. */
export interface TenantTicketAssignInput {
  userId?: string | null;
  departmentSlug?: string;
}

export interface TenantTicketTransferInput {
  departmentSlug: string;
}

/** Module availability is not authorization: both checks are still required. */
export function isTicketsAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.tickets === true;
}

export function canReadTickets(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return (
    context.permissions.includes(TENANT_TICKETS_READ_PERMISSION) ||
    context.permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION)
  );
}

export function canManageTickets(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION);
}

/** The UI must not call a disabled module; the backend still denies it. */
export function shouldLoadTickets(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return isTicketsAvailable(workspace.capabilities) && canReadTickets(workspace);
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

const BASE = '/tenant/tickets';

export async function listTenantTickets(
  tenantId: string,
  query: TenantTicketListQuery = {},
  signal?: AbortSignal,
): Promise<TenantTicketList> {
  return unwrap(
    await apiClient.get<TenantTicketList>(`${BASE}${queryString({ ...query })}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function getTenantTicket(
  tenantId: string,
  ticketId: string,
  signal?: AbortSignal,
): Promise<TenantTicket> {
  const response = await apiClient.get<{ ticket: TenantTicket }>(
    `${BASE}/${encodeURIComponent(ticketId)}`,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).ticket;
}

export async function listTenantTicketMessages(
  tenantId: string,
  ticketId: string,
  query: { cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<TenantTicketMessageList> {
  return unwrap(
    await apiClient.get<TenantTicketMessageList>(
      `${BASE}/${encodeURIComponent(ticketId)}/messages${queryString(query)}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function createTenantTicket(
  tenantId: string,
  input: TenantTicketCreateInput,
  signal?: AbortSignal,
): Promise<TenantTicket> {
  const response = await apiClient.post<{ ticket: TenantTicket }>(BASE, input, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response).ticket;
}

export async function updateTenantTicketStatus(
  tenantId: string,
  ticketId: string,
  status: TenantTicketStatus,
  options: { escalationReason?: string } = {},
  signal?: AbortSignal,
): Promise<TenantTicket> {
  const response = await apiClient.patch<{ ticket: TenantTicket }>(
    `${BASE}/${encodeURIComponent(ticketId)}/status`,
    { status, ...options },
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).ticket;
}

export async function closeTenantTicket(
  tenantId: string,
  ticketId: string,
  options: { reason?: string; summary?: string } = {},
  signal?: AbortSignal,
): Promise<{ id: string; folio: string; status: 'CLOSED'; closedAt: string }> {
  const response = await apiClient.post<{
    ticket: { id: string; folio: string; status: 'CLOSED'; closedAt: string };
  }>(`${BASE}/${encodeURIComponent(ticketId)}/close`, options, {
    headers: headers(tenantId),
    signal,
  });
  return unwrap(response).ticket;
}

/**
 * Assigns, reassigns or unassigns (`userId: null`) a ticket. The backend
 * verifies the target user is active and has an active membership in the
 * ticket tenant; this client never derives eligibility from a global list.
 */
export async function assignTenantTicket(
  tenantId: string,
  ticketId: string,
  input: TenantTicketAssignInput,
  signal?: AbortSignal,
): Promise<TenantTicket> {
  const response = await apiClient.post<{ ticket: TenantTicket }>(
    `${BASE}/${encodeURIComponent(ticketId)}/assign`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).ticket;
}

/**
 * Transfers a ticket to another department of the same tenant. The backend
 * rejects a foreign/inactive/closed department and a no-longer-eligible
 * current assignee (reassign or unassign first).
 */
export async function transferTenantTicket(
  tenantId: string,
  ticketId: string,
  input: TenantTicketTransferInput,
  signal?: AbortSignal,
): Promise<TenantTicket> {
  const response = await apiClient.post<{ ticket: TenantTicket }>(
    `${BASE}/${encodeURIComponent(ticketId)}/transfer`,
    input,
    { headers: headers(tenantId), signal },
  );
  return unwrap(response).ticket;
}
