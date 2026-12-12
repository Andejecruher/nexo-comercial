import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';

/**
 * Tenant campaigns HTTP client (Phase 2.6E).
 *
 * The backend is the only authorization source. This module forwards the
 * already-authorized workspace id as `X-Tenant-ID` (a context request, never an
 * authorization). Every call revalidates membership, tenant status, the
 * `campaigns` capability, the campaign permission and resource ownership.
 *
 * Execution is deliberately absent: `tenant.campaigns.execute` is catalogued
 * but no launch endpoint exists in this phase.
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
 * `execute` is a catalogue permission only. It never enables the UI to launch
 * a campaign in Phase 2.6E.
 */
export function canExecuteCampaigns(_context: Pick<TenantWorkspaceContext, 'permissions'>): false {
  return false;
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
  return response.data;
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
