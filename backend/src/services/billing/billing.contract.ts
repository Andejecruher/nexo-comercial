import { z } from 'zod';
import { TENANT_CAPABILITY_KEYS } from '../tenants/tenant-capability.catalog';
import { PLAN_MODULE_CAPABILITIES } from './billing.domain';
import {
  TenantCurrencySchema,
  TenantEmailSchema,
  TenantHexColorSchema,
  TenantNameSchema,
  TenantOwnerNameSchema,
  TenantPhoneSchema,
  TenantSlugSchema,
  TenantTimezoneSchema,
  normalizeTenantSlug,
} from '../tenants/tenant.contract';

/**
 * Phase 4 commercial contracts. Every schema is strict: a client can never
 * supply amounts, currencies, entitlements, statuses or actor fields that the
 * server owns. Money crosses the API as decimal strings of integer minor
 * units ("49900" = 499.00); no floating point is ever parsed.
 */

export const BILLING_PERIODS = ['monthly', 'annual'] as const;
export type BillingPeriodValue = (typeof BILLING_PERIODS)[number];

/** Closed commercial limit keys. Budget-unit limits project onto
 * ResourceBudgetPolicy only through an explicit authorized administration
 * action; they never widen a security budget by themselves. */
export const COMMERCIAL_LIMIT_KEYS = [
  'users',
  'input_tokens',
  'output_tokens',
  'requests',
  'document_pages',
] as const;
export type CommercialLimitKey = (typeof COMMERCIAL_LIMIT_KEYS)[number];

/** Closed list of provisionable commercial modules. */
export const COMMERCIAL_MODULE_KEYS = PLAN_MODULE_CAPABILITIES;
export type CommercialModuleKey = (typeof COMMERCIAL_MODULE_KEYS)[number];

const minorUnits = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/, 'Amount must be integer minor units as a decimal string.')
  .transform((value) => BigInt(value));

export const CreatePlanSchema = z.strictObject({
  slug: TenantSlugSchema,
  name: TenantNameSchema,
  description: z.string().trim().max(500).optional(),
  isPublic: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(100000).default(0),
});

export const UpdatePlanSchema = z.strictObject({
  name: TenantNameSchema.optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isPublic: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(100000).optional(),
});

const entitlementSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('capability'),
    capability: z.enum(TENANT_CAPABILITY_KEYS),
  }),
  z.strictObject({
    kind: z.literal('limit'),
    limitKey: z.enum(COMMERCIAL_LIMIT_KEYS),
    limitValue: minorUnits,
  }),
  z.strictObject({
    kind: z.literal('module'),
    moduleKey: z.enum(COMMERCIAL_MODULE_KEYS),
  }),
]);

const priceSchema = z.strictObject({
  billingPeriod: z.enum(BILLING_PERIODS),
  currency: TenantCurrencySchema,
  amountMinor: minorUnits,
});

/** Replaces the full content of a DRAFT version. Published versions reject. */
export const SavePlanVersionDraftSchema = z.strictObject({
  cloneFromVersionId: z.string().uuid().optional(),
  prices: z.array(priceSchema).max(12).default([]),
  entitlements: z.array(entitlementSchema).max(40).default([]),
});

export const CreatePlanVersionSchema = z.strictObject({
  cloneFromVersionId: z.string().uuid().optional(),
}).strict();

export const CreateCheckoutSchema = z.strictObject({
  planPriceId: z.string().uuid(),
  registration: z.strictObject({
    name: TenantNameSchema,
    slug: TenantSlugSchema,
    contactEmail: TenantEmailSchema,
    ownerFullName: TenantOwnerNameSchema,
    contactPhone: TenantPhoneSchema.optional(),
    timezone: TenantTimezoneSchema.default('America/Mexico_City'),
    currency: TenantCurrencySchema.default('MXN'),
    primaryColor: TenantHexColorSchema.default('#2563EB'),
    secondaryColor: TenantHexColorSchema.default('#0F172A'),
  }),
});

/** The ONLY client-selectable input of the local simulation: which scenario
 * the fake provider returns. Amounts and identities are server-derived. */
export const FakePaymentScenarioSchema = z.strictObject({
  outcome: z.enum(['approved', 'rejected', 'pending']),
});

export const AssignSubscriptionSchema = z.strictObject({
  planPriceId: z.string().uuid(),
  status: z.enum(['pending', 'trialing', 'active']).default('active'),
  trialDays: z.coerce.number().int().min(0).max(366).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const CancelSubscriptionSchema = z.strictObject({
  mode: z.enum(['immediate', 'at_period_end']),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const ChangePlanSchema = z.strictObject({
  planPriceId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const SimulateRenewalSchema = z.strictObject({
  outcome: z.enum(['approved', 'rejected', 'pending']),
  reason: z.string().trim().min(1).max(500).optional(),
});

export { normalizeTenantSlug };
