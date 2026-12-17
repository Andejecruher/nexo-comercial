import { apiClient } from './api-client';
import type { TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant bulk actions HTTP client (Phase 2.7F).
 *
 * The backend is the only authorization source. This module forwards the
 * already-authorized workspace id as `X-Tenant-ID` (context, never
 * authorization) and never derives ownership from the payload. Every call is
 * revalidated server-side (membership, tenant status, permission, capability,
 * resource ownership), so a stale client cannot widen access.
 *
 * A 202 means the job was durably accepted. It does not mean any message was
 * sent or any ticket was closed: item states are the only progress source.
 */

export const TENANT_MESSAGING_READ_PERMISSION = 'tenant.messaging.read';
export const TENANT_MESSAGING_SEND_PERMISSION = 'tenant.messaging.send';
export const TENANT_TICKETS_READ_PERMISSION = 'tenant.tickets.read';
export const TENANT_TICKETS_MANAGE_PERMISSION = 'tenant.tickets.manage';

export type TenantBulkOperation = 'send_message' | 'close_tickets';

export type TenantBulkItemStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'uncertain'
  | 'blocked'
  | 'deferred';

export type TenantBulkCreateInput =
  | { action: 'send_message'; conversation_ids: string[]; message: string }
  | { action: 'close_tickets'; conversation_ids: string[] };

export interface TenantBulkAccepted {
  job_id: string;
  total: number;
}

export interface TenantBulkJob {
  id: string;
  actorId: string;
  tenantId: string | null;
  membershipId: string | null;
  requestKey: string;
  createdAt: string;
  counts: Record<string, number>;
  total: number;
}

export interface TenantBulkJobDetail extends TenantBulkJob {
  payloadHash: string;
  payload: unknown;
}

export interface TenantBulkJobPage {
  items: TenantBulkJob[];
  nextCursor: string | null;
}

export interface TenantBulkItem {
  id: string;
  jobId: string;
  conversationId: string;
  status: TenantBulkItemStatus;
  error: string | null;
  attempts: number;
  result: unknown;
  claimedAt: string | null;
  finishedAt: string | null;
}

export interface TenantBulkItemPage {
  items: TenantBulkItem[];
  nextCursor: string | null;
}

export interface TenantBulkPageQuery {
  limit?: number;
  cursor?: string;
}

/** Module availability is not authorization: both checks are still required. */
export function canCreateTenantBulk(
  context: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
  operation: TenantBulkOperation,
): boolean {
  if (operation === 'send_message') {
    return (
      context.capabilities.messagingOutbound === true &&
      context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION)
    );
  }
  return (
    context.capabilities.tickets === true &&
    context.permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION)
  );
}

export function canReadTenantBulk(
  context: Pick<TenantWorkspaceContext, 'permissions'>,
): boolean {
  return [
    TENANT_MESSAGING_READ_PERMISSION,
    TENANT_TICKETS_READ_PERMISSION,
    TENANT_TICKETS_MANAGE_PERMISSION,
  ].some((permission) => context.permissions.includes(permission));
}

/** The UI must not call a disabled module; the backend still denies it. */
export function shouldLoadTenantBulk(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return (
    canReadTenantBulk(workspace) &&
    (workspace.capabilities.tickets === true ||
      workspace.capabilities.messagingOutbound === true)
  );
}

/**
 * Cache key for any bulk query. Responses are owner- and tenant-specific, so a
 * key that omits either could serve another workspace's data.
 */
export function tenantBulkCacheKey(
  tenantId: string,
  actorId: string,
  resource: 'jobs' | 'items',
  id?: string,
): readonly string[] {
  return ['tenant-bulk', tenantId, actorId, resource, id ?? 'list'] as const;
}

function headers(tenantId: string, idempotencyKey?: string): Record<string, string> {
  return {
    'X-Tenant-ID': tenantId,
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  };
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

const BASE = '/tenant/bulk';

export async function createTenantBulkJob(
  tenantId: string,
  input: TenantBulkCreateInput,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<TenantBulkAccepted> {
  return unwrap(
    await apiClient.post<TenantBulkAccepted>(BASE, input, {
      headers: headers(tenantId, idempotencyKey),
      signal,
    }),
  );
}

export async function listTenantBulkJobs(
  tenantId: string,
  query: TenantBulkPageQuery = {},
  signal?: AbortSignal,
): Promise<TenantBulkJobPage> {
  return unwrap(
    await apiClient.get<TenantBulkJobPage>(`${BASE}${queryString({ ...query })}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function getTenantBulkJob(
  tenantId: string,
  jobId: string,
  signal?: AbortSignal,
): Promise<TenantBulkJobDetail> {
  return unwrap(
    await apiClient.get<TenantBulkJobDetail>(`${BASE}/${encodeURIComponent(jobId)}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function listTenantBulkItems(
  tenantId: string,
  jobId: string,
  query: TenantBulkPageQuery = {},
  signal?: AbortSignal,
): Promise<TenantBulkItemPage> {
  return unwrap(
    await apiClient.get<TenantBulkItemPage>(
      `${BASE}/${encodeURIComponent(jobId)}/items${queryString({ ...query })}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

/** Processing is not completion: terminal item states decide the outcome. */
export function isTenantBulkJobSettled(job: Pick<TenantBulkJob, 'counts' | 'total'>): boolean {
  const pending = (job.counts.pending ?? 0) + (job.counts.running ?? 0);
  return job.total > 0 && pending === 0;
}
