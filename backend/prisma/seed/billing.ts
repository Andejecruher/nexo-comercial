import type { PlanPrice, PrismaClient, Tenant } from '@prisma/client';
import { PLAN_MODULE_CAPABILITIES, periodEnd } from '../../src/services/billing/billing.domain';
import { reconcilePlanCapabilities } from '../../src/services/billing/plan-capability-reconciliation';
import { TENANT_CAPABILITY } from '../../src/services/tenants/tenant-capability.catalog';
import { counts } from './accounts';
import { day, namespace, seedId, tenants, userEmail } from './dataset';
import type { TenantKey } from './dataset';
import { SeedError } from './policy';

const workspace = [
  TENANT_CAPABILITY.crm, TENANT_CAPABILITY.tickets, TENANT_CAPABILITY.campaigns,
  TENANT_CAPABILITY.templates, TENANT_CAPABILITY.messagingRead,
  TENANT_CAPABILITY.messagingRealtime,
] as const;
const plans = {
  basic: { name: 'Básico', amount: 49_900n, users: 5, modules: [] },
  professional: { name: 'Profesional', amount: 149_900n, users: 25, modules: PLAN_MODULE_CAPABILITIES },
  enterprise: { name: 'Empresarial', amount: 499_900n, users: 100, modules: PLAN_MODULE_CAPABILITIES },
} as const;
type PlanKey = keyof typeof plans;
const planFor: Record<TenantKey, PlanKey> = {
  alfa: 'professional', beta: 'enterprise', gamma: 'basic', delta: 'basic',
};

export function seedClock(env: NodeJS.ProcessEnv) {
  if (!env.NEXO_SEED_REFERENCE_DATE) return new Date();
  const date = new Date(`${env.NEXO_SEED_REFERENCE_DATE}T12:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== env.NEXO_SEED_REFERENCE_DATE) {
    throw new SeedError('NEXO_SEED_REFERENCE_DATE must be a valid YYYY-MM-DD date.');
  }
  return date;
}

export async function seedPlans(prisma: PrismaClient, actorId: string, reference: Date) {
  const result = counts();
  for (const key of Object.keys(plans) as PlanKey[]) {
    const id = seedId('plan', key);
    if (await prisma.plan.findUnique({ where: { id } })) {
      result.reused++;
      continue;
    }
    const spec = plans[key];
    await prisma.$transaction(async (tx) => {
      await tx.plan.create({
        data: {
          id, name: `${spec.name} · Demo`, slug: `${namespace}-${key}`,
          description: 'Synthetic local pricing in MXN.', status: 'draft',
          isPublic: true, sortOrder: spec.users, createdBy: actorId,
        },
      });
      const planVersionId = seedId('plan-version', key);
      await tx.planVersion.create({
        data: { id: planVersionId, planId: id, version: 1, createdBy: actorId },
      });
      await tx.planPrice.create({
        data: { id: seedId('plan-price', key), planVersionId, billingPeriod: 'monthly', currency: 'MXN', amountMinor: spec.amount },
      });
      await tx.planEntitlement.createMany({
        data: [
          ...workspace.map((capability) => ({ planVersionId, capability, kind: 'capability' as const })),
          ...spec.modules.map((moduleKey) => ({ planVersionId, moduleKey, kind: 'module' as const })),
          { planVersionId, kind: 'limit', limitKey: 'users', limitValue: spec.users },
        ],
      });
      await tx.planVersion.update({
        where: { id: planVersionId }, data: { status: 'published', publishedAt: reference },
      });
      await tx.plan.update({ where: { id }, data: { status: 'published' } });
    });
    result.created++;
  }
  return result;
}

function checkoutData(price: PlanPrice, key: TenantKey, reference: Date, paid: boolean) {
  const suffix = paid ? 'approved' : 'rejected';
  return {
    id: seedId('checkout', key, suffix), idempotencyKey: `${namespace}-${key}-${suffix}`,
    planVersionId: price.planVersionId, planPriceId: price.id, amountMinor: price.amountMinor,
    currency: price.currency, billingPeriod: price.billingPeriod,
    companyName: paid ? tenants[key].name : 'Rejected synthetic checkout',
    slug: `${namespace}-${key}-${suffix}`, contactEmail: userEmail(`checkout.${key}`),
    ownerFullName: 'Synthetic local customer', timezone: 'America/Mexico_City', tenantCurrency: 'MXN',
    primaryColor: tenants[key].color, secondaryColor: '#0F172A',
    expiresAt: new Date(reference.getTime() + 30 * 60_000), createdAt: reference,
    status: paid ? 'paid' as const : 'failed' as const,
    payment: {
      create: {
        id: seedId('payment', key, suffix), provider: 'fake' as const,
        providerPaymentId: `${namespace}-${key}-${suffix}`, amountMinor: price.amountMinor,
        currency: price.currency, status: paid ? 'approved' as const : 'rejected' as const,
        createdAt: reference,
      },
    },
  };
}

export async function seedSubscription(
  prisma: PrismaClient, key: TenantKey, tenant: Tenant, actorId: string, reference: Date,
) {
  if (await prisma.subscription.findUnique({ where: { tenantId: tenant.id } })) return false;
  const { issueBillingInvoice } = await import('../../src/services/billing/billing-subscriptions.service');
  const price = await prisma.planPrice.findUniqueOrThrow({
    where: { id: seedId('plan-price', planFor[key]) }, include: { planVersion: true },
  });
  if (price.planVersion.status !== 'published') {
    throw new SeedError(`The initial plan for ${key} is no longer published.`);
  }
  const expired = key === 'gamma';
  const start = new Date(reference.getTime() - (expired ? 60 : 2) * day);
  const end = periodEnd(start, price.billingPeriod);
  const priorStart = new Date(start);
  priorStart.setUTCMonth(priorStart.getUTCMonth() - 1);
  const status = expired ? 'expired' : 'active';
  await prisma.$transaction(async (tx) => {
    const checkout = await tx.checkoutSession.create({
      data: { ...checkoutData(price, key, key === 'alfa' ? priorStart : start, true),
        tenantId: tenant.id, slug: tenant.slug, contactEmail: tenant.contactEmail },
      include: { payment: true },
    });
    const sub = await tx.subscription.create({
      data: {
        id: seedId('subscription', key), tenantId: tenant.id,
        planVersionId: price.planVersionId, planPriceId: price.id, checkoutSessionId: checkout.id,
        status, currentPeriodStart: start, currentPeriodEnd: end, cancelAtPeriodEnd: key === 'beta',
        events: { create: [
          { kind: 'activated', toStatus: 'active', actorId, createdAt: checkout.createdAt, metadata: { synthetic: true } },
          ...(key === 'alfa' ? [{ kind: 'renewed' as const, fromStatus: 'active' as const, toStatus: 'active' as const, actorId, createdAt: start, metadata: { synthetic: true } }] : []),
          ...(key === 'beta' ? [{ kind: 'cancel_at_period_end_scheduled' as const, fromStatus: 'active' as const, toStatus: 'active' as const, actorId, createdAt: reference, metadata: { synthetic: true } }] : []),
          ...(expired ? [{ kind: 'expired' as const, fromStatus: 'active' as const, toStatus: 'expired' as const, actorId, createdAt: end, metadata: { synthetic: true } }] : []),
        ] },
      },
    });
    await tx.paymentEvent.create({ data: {
      provider: 'fake', providerEventId: `${namespace}-${key}-payment-approved`, eventType: 'payment_approved',
      outcome: 'applied', paymentId: checkout.payment!.id, checkoutSessionId: checkout.id,
      amountMinor: price.amountMinor, currency: price.currency, receivedAt: checkout.createdAt,
    } });
    await issueBillingInvoice(tx, {
      tenantId: tenant.id, subscriptionId: sub.id, paymentId: checkout.payment!.id,
      periodStart: checkout.createdAt, periodEnd: key === 'alfa' ? start : end, amountMinor: price.amountMinor,
      currency: price.currency, description: `${plans[planFor[key]].name} · Local simulated payment`,
    });
    if (key === 'alfa') {
      await tx.paymentEvent.create({ data: {
        provider: 'fake', providerEventId: `${namespace}-${key}-renewal-approved`, eventType: 'renewal_approved',
        outcome: 'applied', subscriptionId: sub.id, amountMinor: price.amountMinor,
        currency: price.currency, receivedAt: start,
      } });
      await issueBillingInvoice(tx, {
        tenantId: tenant.id, subscriptionId: sub.id, periodStart: start, periodEnd: end,
        amountMinor: price.amountMinor, currency: price.currency,
        description: 'Local simulated renewal',
      });
    }
    await reconcilePlanCapabilities(tx, {
      tenantId: tenant.id, planVersionId: price.planVersionId,
      accountableUserId: actorId, includeCheckoutCapabilities: true, reason: 'Synthetic local checkout snapshot',
    });
    if (key === 'beta') {
      await tx.tenantCapability.create({
        data: { tenantId: tenant.id, capability: TENANT_CAPABILITY.messagingInbound,
          enabled: false, source: 'administrative', reason: 'Synthetic disabled capability scenario' },
      });
    }
    if (key === 'gamma') {
      const rejected = await tx.checkoutSession.create({
        data: checkoutData(price, key, start, false), include: { payment: true },
      });
      await tx.paymentEvent.create({ data: {
        provider: 'fake', providerEventId: `${namespace}-${key}-payment-rejected`, eventType: 'payment_rejected',
        outcome: 'applied', paymentId: rejected.payment!.id, checkoutSessionId: rejected.id,
        amountMinor: price.amountMinor, currency: price.currency, receivedAt: start,
      } });
    }
  });
  return true;
}
