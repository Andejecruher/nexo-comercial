import { z } from 'zod';
import { apiClient, ApiError, type ApiResponse } from '@/lib/shared/api-client';
import {
  planEntitlementSchema,
  planPriceSchema,
  planVersionSchema,
  subscriptionSchema,
  type SubscriptionRow,
} from '@/lib/shared/billing-subscription-schema';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';
export {
  planEntitlementSchema,
  planPriceSchema,
  planVersionSchema,
  subscriptionSchema,
  type SubscriptionRow,
};

/** Platform billing administration client (Phase 4, SUPER_ADMIN boundary). */

function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.ok) throw new ApiError(response.status, response.message);
  return unwrapEnvelope<T>(response.data);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('La respuesta del servidor no es válida.');
  return result.data;
}

export const planSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(['draft', 'published', 'archived']),
  isPublic: z.boolean(),
  sortOrder: z.number(),
  versions: z.array(planVersionSchema),
});
export type PlanRow = z.infer<typeof planSchema>;

export interface PlanDraftInput {
  prices: Array<{ billingPeriod: 'monthly' | 'annual'; currency: string; amountMinor: string }>;
  entitlements: Array<
    | { kind: 'capability'; capability: string }
    | { kind: 'limit'; limitKey: string; limitValue: string }
    | { kind: 'module'; moduleKey: string }
  >;
}

export async function listBillingPlans(signal?: AbortSignal): Promise<PlanRow[]> {
  const response = await apiClient.get<unknown>('/platform/billing/plans', { signal });
  return parse(z.object({ plans: z.array(planSchema) }), unwrap(response)).plans;
}

export async function createBillingPlan(input: {
  slug: string;
  name: string;
  description?: string;
  isPublic?: boolean;
  sortOrder?: number;
}): Promise<PlanRow> {
  const response = await apiClient.post<unknown>('/platform/billing/plans', input);
  return parse(planSchema, unwrap(response));
}

export async function createDraftVersion(
  planId: string,
  cloneFromVersionId?: string,
): Promise<PlanRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/plans/${encodeURIComponent(planId)}/versions`,
    {
      ...(cloneFromVersionId ? { cloneFromVersionId } : {}),
    },
  );
  return parse(planSchema, unwrap(response));
}

export async function savePlanVersionDraft(
  planId: string,
  versionId: string,
  input: PlanDraftInput,
): Promise<PlanRow> {
  const response = await apiClient.patch<unknown>(
    `/platform/billing/plans/${encodeURIComponent(planId)}/versions/${encodeURIComponent(versionId)}`,
    input,
  );
  return parse(planSchema, unwrap(response));
}

export async function publishPlanVersion(planId: string, versionId: string): Promise<PlanRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/plans/${encodeURIComponent(planId)}/versions/${encodeURIComponent(versionId)}/publish`,
    {},
  );
  return parse(planSchema, unwrap(response));
}

export async function archivePlan(planId: string): Promise<PlanRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/plans/${encodeURIComponent(planId)}/archive`,
    {},
  );
  return parse(planSchema, unwrap(response));
}

export interface ListSubscriptionsParams {
  status?: string;
  search?: string;
  tenantId?: string;
  limit?: number;
  offset?: number;
}

export async function listBillingSubscriptions(
  params: ListSubscriptionsParams,
  signal?: AbortSignal,
): Promise<{ subscriptions: SubscriptionRow[]; total: number }> {
  const query = new URLSearchParams();
  if (params.status) query.set('status', params.status);
  if (params.search) query.set('search', params.search);
  if (params.tenantId) query.set('tenantId', params.tenantId);
  query.set('limit', String(params.limit ?? 50));
  query.set('offset', String(params.offset ?? 0));
  const response = await apiClient.get<unknown>(
    `/platform/billing/subscriptions?${query.toString()}`,
    { signal },
  );
  return parse(
    z.object({ subscriptions: z.array(subscriptionSchema), total: z.number() }),
    unwrap(response),
  );
}

export const subscriptionDetailSchema = z.object({
  subscription: subscriptionSchema,
  payments: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      providerPaymentId: z.string(),
      status: z.string(),
      amountMinor: z.string(),
      currency: z.string(),
      createdAt: z.string(),
    }),
  ),
  invoices: z.array(
    z.object({
      id: z.string(),
      folio: z.string(),
      status: z.string(),
      currency: z.string(),
      totalMinor: z.string(),
      issuedAt: z.string(),
      periodStart: z.string(),
      periodEnd: z.string(),
    }),
  ),
});
export type SubscriptionDetail = z.infer<typeof subscriptionDetailSchema>;

export async function getSubscriptionDetail(
  id: string,
  signal?: AbortSignal,
): Promise<SubscriptionDetail> {
  const response = await apiClient.get<unknown>(
    `/platform/billing/subscriptions/${encodeURIComponent(id)}`,
    { signal },
  );
  return parse(subscriptionDetailSchema, unwrap(response));
}

export async function cancelSubscription(
  id: string,
  mode: 'immediate' | 'at_period_end',
): Promise<SubscriptionRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/subscriptions/${encodeURIComponent(id)}/cancel`,
    { mode },
  );
  return parse(subscriptionSchema, unwrap(response));
}

export async function simulateRenewal(
  id: string,
  outcome: 'approved' | 'rejected' | 'pending',
): Promise<SubscriptionRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/subscriptions/${encodeURIComponent(id)}/simulate-renewal`,
    { outcome },
  );
  return parse(subscriptionSchema, unwrap(response));
}

export async function runBillingMaintenance(): Promise<{
  evaluated: number;
  canceled: number;
  expired: number;
  processedAt: string;
}> {
  const response = await apiClient.post<unknown>('/platform/billing/subscriptions/maintenance', {});
  return parse(
    z.object({
      evaluated: z.number(),
      canceled: z.number(),
      expired: z.number(),
      processedAt: z.string(),
    }),
    unwrap(response),
  );
}

export async function assignSubscription(
  tenantId: string,
  planPriceId: string,
  status: 'active' | 'trialing' | 'pending' = 'active',
): Promise<SubscriptionRow> {
  const response = await apiClient.post<unknown>(
    `/platform/billing/tenants/${encodeURIComponent(tenantId)}/subscriptions`,
    { planPriceId, status, reason: 'Asignación desde administración de plataforma (Phase 4)' },
  );
  return parse(subscriptionSchema, unwrap(response));
}
