import type { SubscriptionStatus } from '@prisma/client';
import {
  isTenantCapabilityKey,
  type TenantCapabilityKey,
} from '../tenants/tenant-capability.catalog';
import type { BillingPeriodValue } from './billing.contract';

/**
 * Pure Phase 4 subscription rules: lifecycle transitions and period math.
 * No I/O here so the rules are unit-testable with a controlled clock.
 */

export const SUBSCRIPTION_TRANSITIONS: Readonly<Record<SubscriptionStatus, readonly SubscriptionStatus[]>> = {
  pending: ['trialing', 'active', 'canceled', 'expired'],
  trialing: ['active', 'canceled', 'expired'],
  past_due: ['active', 'canceled', 'expired'],
  active: ['past_due', 'canceled', 'expired'],
  canceled: ['active'],
  expired: [],
};

export function canTransition(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  if (from === to) return true;
  return SUBSCRIPTION_TRANSITIONS[from].includes(to);
}

export function isUsableStatus(status: SubscriptionStatus): boolean {
  return status === 'active' || status === 'trialing';
}

/**
 * Closed commercial module → operational capability projection.
 *
 * A module is a contract term; the capability is the operational switch the
 * tenant routes check. Unknown module keys grant nothing. This is the single
 * mapping used by both the commercial gate and entitlement provisioning, so
 * "what the plan sells" and "what the tenant row gets" cannot drift.
 */
export const PLAN_MODULE_CAPABILITIES = ['inventory', 'catalog'] as const;

export function isPlanModuleCapability(key: string): key is (typeof PLAN_MODULE_CAPABILITIES)[number] {
  return PLAN_MODULE_CAPABILITIES.some((capability) => capability === key);
}

export interface PlanEntitlementLike {
  kind: string;
  capability: string | null;
  moduleKey: string | null;
}

/** Capability keys a plan version contracts, including module projections. */
export function capabilityKeysFromEntitlements(
  entitlements: readonly PlanEntitlementLike[],
): TenantCapabilityKey[] {
  const keys = new Set<TenantCapabilityKey>();
  for (const entitlement of entitlements) {
    if (
      entitlement.kind === 'capability' &&
      entitlement.capability !== null &&
      isTenantCapabilityKey(entitlement.capability)
    ) {
      keys.add(entitlement.capability);
    }
    if (entitlement.kind === 'module' && entitlement.moduleKey !== null &&
        isPlanModuleCapability(entitlement.moduleKey)) {
      keys.add(entitlement.moduleKey);
    }
  }
  return [...keys].sort();
}

/** Calendar period end in UTC: monthly = +1 month, annual = +12 months. */
export function periodEnd(start: Date, period: BillingPeriodValue): Date {
  const end = new Date(start.getTime());
  if (period === 'monthly') end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 12);
  return end;
}

/** Deterministic internal document folio (not a fiscal identifier). */
export function invoiceFolio(date: Date, sequence: number): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `NC-${y}${m}-${String(sequence).padStart(6, '0')}`;
}

/** Exact minor-unit formatting without floating point: "49900" -> "499.00". */
export function formatMinorUnits(amountMinor: bigint): string {
  const negative = amountMinor < 0n;
  const abs = negative ? -amountMinor : amountMinor;
  const whole = abs / 100n;
  const cents = abs % 100n;
  return `${negative ? '-' : ''}${whole.toString()}.${cents.toString().padStart(2, '0')}`;
}
