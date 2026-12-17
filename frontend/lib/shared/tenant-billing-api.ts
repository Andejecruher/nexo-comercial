import { z } from 'zod';
import { apiClient, ApiError, type ApiResponse } from '@/lib/shared/api-client';
import { subscriptionSchema, type SubscriptionRow } from '@/lib/shared/billing-subscription-schema';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Tenant workspace billing client (Phase 4). `X-Tenant-ID` only selects the
 * already-authorized workspace; the backend re-derives membership and tenant
 * ownership for every call.
 */

function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.ok) throw new ApiError(response.status, response.message);
  return unwrapEnvelope<T>(response.data);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('La respuesta del servidor no es válida.');
  return result.data;
}

export const tenantPaymentSchema = z.object({
  id: z.string(),
  provider: z.string(),
  providerPaymentId: z.string(),
  status: z.string(),
  amountMinor: z.string(),
  currency: z.string(),
  createdAt: z.string(),
});
export type TenantPaymentRow = z.infer<typeof tenantPaymentSchema>;

export const tenantInvoiceSchema = z.object({
  id: z.string(),
  folio: z.string(),
  status: z.string(),
  currency: z.string(),
  subtotalMinor: z.string(),
  totalMinor: z.string(),
  periodStart: z.string(),
  periodEnd: z.string(),
  issuedAt: z.string(),
  paymentId: z.string().nullable(),
  items: z.array(
    z.object({
      id: z.string(),
      description: z.string(),
      quantity: z.number(),
      unitAmountMinor: z.string(),
      amountMinor: z.string(),
    }),
  ),
});
export type TenantInvoiceRow = z.infer<typeof tenantInvoiceSchema>;

export const tenantSubscriptionResponseSchema = z.object({
  subscription: subscriptionSchema.nullable(),
  canManage: z.boolean(),
  commercial: z.object({
    mode: z.enum(['exempt', 'allowed', 'denied']),
    reason: z.string(),
    subscriptionStatus: z.string().nullable(),
    entitledCapabilities: z.array(z.string()),
    limits: z.array(z.object({ limitKey: z.string(), limitValue: z.string() })),
    modules: z.array(z.string()),
  }),
  payments: z.array(tenantPaymentSchema),
  invoices: z.array(tenantInvoiceSchema),
});
export type TenantSubscriptionResponse = z.infer<typeof tenantSubscriptionResponseSchema>;

function headers(tenantId: string): Record<string, string> {
  return { 'X-Tenant-ID': tenantId };
}

export async function getTenantSubscription(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantSubscriptionResponse> {
  const response = await apiClient.get<unknown>('/tenant/billing/subscription', {
    signal,
    headers: headers(tenantId),
  });
  return parse(tenantSubscriptionResponseSchema, unwrap(response));
}

export async function cancelTenantSubscription(
  tenantId: string,
  mode: 'immediate' | 'at_period_end',
): Promise<SubscriptionRow> {
  const response = await apiClient.post<unknown>(
    '/tenant/billing/subscription/cancel',
    { mode },
    { headers: headers(tenantId) },
  );
  return parse(subscriptionSchema, unwrap(response));
}

export async function changeTenantPlan(
  tenantId: string,
  planPriceId: string,
): Promise<SubscriptionRow> {
  const response = await apiClient.post<unknown>(
    '/tenant/billing/subscription/change-plan',
    { planPriceId },
    { headers: headers(tenantId) },
  );
  return parse(subscriptionSchema, unwrap(response));
}
