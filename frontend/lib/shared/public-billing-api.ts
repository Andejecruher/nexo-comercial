import { z } from 'zod';
import { apiClient, ApiError, type ApiResponse } from '@/lib/shared/api-client';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

/**
 * Public Phase 4 billing client. Prices come from the server catalogue;
 * amounts are integer minor units transmitted as decimal strings.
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

const entitlementSchema = z.object({
  kind: z.enum(['capability', 'limit', 'module']),
  capability: z.string().nullable(),
  limitKey: z.string().nullable(),
  limitValue: z.string().nullable(),
  moduleKey: z.string().nullable(),
});

export const publicPlanSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  sortOrder: z.number(),
  version: z.object({ id: z.string(), version: z.number() }),
  prices: z.array(
    z.object({
      id: z.string(),
      billingPeriod: z.enum(['monthly', 'annual']),
      currency: z.string(),
      amountMinor: z.string(),
    }),
  ),
  entitlements: z.array(entitlementSchema),
});
export type PublicPlan = z.infer<typeof publicPlanSchema>;

export const checkoutSchema = z.object({
  id: z.string(),
  status: z.string(),
  amountMinor: z.string(),
  currency: z.string(),
  billingPeriod: z.string(),
  planVersionId: z.string(),
  planPriceId: z.string(),
  tenantId: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
  payment: z
    .object({ id: z.string(), status: z.string(), providerPaymentId: z.string() })
    .nullable(),
});
export type Checkout = z.infer<typeof checkoutSchema>;

export async function listPublicPlans(signal?: AbortSignal): Promise<PublicPlan[]> {
  const response = await apiClient.get<unknown>('/public/billing/plans', { signal });
  return parse(z.object({ plans: z.array(publicPlanSchema) }), unwrap(response)).plans;
}

export interface CheckoutRegistrationInput {
  planPriceId: string;
  registration: {
    name: string;
    slug: string;
    contactEmail: string;
    ownerFullName: string;
  };
}

export async function createCheckout(
  input: CheckoutRegistrationInput,
  idempotencyKey: string,
): Promise<Checkout> {
  const response = await apiClient.post<unknown>('/public/billing/checkouts', input, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return parse(checkoutSchema, unwrap(response));
}

export async function getCheckout(id: string, idempotencyKey: string): Promise<Checkout> {
  const response = await apiClient.get<unknown>(
    `/public/billing/checkouts/${encodeURIComponent(id)}`,
    {
      headers: { 'Idempotency-Key': idempotencyKey },
    },
  );
  return parse(checkoutSchema, unwrap(response));
}

export async function simulateFakePayment(
  id: string,
  idempotencyKey: string,
  outcome: 'approved' | 'rejected' | 'pending',
): Promise<Checkout> {
  const response = await apiClient.post<unknown>(
    `/public/billing/checkouts/${encodeURIComponent(id)}/fake-payment`,
    { outcome },
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
  return parse(checkoutSchema, unwrap(response));
}

/** Exact minor-unit formatting without floating point: "49900" -> "499.00". */
export function formatMinorUnits(amountMinor: string, currency: string): string {
  const negative = amountMinor.startsWith('-');
  const digits = (negative ? amountMinor.slice(1) : amountMinor).padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/^0+(?=\d)/, '');
  const cents = digits.slice(-2);
  return `${negative ? '-' : ''}${whole}.${cents} ${currency}`;
}

/** Converts a major-unit decimal string ("499.5") to minor units ("49950")
 * using integer math only. Returns undefined when invalid. */
export function majorToMinor(value: string): string | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return undefined;
  const whole = BigInt(match[1]!);
  const cents = BigInt((match[2] ?? '').padEnd(2, '0') || '0');
  return (whole * BigInt(100) + cents).toString();
}
