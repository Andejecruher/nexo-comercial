import { z } from 'zod';

/** Shared Phase 4 billing contracts (platform + tenant workspace). */

export const planPriceSchema = z.object({
  id: z.string(),
  billingPeriod: z.enum(['monthly', 'annual']),
  currency: z.string(),
  amountMinor: z.string(),
});

export const planEntitlementSchema = z.object({
  id: z.string(),
  kind: z.enum(['capability', 'limit', 'module']),
  capability: z.string().nullable(),
  limitKey: z.string().nullable(),
  limitValue: z.string().nullable(),
  moduleKey: z.string().nullable(),
});

export const planVersionSchema = z.object({
  id: z.string(),
  version: z.number(),
  status: z.enum(['draft', 'published', 'superseded']),
  publishedAt: z.string().nullable(),
  prices: z.array(planPriceSchema),
  entitlements: z.array(planEntitlementSchema),
});

export const subscriptionSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  tenant: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.string(),
    legacyCommercialExempt: z.boolean(),
  }),
  status: z.string(),
  currentPeriodStart: z.string(),
  currentPeriodEnd: z.string(),
  trialEndsAt: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  plan: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    versionId: z.string(),
    version: z.number(),
  }),
  price: z.object({
    id: z.string(),
    billingPeriod: z.string().nullable(),
    currency: z.string().nullable(),
    amountMinor: z.string().nullable(),
  }),
  pendingPlan: z
    .object({
      planId: z.string(),
      planSlug: z.string(),
      planName: z.string(),
      versionId: z.string(),
      version: z.number(),
      priceId: z.string().nullable(),
    })
    .nullable(),
  entitlements: z.array(planEntitlementSchema.omit({ id: true })),
  events: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      fromStatus: z.string().nullable(),
      toStatus: z.string().nullable(),
      reason: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});
export type SubscriptionRow = z.infer<typeof subscriptionSchema>;
