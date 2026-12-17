import type { PrismaClient } from '@prisma/client';
import {
  TENANT_CAPABILITY_KEYS,
  type TenantCapabilityKey,
} from '../tenants/tenant-capability.catalog';
import { capabilityKeysFromEntitlements, isUsableStatus } from './billing.domain';

/**
 * Commercial authorization (Phase 4), evaluated ALONGSIDE the existing chain
 * (tenant status → membership → capability → permission → global gate →
 * budget). It never replaces RBAC and never grants anything by itself:
 *
 * - `legacyCommercialExempt` tenants keep today's behavior until a
 *   subscription is explicitly assigned (transitional policy, Phase 4 §10).
 * - Incorporated tenants need a usable subscription (active/trialing inside
 *   its period) whose plan version includes the capability entitlement.
 * - An entitlement never opens a global gate. Availability still requires a
 *   capability row provisioned by billing or enabled by platform administration.
 */

export interface CommercialCapabilityGate {
  isBlocked(tenantId: string, capability: TenantCapabilityKey, tx?: Db): Promise<boolean>;
  blockedCapabilities(tenantId: string): Promise<ReadonlySet<TenantCapabilityKey>>;
}

export interface CommercialAccessEvaluation {
  mode: 'exempt' | 'allowed' | 'denied';
  reason: string;
  subscriptionStatus: string | null;
  entitledCapabilities: TenantCapabilityKey[];
  limits: Array<{ limitKey: string; limitValue: string }>;
  modules: string[];
}

type Db = Pick<PrismaClient, 'tenant' | 'subscription'>;

const ALL_CAPABILITIES = new Set<TenantCapabilityKey>(TENANT_CAPABILITY_KEYS);

export async function evaluateCommercialAccess(
  prisma: Db,
  tenantId: string,
  now: Date = new Date(),
): Promise<CommercialAccessEvaluation> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { legacyCommercialExempt: true },
  });
  if (!tenant || tenant.legacyCommercialExempt) {
    return {
      mode: 'exempt',
      reason: 'legacy_tenant_not_yet_commercially_incorporated',
      subscriptionStatus: null,
      entitledCapabilities: [...TENANT_CAPABILITY_KEYS],
      limits: [],
      modules: [],
    };
  }

  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    include: {
      planVersion: { include: { entitlements: true } },
    },
  });
  if (!subscription) {
    return {
      mode: 'denied',
      reason: 'subscription_required',
      subscriptionStatus: null,
      entitledCapabilities: [],
      limits: [],
      modules: [],
    };
  }

  // One closed projection shared with entitlement provisioning: direct
  // capability entitlements plus functional module entitlements.
  const entitled = capabilityKeysFromEntitlements(subscription.planVersion.entitlements);
  const limits = subscription.planVersion.entitlements
    .filter((e) => e.kind === 'limit' && e.limitKey !== null)
    .map((e) => ({ limitKey: e.limitKey as string, limitValue: (e.limitValue ?? 0n).toString() }));
  const modules = subscription.planVersion.entitlements
    .filter((e) => e.kind === 'module' && e.moduleKey !== null)
    .map((e) => e.moduleKey as string);

  const inPeriod = subscription.currentPeriodEnd.getTime() > now.getTime();
  const usable = isUsableStatus(subscription.status) && inPeriod;
  if (!usable) {
    return {
      mode: 'denied',
      reason:
        subscription.status === 'canceled' || subscription.status === 'expired'
          ? 'subscription_inactive'
          : 'subscription_not_usable',
      subscriptionStatus: subscription.status,
      entitledCapabilities: entitled,
      limits,
      modules,
    };
  }
  return {
    mode: 'allowed',
    reason: 'subscription_active_with_entitlements',
    subscriptionStatus: subscription.status,
    entitledCapabilities: entitled,
    limits,
    modules,
  };
}

export function createCommercialCapabilityGate(prisma: Db): CommercialCapabilityGate {
  const blocked = async (tenantId: string, db: Db = prisma): Promise<ReadonlySet<TenantCapabilityKey>> => {
    const evaluation = await evaluateCommercialAccess(db, tenantId);
    if (evaluation.mode === 'exempt') return new Set();
    if (evaluation.mode === 'denied') return ALL_CAPABILITIES;
    const entitled = new Set(evaluation.entitledCapabilities);
    return new Set(TENANT_CAPABILITY_KEYS.filter((key) => !entitled.has(key)));
  };
  return {
    async isBlocked(tenantId, capability, tx) {
      return (await blocked(tenantId, tx)).has(capability);
    },
    async blockedCapabilities(tenantId) {
      return blocked(tenantId);
    },
  };
}
