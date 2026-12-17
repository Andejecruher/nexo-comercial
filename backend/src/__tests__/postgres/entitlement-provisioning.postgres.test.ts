import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient, type TenantCapabilityKey } from '@prisma/client';
import { TenantBrandingRepository, TenantRepository, UserRepository } from '../../repositories';
import {
  TENANT_OWNER_EXCLUDED_PERMISSION_SLUGS,
  TENANT_OWNER_PERMISSION_SLUGS,
  tenantMemberHasPermission,
} from '../../repositories/tenant-membership.repository';
import { CheckoutService } from '../../services/billing/checkout.service';
import { BillingSubscriptionsService } from '../../services/billing/billing-subscriptions.service';
import { createCommercialCapabilityGate } from '../../services/billing/commercial-access';
import { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';

/**
 * Phase 7.1 (P1-01) over real PostgreSQL.
 *
 * Reproduces the original gap (a plan module entitlement never created the
 * operational capability row), then verifies idempotent provisioning,
 * lifecycle convergence, administrative-suspension preservation, isolation and
 * the unchanged authorization boundaries.
 */

const prisma = new PrismaService();
const prefix = `entitlement-${randomUUID()}`;
const adminId = randomUUID();
const adminEmail = `${prefix}-admin@example.test`;
const tenantIds: string[] = [];
const planIds: string[] = [];

let root: string;
let provisioning: TenantProvisioningService;
let checkout: CheckoutService;
let subscriptions: BillingSubscriptionsService;
let capabilities: TenantCapabilityService;

interface PurchasedPlan {
  planId: string;
  versionId: string;
  priceId: string;
}

interface Purchase {
  checkoutId: string;
  tenantId: string;
  providerEventId: string;
  providerPaymentId: string;
  amountMinor: bigint;
  currency: string;
}

async function createPublishedPlan(input: {
  slug: string;
  capabilities: TenantCapabilityKey[];
  modules: string[];
  annual?: boolean;
}): Promise<PurchasedPlan> {
  const plan = await prisma.plan.create({
    data: {
      slug: `${prefix}-${input.slug}`,
      name: `Plan ${input.slug}`,
      status: 'published',
      isPublic: true,
      createdBy: adminId,
    },
  });
  planIds.push(plan.id);
  const version = await prisma.planVersion.create({
    data: {
      planId: plan.id,
      version: 1,
      status: 'published',
      publishedAt: new Date(),
      createdBy: adminId,
    },
  });
  const price = await prisma.planPrice.create({
    data: {
      planVersionId: version.id,
      billingPeriod: input.annual ? 'annual' : 'monthly',
      currency: 'MXN',
      amountMinor: input.annual ? 499000n : 49900n,
    },
  });
  for (const capability of input.capabilities) {
    await prisma.planEntitlement.create({
      data: {
        planVersionId: version.id,
        kind: 'capability',
        capability,
      },
    });
  }
  for (const moduleKey of input.modules) {
    await prisma.planEntitlement.create({
      data: { planVersionId: version.id, kind: 'module', moduleKey },
    });
  }
  await prisma.planEntitlement.create({
    data: {
      planVersionId: version.id,
      kind: 'limit',
      limitKey: 'users',
      limitValue: 5n,
    },
  });
  return { planId: plan.id, versionId: version.id, priceId: price.id };
}

async function createCheckout(slug: string, priceId: string, key = `${prefix}-${slug}`) {
  return checkout.createCheckout(
    {
      planPriceId: priceId,
      registration: {
        name: `Company ${slug}`,
        slug: `${prefix}-${slug}`,
        contactEmail: `${prefix}-${slug}-owner@example.test`,
        ownerFullName: 'Owner Provisioning',
        timezone: 'America/Mexico_City',
        currency: 'MXN',
        primaryColor: '#2563EB',
        secondaryColor: '#0F172A',
      },
    },
    key,
  );
}

async function paymentEvent(checkoutId: string, outcome: 'approved' | 'pending' | 'rejected' = 'approved') {
  const row = await prisma.checkoutSession.findUniqueOrThrow({ where: { id: checkoutId } });
  return {
    provider: 'fake' as const,
    providerEventId: `${prefix}-evt-${randomUUID()}`,
    providerPaymentId: `${prefix}-pay-${randomUUID()}`,
    eventType:
      outcome === 'approved'
        ? 'payment_approved'
        : outcome === 'rejected'
          ? 'payment_rejected'
          : 'payment_pending',
    amountMinor: row.amountMinor,
    currency: row.currency,
    checkoutSessionId: checkoutId,
  } as const;
}

async function pay(checkoutId: string, outcome: 'approved' | 'pending' | 'rejected' = 'approved') {
  const event = await paymentEvent(checkoutId, outcome);
  await checkout.processPaymentEvent(event);
  return event;
}

async function buy(slug: string, plan: PurchasedPlan): Promise<Purchase> {
  const created = await createCheckout(slug, plan.priceId);
  const paid = await pay(created.id);
  const fresh = await prisma.checkoutSession.findUniqueOrThrow({ where: { id: created.id } });
  if (!fresh.tenantId) throw new Error('checkout did not provision a tenant');
  tenantIds.push(fresh.tenantId);
  return {
    checkoutId: created.id,
    tenantId: fresh.tenantId,
    providerEventId: paid.providerEventId,
    providerPaymentId: paid.providerPaymentId,
    amountMinor: paid.amountMinor,
    currency: paid.currency,
  };
}

async function capabilityRow(tenantId: string, capability: TenantCapabilityKey) {
  return prisma.tenantCapability.findUnique({
    where: { tenantId_capability: { tenantId, capability } },
  });
}

async function activateOwner(tenantId: string) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  await prisma.user.update({ where: { id: tenant.ownerId! }, data: { isActive: true } });
  await prisma.tenantMembership.updateMany({
    where: { tenantId, userId: tenant.ownerId! },
    data: { status: 'active', joinedAt: new Date() },
  });
  await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
  return tenant.ownerId!;
}

async function endCurrentPeriod(subscriptionId: string) {
  const now = Date.now();
  await prisma.subscription.update({
    where: { id: subscriptionId },
    data: {
      currentPeriodStart: new Date(now - 86_400_000),
      currentPeriodEnd: new Date(now - 1000),
    },
  });
}

let planA: PurchasedPlan;
let planB: PurchasedPlan;
let alpha: Purchase;
let beta: Purchase;
let alphaSubscriptionId: string;

beforeAll(async () => {
  await prisma.user.create({
    data: {
      id: adminId,
      email: adminEmail,
      hashedPassword: 'unused',
      fullName: 'Entitlement Admin',
      isActive: true,
    },
  });
  root = await mkdtemp(path.join(tmpdir(), 'entitlement-'));
  const storage = new LocalTenantLogoStorage(root, 'http://api.test');
  const logo = new TenantLogoService(storage, new TenantBrandingRepository(prisma));
  provisioning = new TenantProvisioningService(
    new TenantRepository(prisma),
    new UserRepository(prisma),
    logo,
  );
  checkout = new CheckoutService(prisma, provisioning);
  subscriptions = new BillingSubscriptionsService(prisma);
  capabilities = new TenantCapabilityService(prisma, {}, createCommercialCapabilityGate(prisma));
  planA = await createPublishedPlan({
    slug: 'with-modules',
    capabilities: ['crm', 'tickets', 'inventory', 'ai_execution', 'workflows_execution',
      'external_tools', 'messaging_outbound', 'provider_reconciliation', 'human_approval'],
    modules: ['inventory', 'catalog'],
  });
  planB = await createPublishedPlan({
    slug: 'without-modules',
    capabilities: ['crm'],
    modules: [],
    annual: true,
  });
}, 60_000);

afterAll(async () => {
  const tenantFilter = { in: tenantIds };
  await prisma.authorizationInvalidationEvent.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.billingInvoiceItem.deleteMany({ where: { invoice: { tenantId: tenantFilter } } });
  await prisma.billingInvoice.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.subscriptionEvent.deleteMany({ where: { subscription: { tenantId: tenantFilter } } });
  await prisma.subscription.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.paymentEvent.deleteMany({
    where: {
      OR: [
        { providerEventId: { startsWith: prefix } },
        { checkoutSession: { idempotencyKey: { startsWith: prefix } } },
      ],
    },
  });
  await prisma.payment.deleteMany({
    where: { checkoutSession: { idempotencyKey: { startsWith: prefix } } },
  });
  await prisma.checkoutSession.deleteMany({ where: { idempotencyKey: { startsWith: prefix } } });
  await prisma.tenantCapability.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.tenantMembershipRole.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.tenantMembership.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.tenantRole.deleteMany({ where: { tenantId: tenantFilter } });
  await prisma.userInvitation.deleteMany({ where: { user: { email: { startsWith: prefix } } } });
  await prisma.tenantBranding.deleteMany({ where: { tenantId: tenantFilter } });
  for (const tenantId of tenantIds) {
    await prisma.auditLog.deleteMany({ where: { targetId: { startsWith: tenantId } } });
  }
  await prisma.auditLog.deleteMany({ where: { actorId: adminId } });
  await prisma.tenant.deleteMany({ where: { id: tenantFilter } });
  if (planIds.length > 0) {
    await prisma.planEntitlement.deleteMany({ where: { planVersion: { planId: { in: planIds } } } });
    await prisma.planPrice.deleteMany({ where: { planVersion: { planId: { in: planIds } } } });
    await prisma.planVersion.deleteMany({ where: { planId: { in: planIds } } });
    await prisma.plan.deleteMany({ where: { id: { in: planIds } } });
  }
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  if (root) await rm(root, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe('Phase 7.1 entitlement provisioning (PostgreSQL)', () => {
  test('P1-01 reproduction: a contracted inventory/catalog module creates its operational capability', async () => {
    alpha = await buy('alpha', planA);
    // A paid self-service checkout leaves the company operational: no
    // SUPER_ADMIN activation is required (the owner membership still gates).
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenantId } })).status).toBe('active');
    const inventory = await capabilityRow(alpha.tenantId, 'inventory');
    const catalog = await capabilityRow(alpha.tenantId, 'catalog');
    const crm = await capabilityRow(alpha.tenantId, 'crm');
    const campaigns = await capabilityRow(alpha.tenantId, 'campaigns');

    expect(inventory).toMatchObject({ enabled: true, source: 'plan' });
    expect(catalog).toMatchObject({ enabled: true, source: 'plan' });
    expect(crm).toMatchObject({ enabled: true, source: 'plan' });
    expect(campaigns).toBeNull();
    expect(await prisma.tenantCapability.findMany({
      where: { tenantId: alpha.tenantId },
      select: { capability: true },
    })).toEqual(expect.arrayContaining([
      { capability: 'inventory' }, { capability: 'catalog' }, { capability: 'crm' }, { capability: 'tickets' },
    ]));
    expect(await prisma.tenantCapability.count({ where: { tenantId: alpha.tenantId } })).toBe(4);

    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: alpha.tenantId } });
    alphaSubscriptionId = subscription.id;
    expect(subscription.status).toBe('active');
    await expect(capabilities.isEnabledForTenant(alpha.tenantId, 'inventory')).resolves.toBe(true);
    await expect(capabilities.isEnabledForTenant(alpha.tenantId, 'catalog')).resolves.toBe(true);
  });

  test('a plan without those modules leaves them inaccessible', async () => {
    beta = await buy('beta', planB);
    expect(await capabilityRow(beta.tenantId, 'inventory')).toBeNull();
    expect(await capabilityRow(beta.tenantId, 'catalog')).toBeNull();
    await expect(capabilities.isEnabledForTenant(beta.tenantId, 'inventory')).resolves.toBe(false);
    const gate = createCommercialCapabilityGate(prisma);
    await expect(gate.isBlocked(beta.tenantId, 'inventory')).resolves.toBe(true);
  });

  test('the Owner policy never bypasses a module the plan did not contract', async () => {
    const planC = await createPublishedPlan({
      slug: 'owner-without-modules',
      capabilities: ['crm'],
      modules: [],
    });
    const purchase = await buy('owner-without-modules', planC);
    const ownerId = await activateOwner(purchase.tenantId);

    // RBAC is present by policy…
    for (const slug of [
      'tenant.inventory.read',
      'tenant.inventory.movements.manage',
      'tenant.catalog.read',
      'tenant.catalog.publish',
    ]) {
      await expect(tenantMemberHasPermission(prisma, purchase.tenantId, ownerId, slug)).resolves.toBe(true);
    }
    // …but the non-contracted module stays blocked by the commercial gate.
    expect(await capabilityRow(purchase.tenantId, 'inventory')).toBeNull();
    expect(await capabilityRow(purchase.tenantId, 'catalog')).toBeNull();
    await expect(capabilities.isEnabledForTenant(purchase.tenantId, 'inventory')).resolves.toBe(false);
    await expect(createCommercialCapabilityGate(prisma).isBlocked(purchase.tenantId, 'catalog')).resolves.toBe(true);
  });

  test('pending and rejected payments never create or enable a tenant', async () => {
    const pending = await createCheckout('pending', planA.priceId);
    await pay(pending.id, 'pending');
    expect((await prisma.checkoutSession.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('pending');
    expect(await prisma.tenant.findUnique({ where: { slug: `${prefix}-pending` } })).toBeNull();

    const rejected = await createCheckout('rejected', planA.priceId);
    await pay(rejected.id, 'rejected');
    expect((await prisma.checkoutSession.findUniqueOrThrow({ where: { id: rejected.id } })).status).toBe('failed');
    expect(await prisma.tenant.findUnique({ where: { slug: `${prefix}-rejected` } })).toBeNull();
  });

  test('the client cannot add modules or entitlements from the checkout payload', async () => {
    await expect(
      checkout.createCheckout(
        {
          planPriceId: planB.priceId,
          registration: {
            name: 'Tampered Co',
            slug: `${prefix}-tampered`,
            contactEmail: `${prefix}-tampered@example.test`,
            ownerFullName: 'Tampered Owner',
          },
          modules: ['inventory', 'catalog'],
          entitlements: [{ kind: 'module', moduleKey: 'inventory' }],
        },
        `${prefix}-tamper-key`,
      ),
    ).rejects.toThrow();
    expect(await prisma.checkoutSession.findUnique({ where: { idempotencyKey: `${prefix}-tamper-key` } })).toBeNull();
  });

  test('a payment replay duplicates neither capabilities nor reconciliation audit', async () => {
    const beforeRows = await prisma.tenantCapability.count({ where: { tenantId: alpha.tenantId } });
    const beforeAudit = await prisma.auditLog.count({
      where: { action: 'tenant.capability.plan_reconciled', targetId: { startsWith: alpha.tenantId } },
    });
    const replay = await checkout.processPaymentEvent({
      provider: 'fake',
      providerEventId: alpha.providerEventId,
      providerPaymentId: alpha.providerPaymentId,
      eventType: 'payment_approved',
      amountMinor: alpha.amountMinor,
      currency: alpha.currency,
      checkoutSessionId: alpha.checkoutId,
    });
    expect(replay.outcome).toBe('duplicate');
    expect(await prisma.tenantCapability.count({ where: { tenantId: alpha.tenantId } })).toBe(beforeRows);
    expect(
      await prisma.auditLog.count({
        where: { action: 'tenant.capability.plan_reconciled', targetId: { startsWith: alpha.tenantId } },
      }),
    ).toBe(beforeAudit);
    expect(await prisma.subscription.count({ where: { tenantId: alpha.tenantId } })).toBe(1);
  });

  test('concurrent provisioning of one paid checkout produces exactly one activation', async () => {
    const created = await createCheckout('concurrent', planA.priceId);
    const event = await paymentEvent(created.id);
    const results = await Promise.all([
      checkout.processPaymentEvent(event),
      checkout.processPaymentEvent(event),
    ]);
    expect(results.map(({ outcome }) => outcome).sort()).toEqual(['applied', 'duplicate']);
    const { tenantId } = await prisma.checkoutSession.findUniqueOrThrow({ where: { id: created.id } });
    if (!tenantId) throw new Error('Expected a linked tenant');
    tenantIds.push(tenantId);

    expect(await prisma.tenant.count({ where: { slug: `${prefix}-concurrent` } })).toBe(1);
    expect(await prisma.subscription.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.billingInvoice.count({ where: { tenantId } })).toBe(1);
    expect(
      await prisma.subscriptionEvent.count({ where: { subscription: { tenantId }, kind: 'activated' } }),
    ).toBe(1);
    expect(await prisma.userInvitation.count({
      where: { user: { email: `${prefix}-concurrent-owner@example.test` } },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { action: 'tenant.capability.plan_reconciled', targetId: { startsWith: tenantId } },
    })).toBe(4);
    expect(await capabilityRow(tenantId, 'inventory')).toMatchObject({ enabled: true });
  });

  test('an activation write failure rolls everything back except payment, then a compatible replay recovers', async () => {
    const created = await createCheckout('recovery', planA.priceId);
    const event = await paymentEvent(created.id);
    const beforeAudit = await prisma.auditLog.count({ where: { action: 'tenant.capability.plan_reconciled' } });
    await prisma.$executeRaw`
      ALTER TABLE audit_logs ADD CONSTRAINT phase_71_activation_failure
      CHECK (action <> 'billing.subscription.activate') NOT VALID
    `;
    try {
      await expect(checkout.processPaymentEvent(event)).rejects.toThrow();
    } finally {
      await prisma.$executeRaw`ALTER TABLE audit_logs DROP CONSTRAINT phase_71_activation_failure`;
    }
    const checkoutState = () => prisma.checkoutSession.findUniqueOrThrow({ where: { id: created.id }, include: { payment: true } });
    expect(await checkoutState()).toMatchObject({ status: 'paid', tenantId: null, payment: { status: 'approved' } });
    expect(await prisma.tenant.findUnique({ where: { slug: `${prefix}-recovery` } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { email: `${prefix}-recovery-owner@example.test` } })).toBeNull();
    expect(await prisma.subscription.count({ where: { checkoutSessionId: created.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'tenant.capability.plan_reconciled' } })).toBe(beforeAudit);
    await expect(checkout.processPaymentEvent({ ...event, amountMinor: 1n })).resolves.toMatchObject({ outcome: 'duplicate' });
    expect((await checkoutState()).tenantId).toBeNull();
    await expect(checkout.processPaymentEvent(event)).resolves.toMatchObject({ outcome: 'duplicate' });
    const recovered = await checkoutState();
    if (!recovered.tenantId) throw new Error('Expected the replay to link a tenant');
    tenantIds.push(recovered.tenantId);
    expect(await prisma.paymentEvent.count({ where: { providerEventId: event.providerEventId } })).toBe(1);
    expect(await prisma.billingInvoice.count({ where: { tenantId: recovered.tenantId } })).toBe(1);
    expect(await capabilityRow(recovered.tenantId, 'catalog')).toMatchObject({ enabled: true, source: 'plan' });
  });

  test('a paid checkout never attaches to a tenant created through a different registration', async () => {
    const created = await createCheckout('separate', planA.priceId);
    const preexisting = await provisioning.provision({
      name: 'Separate Company',
      slug: `${prefix}-separate`,
      contactEmail: `${prefix}-separate-owner@example.test`,
      ownerFullName: 'Separate Owner',
    });
    tenantIds.push(preexisting.tenant.id);
    await expect(pay(created.id)).rejects.toMatchObject({ code: 'OWNER_EMAIL_IN_USE' });
    expect(await prisma.subscription.count({ where: { tenantId: preexisting.tenant.id } })).toBe(0);
    expect(await prisma.tenantCapability.count({ where: { tenantId: preexisting.tenant.id } })).toBe(0);
    expect(await prisma.checkoutSession.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ tenantId: null });
  });

  test('renewal converges the plan and never overwrites an administrative suspension', async () => {
    await activateOwner(alpha.tenantId);
    const before = await prisma.auditLog.count({
      where: { action: 'tenant.capability.plan_reconciled', targetId: { startsWith: alpha.tenantId } },
    });
    await subscriptions.simulateRenewal(alphaSubscriptionId, { outcome: 'approved' }, adminId);
    expect(
      await prisma.auditLog.count({
        where: { action: 'tenant.capability.plan_reconciled', targetId: { startsWith: alpha.tenantId } },
      }),
    ).toBe(before);

    await capabilities.setEnabled({
      tenantId: alpha.tenantId,
      capability: 'inventory',
      enabled: false,
      actorUserId: adminId,
      reason: 'security suspension',
    });
    expect(await capabilityRow(alpha.tenantId, 'inventory')).toMatchObject({
      enabled: false,
      source: 'administrative',
    });

    await subscriptions.simulateRenewal(alphaSubscriptionId, { outcome: 'approved' }, adminId);
    expect(await capabilityRow(alpha.tenantId, 'inventory')).toMatchObject({
      enabled: false,
      source: 'administrative',
    });
    expect(await capabilityRow(alpha.tenantId, 'catalog')).toMatchObject({ enabled: true, source: 'plan' });
    await expect(capabilities.isEnabledForTenant(alpha.tenantId, 'inventory')).resolves.toBe(false);
  });

  test('a plan change is deterministic: downgrade disables plan rows, upgrade re-enables only plan rows', async () => {
    await subscriptions.schedulePlanChange(alphaSubscriptionId, { planPriceId: planB.priceId }, adminId);
    await expect(subscriptions.simulateRenewal(alphaSubscriptionId, { outcome: 'approved' }, adminId))
      .rejects.toMatchObject({ code: 'PLAN_CHANGE_NOT_DUE' });
    expect(await capabilityRow(alpha.tenantId, 'catalog')).toMatchObject({ enabled: true, source: 'plan' });
    await endCurrentPeriod(alphaSubscriptionId);
    const downgraded = await subscriptions.simulateRenewal(alphaSubscriptionId, { outcome: 'approved' }, adminId);
    expect(downgraded.planVersionId).toBe(planB.versionId);
    const expectedEnd = new Date(downgraded.currentPeriodStart);
    expectedEnd.setUTCMonth(expectedEnd.getUTCMonth() + 12);
    expect(downgraded.currentPeriodEnd).toEqual(expectedEnd);
    const invoice = await prisma.billingInvoice.findFirstOrThrow({
      where: { subscriptionId: alphaSubscriptionId, periodEnd: expectedEnd },
    });
    expect(invoice.totalMinor).toBe(499000n);

    expect(await capabilityRow(alpha.tenantId, 'catalog')).toMatchObject({ enabled: false, source: 'plan' });
    expect(await capabilityRow(alpha.tenantId, 'tickets')).toMatchObject({ enabled: true, source: 'plan' });
    await expect(capabilities.isEnabledForTenant(alpha.tenantId, 'tickets')).resolves.toBe(false);
    expect(await capabilityRow(alpha.tenantId, 'crm')).toMatchObject({ enabled: true, source: 'plan' });
    // Administrative suspension survives a downgrade and a later upgrade.
    expect(await capabilityRow(alpha.tenantId, 'inventory')).toMatchObject({
      enabled: false,
      source: 'administrative',
    });

    await subscriptions.schedulePlanChange(alphaSubscriptionId, { planPriceId: planA.priceId }, adminId);
    await endCurrentPeriod(alphaSubscriptionId);
    await subscriptions.simulateRenewal(alphaSubscriptionId, { outcome: 'approved' }, adminId);
    expect(await capabilityRow(alpha.tenantId, 'catalog')).toMatchObject({ enabled: true, source: 'plan' });
    expect(await capabilityRow(alpha.tenantId, 'tickets')).toMatchObject({ enabled: true, source: 'plan' });
    expect(await capabilityRow(alpha.tenantId, 'inventory')).toMatchObject({
      enabled: false,
      source: 'administrative',
    });
  });

  test('a suspended tenant loses workspace context and regains it after reactivation', async () => {
    const ownerId = await activateOwner(beta.tenantId);
    const logo = new TenantLogoService(new LocalTenantLogoStorage(root, 'http://api.test'), new TenantBrandingRepository(prisma));
    const contexts = new TenantContextService(prisma, logo, capabilities);
    await expect(contexts.resolveForUser(ownerId, beta.tenantId)).resolves.toMatchObject({ kind: 'tenant' });

    await prisma.tenant.update({ where: { id: beta.tenantId }, data: { status: 'suspended' } });
    await expect(contexts.resolveForUser(ownerId, beta.tenantId)).rejects.toMatchObject({
      code: 'TENANT_ACCESS_DENIED',
    });

    await prisma.tenant.update({ where: { id: beta.tenantId }, data: { status: 'active' } });
    await expect(contexts.resolveForUser(ownerId, beta.tenantId)).resolves.toMatchObject({ kind: 'tenant' });
  });

  test('an explicit disable races an upgrade safely, including when the module row was absent', async () => {
    const before = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: beta.tenantId } });
    await subscriptions.schedulePlanChange(before.id, { planPriceId: planA.priceId }, adminId);
    await endCurrentPeriod(before.id);
    await Promise.all([
      subscriptions.simulateRenewal(before.id, { outcome: 'approved' }, adminId),
      capabilities.setEnabled({ tenantId: beta.tenantId, capability: 'inventory', enabled: false, actorUserId: adminId }),
    ]);
    expect(await capabilityRow(beta.tenantId, 'inventory')).toMatchObject({
      enabled: false,
      source: 'administrative',
    });
    await expect(capabilities.setEnabled({
      tenantId: beta.tenantId, capability: 'inventory', enabled: false, actorUserId: adminId,
    })).resolves.toMatchObject({ changed: false });
    // Keep the Basic fixture commercially separate for the isolation assertion.
    await subscriptions.schedulePlanChange(before.id, { planPriceId: planB.priceId }, adminId);
    await endCurrentPeriod(before.id);
    await subscriptions.simulateRenewal(before.id, { outcome: 'approved' }, adminId);
  });

  test('tenants stay isolated and a capability never grants RBAC by itself', async () => {
    expect(await capabilityRow(alpha.tenantId, 'catalog')).not.toBeNull();
    expect(await capabilityRow(beta.tenantId, 'catalog')).toMatchObject({ enabled: false, source: 'plan' });
    await expect(capabilities.isEnabledForTenant(beta.tenantId, 'catalog')).resolves.toBe(false);

    const alphaTenant = await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenantId } });
    const ownerId = alphaTenant.ownerId!;
    // Phase 7.3: the initial Owner receives the closed, versioned allowlist.
    for (const slug of TENANT_OWNER_PERMISSION_SLUGS) {
      await expect(tenantMemberHasPermission(prisma, alpha.tenantId, ownerId, slug)).resolves.toBe(true);
    }
    // Restricted operations are never part of the Owner policy.
    for (const slug of TENANT_OWNER_EXCLUDED_PERMISSION_SLUGS) {
      await expect(tenantMemberHasPermission(prisma, alpha.tenantId, ownerId, slug)).resolves.toBe(false);
    }
    // A capability never grants RBAC by itself: an active member with no role
    // gets nothing from the enabled catalog capability.
    const member = await prisma.user.create({
      data: { email: `${prefix}-member@example.test`, hashedPassword: 'unused', isActive: true },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: alpha.tenantId, userId: member.id, status: 'active', joinedAt: new Date() },
    });
    try {
      await expect(
        tenantMemberHasPermission(prisma, alpha.tenantId, member.id, 'tenant.catalog.read'),
      ).resolves.toBe(false);
      await expect(
        tenantMemberHasPermission(prisma, alpha.tenantId, member.id, 'tenant.workspace.read'),
      ).resolves.toBe(false);
      // Availability is true while the action remains unauthorized for that member.
      await expect(capabilities.isEnabledForTenant(alpha.tenantId, 'catalog')).resolves.toBe(true);
    } finally {
      await prisma.tenantMembership.deleteMany({ where: { tenantId: alpha.tenantId, userId: member.id } });
      await prisma.user.delete({ where: { id: member.id } });
    }
  });

  test('a disabled global gate wins over an enabled tenant row', async () => {
    const gated = new TenantCapabilityService(
      prisma,
      { catalog: () => false },
      createCommercialCapabilityGate(prisma),
    );
    expect(await capabilityRow(alpha.tenantId, 'catalog')).toMatchObject({ enabled: true });
    await expect(gated.isEnabledForTenant(alpha.tenantId, 'catalog')).resolves.toBe(false);
    await expect(gated.resolveSnapshot(alpha.tenantId)).resolves.toMatchObject({ catalog: false });
  });

  test('capability state persists for a fresh client connection', async () => {
    const fresh = new PrismaClient();
    try {
      const row = await fresh.tenantCapability.findUnique({
        where: { tenantId_capability: { tenantId: alpha.tenantId, capability: 'catalog' } },
      });
      expect(row).toMatchObject({ enabled: true, source: 'plan' });
    } finally {
      await fresh.$disconnect();
    }
  });

  test('an expired subscription denies commercial access even if a row remains', async () => {
    const future = new Date(Date.now() + 400 * 86_400_000);
    await subscriptions.runMaintenance(future, adminId);
    const gate = createCommercialCapabilityGate(prisma);
    await expect(gate.isBlocked(alpha.tenantId, 'catalog')).resolves.toBe(true);
    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { id: alphaSubscriptionId } });
    expect(subscription.status).toBe('expired');
  });

  test.each(['immediate', 'at_period_end'] as const)('cancellation (%s) blocks modules at the configured time', async (mode) => {
    const purchase = await buy(`cancel-${mode.replaceAll('_', '-')}`, planA);
    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: purchase.tenantId } });
    await subscriptions.cancelSubscription(subscription.id, { mode }, adminId);
    const gate = createCommercialCapabilityGate(prisma);
    if (mode === 'at_period_end') {
      await expect(gate.isBlocked(purchase.tenantId, 'catalog')).resolves.toBe(false);
      await expect(subscriptions.simulateRenewal(subscription.id, { outcome: 'approved' }, adminId))
        .rejects.toMatchObject({ code: 'SUBSCRIPTION_CANCELLATION_SCHEDULED' });
      await endCurrentPeriod(subscription.id);
      await expect(gate.isBlocked(purchase.tenantId, 'catalog')).resolves.toBe(true);
      await subscriptions.runMaintenance(new Date(), adminId);
    }
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } }))
      .toMatchObject({ status: 'canceled' });
    expect(await capabilityRow(purchase.tenantId, 'catalog')).toMatchObject({ enabled: true, source: 'plan' });
    await expect(gate.isBlocked(purchase.tenantId, 'catalog')).resolves.toBe(true);
  });
});
