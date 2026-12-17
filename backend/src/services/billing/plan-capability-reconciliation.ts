import type { Prisma } from '@prisma/client';
import { enqueueAuthorizationInvalidation } from '../authorization/authorization-invalidation.service';
import { writeBillingAudit } from './billing-audit';
import { capabilityKeysFromEntitlements, PLAN_MODULE_CAPABILITIES } from './billing.domain';

// Preserve Phase 4 checkout behavior for existing workspace features.
// These are never reconciled during assignment or renewal.
const CHECKOUT_WORKSPACE_CAPABILITIES = [
  'crm', 'tickets', 'campaigns', 'templates', 'messaging_read',
  'messaging_inbound', 'messaging_media', 'messaging_realtime',
] as const;

/** Reconcile only commercial-owned rows. The tenant lock also covers missing rows. */
export async function reconcilePlanCapabilities(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    planVersionId: string;
    accountableUserId: string;
    includeCheckoutCapabilities?: boolean;
    reason: string;
  },
): Promise<void> {
  const { tenantId, planVersionId } = input;
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
  const entitlements = await tx.planEntitlement.findMany({
    where: { planVersionId },
    select: { kind: true, capability: true, moduleKey: true },
  });
  const desired = new Set(capabilityKeysFromEntitlements(entitlements));
  const scope = input.includeCheckoutCapabilities
    ? [...PLAN_MODULE_CAPABILITIES, ...CHECKOUT_WORKSPACE_CAPABILITIES]
    : [...PLAN_MODULE_CAPABILITIES];
  const rows = await tx.tenantCapability.findMany({
    where: { tenantId, capability: { in: scope } },
    select: { capability: true, enabled: true, source: true },
  });
  const current = new Map(rows.map((row) => [row.capability, row]));
  const now = new Date();

  for (const capability of scope) {
    const row = current.get(capability);
    const enabled = desired.has(capability);
    const previousEnabled = row?.enabled === true;
    if (row?.source === 'administrative' || previousEnabled === enabled) continue;

    const state = {
      source: 'plan' as const,
      enabled,
      enabledAt: enabled ? now : null,
      enabledBy: enabled ? input.accountableUserId : null,
      reason: input.reason,
    };
    await tx.tenantCapability.upsert({
      where: { tenantId_capability: { tenantId, capability } },
      create: { tenantId, capability, ...state },
      update: state,
    });
    const targetId = `${tenantId}:${capability}`;
    await writeBillingAudit(tx, {
      action: 'tenant.capability.plan_reconciled',
      targetType: 'TenantCapability',
      targetId,
      metadata: {
        tenantId, capability, source: 'plan', planVersionId, previousEnabled, enabled,
        reason: input.reason,
      },
    });
    await enqueueAuthorizationInvalidation(tx, {
      subject: 'capability',
      subjectId: targetId,
      tenantId,
      reason: 'capability.changed',
    });
  }
}
