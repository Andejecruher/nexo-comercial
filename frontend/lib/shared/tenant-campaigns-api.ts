import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant campaigns HTTP client (Phase 2.6E, execution contract in 2.6F).
 *
 * The backend is the only authorization source. This module forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never an
 * authorization). Every call revalidates membership, tenant status, the
 * `campaigns` capability, the campaign permission and resource ownership.
 *
 * `executeTenantCampaign` authorizes and prepares an execution. Its 202 answer
 * means authorized/prepared, NOT sent: provider acceptance is a later worker
 * state and delivery is completed in Phase 2.6G.
 */

export const TENANT_CAMPAIGNS_READ_PERMISSION = 'tenant.campaigns.read';
export const TENANT_CAMPAIGNS_MANAGE_PERMISSION = 'tenant.campaigns.manage';
export const TENANT_CAMPAIGNS_EXECUTE_PERMISSION = 'tenant.campaigns.execute';

export type TenantCampaignStatus = 'queued' | 'running' | 'completed' | 'needs_review';
export type TenantCampaignMediaType = 'IMAGE' | 'VIDEO' | 'DOCUMENT';

export interface TenantCampaignSummary {
  id: string;
  name: string;
  purpose: string;
  status: TenantCampaignStatus;
  total: number;
  createdAt: string;
}

export interface TenantCampaignRecipient {
  id: string;
  phone: string;
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed';
  dispatchState: 'queued' | 'sending' | 'accepted' | 'finished' | 'uncertain';
  errorCode: string | null;
  messageId: string | null;
}

export interface TenantCampaignDetail extends TenantCampaignSummary {
  counts: Record<TenantCampaignRecipient['status'], number>;
  deliveredTotal: number;
  sentTotal: number;
  uncertain: number;
  recipients: TenantCampaignRecipient[];
  page: number;
  pageSize: number;
}

export interface TenantCampaignList {
  rows: TenantCampaignSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TenantCampaignMapping {
  mode: 'static' | 'dynamic';
  value?: string;
  field?: string;
}

export type TenantCampaignAudience =
  | { source: 'citizen'; citizenIds: string[] }
  | { source: 'csv'; phoneColumn: string; rows: Array<Record<string, string>> };

export interface TenantCampaignCreateInput {
  name: string;
  purpose: string;
  lineId: string;
  templateId: string;
  consentConfirmed: true;
  attachmentId?: string;
  mappings: Record<string, TenantCampaignMapping>;
  audience: TenantCampaignAudience;
}

export interface TenantCampaignCreated {
  id: string;
  total: number;
  status: TenantCampaignStatus;
}

export interface TenantCampaignMediaUploadInput {
  lineId: string;
  templateId: string;
  file: File;
}

export interface TenantCampaignMedia {
  id: string;
  filename: string;
  mediaType: TenantCampaignMediaType;
}

export interface TenantCampaignSignedMedia {
  id: string;
  url: string;
  expiresAt: string;
}

/** Durable execution states. `prepared` is not `accepted`, and never `delivered`. */
export type TenantCampaignExecutionStatus = 'authorized' | 'preparing' | 'prepared' | 'revoked';

export interface TenantCampaignExecutionResult {
  executionId: string;
  campaignId: string;
  status: TenantCampaignExecutionStatus;
  /** `created` materialized intents; `replayed` returned the durable result. */
  authorization: 'created' | 'replayed';
  preparedRecipients: number;
  blockedRecipients: number;
  blockedByCode: Record<string, number>;
  totalRecipients: number;
}

/**
 * Contextualized campaign results (Phase 2.6G).
 *
 * `buckets` are mutually exclusive (they add up to `audience.total`).
 * `evidence` is cumulative and overlapping: `delivered` already includes
 * `read`. Never render delivered + read as independent categories.
 */
export interface TenantCampaignResults {
  campaignId: string;
  tenantId: string;
  execution: {
    id: string;
    status: TenantCampaignExecutionStatus;
    authorizedAt: string;
    preparedAt: string | null;
    revokedAt: string | null;
    revokeReason: string | null;
  } | null;
  audience: {
    total: number;
    authorized: number;
    blocked: number;
    blockedByCode: Record<string, number>;
  };
  buckets: {
    notAuthorized: number;
    queued: number;
    sending: number;
    accepted: number;
    delivered: number;
    read: number;
    failed: number;
    finished: number;
    uncertain: number;
  };
  evidence: { accepted: number; delivered: number; read: number; failed: number };
  processing: {
    outbox: {
      pending: number;
      sending: number;
      failed: number;
      sent: number;
      deadLettered: number;
    };
    complete: boolean;
    deliveryComplete: boolean;
    state:
      | 'preparing'
      | 'dispatching'
      | 'awaiting_results'
      | 'completed'
      | 'needs_review'
      | 'blocked';
  };
  rates: {
    audienceCoverage: number | null;
    acceptance: number | null;
    delivery: number | null;
    read: number | null;
    failure: number | null;
    exclusion: number | null;
  };
  denominators: {
    audienceCoverage: number;
    acceptance: number;
    delivery: number;
    read: number;
    failure: number;
    exclusion: number;
  };
}

/** Minimal campaign realtime patch: no phone, content, media or credentials. */
export interface TenantCampaignProgressEvent {
  eventType: 'campaign.progress';
  socketEventName: 'campaign.progress';
  eventId: string;
  correlationId: string;
  occurredAt: string;
  campaignId: string;
  campaignPatch: {
    campaignId: string;
    executionId?: string;
    recipientId?: string;
    status?: TenantCampaignRecipient['status'];
    dispatchState?: TenantCampaignRecipient['dispatchState'];
    occurredStatus?: 'sent' | 'delivered' | 'read' | 'failed';
  };
}

/**
 * Late/duplicate realtime events must never move a recipient backwards. The
 * server already enforces monotonic transitions; this is a client-side guard
 * for out-of-order socket delivery.
 */
export function isStaleCampaignProgress(
  event: TenantCampaignProgressEvent,
  lastOccurredAt: string | undefined,
): boolean {
  if (!lastOccurredAt) return false;
  return new Date(event.occurredAt).getTime() <= new Date(lastOccurredAt).getTime();
}

/** Module availability is not authorization: both checks are still required. */
export function isCampaignsAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.campaigns === true;
}

export function canReadCampaigns(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return (
    context.permissions.includes(TENANT_CAMPAIGNS_READ_PERMISSION) ||
    context.permissions.includes(TENANT_CAMPAIGNS_MANAGE_PERMISSION)
  );
}

export function canManageCampaigns(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CAMPAIGNS_MANAGE_PERMISSION);
}

/**
 * `execute` is its own grant: read/manage never imply it, and it never replaces
 * `tenant.messaging.send` (checked by the backend). Capability and the global
 * gate are also required server-side; this helper is only a UI hint.
 */
export function canExecuteCampaigns(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_CAMPAIGNS_EXECUTE_PERMISSION);
}

export function shouldLoadCampaigns(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return isCampaignsAvailable(workspace.capabilities) && canReadCampaigns(workspace);
}

/** Cache keys are always namespaced by workspace to prevent cross-tenant reuse. */
export function tenantCampaignQueryKey(tenantId: string, ...parts: Array<string | number>) {
  return ['tenant', tenantId, 'campaigns', ...parts] as const;
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

const BASE = '/tenant/campaigns';

export async function listTenantCampaigns(
  tenantId: string,
  query: { page?: number } = {},
  signal?: AbortSignal,
): Promise<TenantCampaignList> {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  const suffix = params.toString();
  return unwrap(
    await apiClient.get<TenantCampaignList>(`${BASE}${suffix ? `?${suffix}` : ''}`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function getTenantCampaign(
  tenantId: string,
  campaignId: string,
  query: { page?: number } = {},
  signal?: AbortSignal,
): Promise<TenantCampaignDetail> {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  const suffix = params.toString();
  return unwrap(
    await apiClient.get<TenantCampaignDetail>(
      `${BASE}/${encodeURIComponent(campaignId)}${suffix ? `?${suffix}` : ''}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

/** Aggregate results only: no phones, message bodies or media references. */
export async function getTenantCampaignResults(
  tenantId: string,
  campaignId: string,
  signal?: AbortSignal,
): Promise<TenantCampaignResults> {
  return unwrap(
    await apiClient.get<TenantCampaignResults>(
      `${BASE}/${encodeURIComponent(campaignId)}/results`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function createTenantCampaign(
  tenantId: string,
  input: TenantCampaignCreateInput,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<TenantCampaignCreated> {
  return unwrap(
    await apiClient.post<TenantCampaignCreated>(BASE, input, {
      headers: { ...headers(tenantId), 'Idempotency-Key': idempotencyKey },
      signal,
    }),
  );
}

/** Uploads to the tenant private namespace; never starts a send. */
export async function uploadTenantCampaignMedia(
  tenantId: string,
  input: TenantCampaignMediaUploadInput,
  signal?: AbortSignal,
): Promise<TenantCampaignMedia> {
  const body = new FormData();
  body.set('lineId', input.lineId);
  body.set('templateId', input.templateId);
  body.set('file', input.file);
  return unwrap(
    await apiClient.post<TenantCampaignMedia>(`${BASE}/media`, body, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

/** Requests a fresh signed URL; the backend re-checks ownership on every call. */
export async function signTenantCampaignMedia(
  tenantId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<TenantCampaignSignedMedia> {
  return unwrap(
    await apiClient.get<TenantCampaignSignedMedia>(
      `${BASE}/media/${encodeURIComponent(attachmentId)}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

/**
 * Explicit execution authorization. The idempotency key makes a retry return
 * the same durable execution instead of creating a second one.
 *
 * A successful result is an authorization/preparation result. It must never be
 * rendered as "enviado": only the campaign detail's dispatch states (accepted)
 * and the delivery timeline (2.6G) describe the external outcome.
 */
export async function executeTenantCampaign(
  tenantId: string,
  campaignId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<TenantCampaignExecutionResult> {
  return unwrap(
    await apiClient.post<TenantCampaignExecutionResult>(
      `${BASE}/${encodeURIComponent(campaignId)}/execute`,
      {},
      {
        headers: { ...headers(tenantId), 'Idempotency-Key': idempotencyKey },
        signal,
      },
    ),
  );
}
