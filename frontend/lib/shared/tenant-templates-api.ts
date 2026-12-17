import { apiClient } from './api-client';
import type { TenantCapabilities, TenantWorkspaceContext } from './tenant-workspace-api';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant template administration HTTP client (Phase 2.6E).
 *
 * The backend is the only authorization source. `X-Tenant-ID` selects the
 * workspace context; it is never authorization. Every call revalidates
 * membership, tenant status, the `templates` capability, the template
 * permission, line/WABA ownership and credentials.
 *
 * This is template administration, not message sending. The private status
 * stream is not exposed in this phase.
 */

export const TENANT_TEMPLATES_READ_PERMISSION = 'tenant.templates.read';
export const TENANT_TEMPLATES_MANAGE_PERMISSION = 'tenant.templates.manage';

export interface TenantTemplateLine {
  id: string;
  name: string;
  phone: string | null;
  wabaId: string | null;
}

export interface TenantTemplateSummary {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  parameter_format?: string;
  components: Array<Record<string, unknown>>;
  quality_score?: { score: string };
  rejected_reason?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TenantTemplatePage {
  data: TenantTemplateSummary[];
  nextCursor?: string;
}

export interface TenantTemplateInput {
  name: string;
  language: 'es' | 'es_MX' | 'en_US' | 'pt_BR';
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  parameterFormat: 'POSITIONAL' | 'NAMED';
  headerType: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  header?: string;
  mediaHandle?: string;
  body: string;
  footer?: string;
  examples: Record<string, string>;
  buttons: Array<Record<string, unknown>>;
  addSecurityRecommendation?: boolean;
  codeExpirationMinutes?: number;
}

export interface TenantTemplateCreated {
  id: string;
  status: string;
}

export interface TenantTemplateAnalytics {
  data?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** Template status timeline event, already owned by the server. */
export interface TenantTemplateStatusEvent {
  id: string;
  wabaId: string;
  templateId: string;
  templateName: string;
  status: string;
  reason: string | null;
  occurredAt: string;
}

export function tenantTemplateStatusQueryKey(tenantId: string, lineId: string) {
  return ['tenant', tenantId, 'templates', 'status', lineId] as const;
}

/** Module availability is not authorization: both checks are still required. */
export function isTemplatesAvailable(capabilities: TenantCapabilities): boolean {
  return capabilities.templates === true;
}

export function canReadTemplates(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return (
    context.permissions.includes(TENANT_TEMPLATES_READ_PERMISSION) ||
    context.permissions.includes(TENANT_TEMPLATES_MANAGE_PERMISSION)
  );
}

export function canManageTemplates(context: Pick<TenantWorkspaceContext, 'permissions'>): boolean {
  return context.permissions.includes(TENANT_TEMPLATES_MANAGE_PERMISSION);
}

export function shouldLoadTemplates(
  workspace: Pick<TenantWorkspaceContext, 'permissions' | 'capabilities'>,
): boolean {
  return isTemplatesAvailable(workspace.capabilities) && canReadTemplates(workspace);
}

/** Cache keys are always namespaced by workspace to prevent cross-tenant reuse. */
export function tenantTemplateQueryKey(tenantId: string, ...parts: Array<string | number>) {
  return ['tenant', tenantId, 'templates', ...parts] as const;
}

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

function unwrap<T>(response: Awaited<ReturnType<typeof apiClient.get<T>>>): T {
  if (!response.ok) throw new Error(response.message || `HTTP ${response.status}`);
  return unwrapEnvelope<T>(response.data);
}

const BASE = '/tenant/templates';

export async function listTenantTemplateLines(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantTemplateLine[]> {
  return unwrap(
    await apiClient.get<TenantTemplateLine[]>(`${BASE}/lines`, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function listTenantTemplates(
  tenantId: string,
  lineId: string,
  query: { after?: string; name?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<TenantTemplatePage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const suffix = params.toString();
  return unwrap(
    await apiClient.get<TenantTemplatePage>(
      `${BASE}/${encodeURIComponent(lineId)}${suffix ? `?${suffix}` : ''}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function getTenantTemplateAnalytics(
  tenantId: string,
  lineId: string,
  templateId: string,
  signal?: AbortSignal,
): Promise<TenantTemplateAnalytics> {
  return unwrap(
    await apiClient.get<TenantTemplateAnalytics>(
      `${BASE}/${encodeURIComponent(lineId)}/${encodeURIComponent(templateId)}/analytics`,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function createTenantTemplate(
  tenantId: string,
  lineId: string,
  input: TenantTemplateInput,
  signal?: AbortSignal,
): Promise<TenantTemplateCreated> {
  return unwrap(
    await apiClient.post<TenantTemplateCreated>(`${BASE}/${encodeURIComponent(lineId)}`, input, {
      headers: headers(tenantId),
      signal,
    }),
  );
}

export async function editTenantTemplate(
  tenantId: string,
  lineId: string,
  templateId: string,
  input: TenantTemplateInput,
  signal?: AbortSignal,
): Promise<unknown> {
  return unwrap(
    await apiClient.post<unknown>(
      `${BASE}/${encodeURIComponent(lineId)}/${encodeURIComponent(templateId)}`,
      input,
      { headers: headers(tenantId), signal },
    ),
  );
}

export async function deleteTenantTemplate(
  tenantId: string,
  lineId: string,
  name: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return unwrap(
    await apiClient.delete<unknown>(
      `${BASE}/${encodeURIComponent(lineId)}?name=${encodeURIComponent(name)}`,
      { headers: headers(tenantId), signal },
    ),
  );
}

/** Uploads a sample asset to Meta through the authorized line. */
export async function uploadTenantTemplateSample(
  tenantId: string,
  lineId: string,
  file: File,
  signal?: AbortSignal,
): Promise<{ handle: string }> {
  const body = new FormData();
  body.set('file', file);
  return unwrap(
    await apiClient.post<{ handle: string }>(
      `${BASE}/${encodeURIComponent(lineId)}/samples`,
      body,
      { headers: headers(tenantId), signal },
    ),
  );
}
