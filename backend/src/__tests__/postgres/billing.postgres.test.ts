import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import request from 'supertest';
import { TenantBrandingRepository, TenantRepository, UserRepository } from '../../repositories';
import { createBillingRouters } from '../../routes/billing.routes';
import { CheckoutService } from '../../services/billing/checkout.service';
import { createCommercialCapabilityGate } from '../../services/billing/commercial-access';
import { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';

/**
 * Phase 4 billing over real PostgreSQL: plan publication, server-priced
 * checkout, idempotent fake payment events, exactly-once provisioning,
 * entitlement-gated capabilities, tenant self-service and lifecycle ops.
 */

const prisma = new PrismaService();
const prefix = `billing-${randomUUID()}`;
const adminId = randomUUID();
const adminEmail = `${prefix}-admin@example.test`;
const adminToken = `Bearer ${signAccessToken({ id: adminId, email: adminEmail, fullName: 'Billing Admin', roles: ['SUPER_ADMIN'] })}`;
let app: ReturnType<typeof createTestApp>;
let root: string;
let provisioning: TenantProvisioningService;
let checkoutService: CheckoutService;
let monthlyPriceId = '';
let planId = '';
let versionId = '';
let checkoutId = '';
let tenantId = '';
let ownerToken = '';
let outsiderToken = '';

const registration = (slug: string, email: string) => ({
  planPriceId: monthlyPriceId,
  registration: {
    name: 'Billing Demo Co',
    slug,
    contactEmail: email,
    ownerFullName: 'Owner Billing',
  },
});

beforeAll(async () => {
  await prisma.user.create({
    data: { id: adminId, email: adminEmail, hashedPassword: 'unused', fullName: 'Billing Admin', isActive: true },
  });
  root = await mkdtemp(path.join(tmpdir(), 'billing-'));
  const storage = new LocalTenantLogoStorage(root, 'http://api.test');
  const logo = new TenantLogoService(storage, new TenantBrandingRepository(prisma));
  provisioning = new TenantProvisioningService(new TenantRepository(prisma), new UserRepository(prisma), logo);
  const capabilities = new TenantCapabilityService(prisma, {}, createCommercialCapabilityGate(prisma));
  const contexts = new TenantContextService(prisma, logo, capabilities);
  const routers = createBillingRouters({ prisma, provisioning, contexts });
  checkoutService = new CheckoutService(prisma, provisioning);
  app = createTestApp((_app, router) => {
    router.use('/api/v1/public/billing', routers.publicRouter);
    router.use('/api/v1/platform/billing', routers.platformRouter);
    router.use('/api/v1/tenant/billing', routers.tenantRouter);
  });
});

afterAll(async () => {
  await prisma.billingInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
  await prisma.billingInvoice.deleteMany({ where: { tenantId } });
  await prisma.subscriptionEvent.deleteMany({ where: { subscription: { tenantId } } });
  await prisma.subscription.deleteMany({ where: { tenantId } });
  await prisma.paymentEvent.deleteMany({ where: { checkoutSession: { id: checkoutId } } });
  await prisma.payment.deleteMany({ where: { checkoutSession: { id: checkoutId } } });
  await prisma.checkoutSession.deleteMany({ where: { id: checkoutId } });
  await prisma.auditLog.deleteMany({ where: { actorId: adminId } });
  await prisma.tenantCapability.deleteMany({ where: { tenantId } });
  await prisma.tenantMembershipRole.deleteMany({ where: { tenantId } });
  await prisma.tenantMembership.deleteMany({ where: { tenantId } });
  await prisma.tenantRole.deleteMany({ where: { tenantId } });
  await prisma.userInvitation.deleteMany({ where: { user: { email: { startsWith: prefix } } } });
  await prisma.tenantBranding.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  if (planId) {
    await prisma.planEntitlement.deleteMany({ where: { planVersion: { planId } } });
    await prisma.planPrice.deleteMany({ where: { planVersion: { planId } } });
    await prisma.planVersion.deleteMany({ where: { planId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
  }
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  if (root) await rm(root, { recursive: true, force: true });
  // Release the pool before the global teardown drops the disposable database;
  // otherwise Prisma logs the forced connection termination after Jest ends.
  await prisma.$disconnect();
});

describe('Phase 4 subscriptions & billing (PostgreSQL)', () => {
  test('SUPER_ADMIN creates, prices, entitles and publishes a plan; public catalogue is server-priced', async () => {
    const created = await request(app)
      .post('/api/v1/platform/billing/plans')
      .set('Authorization', adminToken)
      .send({ slug: `${prefix}-plan`, name: 'Plan Billing', isPublic: true });
    expect(created.status).toBe(201);
    planId = created.body.id;
    versionId = created.body.versions[0].id;

    const saved = await request(app)
      .patch(`/api/v1/platform/billing/plans/${planId}/versions/${versionId}`)
      .set('Authorization', adminToken)
      .send({
        prices: [
          { billingPeriod: 'monthly', currency: 'MXN', amountMinor: '49900' },
          { billingPeriod: 'annual', currency: 'MXN', amountMinor: '499000' },
        ],
        entitlements: [
          { kind: 'capability', capability: 'crm' },
          { kind: 'capability', capability: 'tickets' },
          { kind: 'limit', limitKey: 'users', limitValue: '5' },
          { kind: 'module', moduleKey: 'inventory' },
        ],
      });
    expect(saved.status).toBe(200);
    monthlyPriceId = saved.body.versions[0].prices.find((p: { billingPeriod: string }) => p.billingPeriod === 'monthly').id;

    const published = await request(app)
      .post(`/api/v1/platform/billing/plans/${planId}/versions/${versionId}/publish`)
      .set('Authorization', adminToken)
      .send({});
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('published');

    // Published version is immutable through the draft endpoint.
    const immutable = await request(app)
      .patch(`/api/v1/platform/billing/plans/${planId}/versions/${versionId}`)
      .set('Authorization', adminToken)
      .send({ prices: [], entitlements: [] });
    expect(immutable.status).toBe(409);

    const pub = await request(app).get('/api/v1/public/billing/plans');
    expect(pub.status).toBe(200);
    const found = pub.body.plans.find((p: { id: string }) => p.id === planId);
    expect(found).toBeTruthy();
    expect(found.prices[0].amountMinor).toBe('49900');
    expect(found.entitlements.some((e: { capability?: string }) => e.capability === 'crm')).toBe(true);
  });

  test('checkout ignores client amounts, is idempotent, and requires the key', async () => {
    const tampered = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .set('Idempotency-Key', `${prefix}-tamper-key`)
      .send({ ...registration(`${prefix}-co`, `${prefix}-owner@example.test`), amountMinor: '1' });
    expect(tampered.status).toBe(400);

    const noKey = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .send(registration(`${prefix}-co`, `${prefix}-owner@example.test`));
    expect(noKey.status).toBe(400);

    const created = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .set('Idempotency-Key', `${prefix}-main-key`)
      .send(registration(`${prefix}-co`, `${prefix}-owner@example.test`));
    expect(created.status).toBe(201);
    expect(created.body.amountMinor).toBe('49900');
    expect(created.body.currency).toBe('MXN');
    checkoutId = created.body.id;

    const replay = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .set('Idempotency-Key', `${prefix}-main-key`)
      .send(registration(`${prefix}-co`, `${prefix}-owner@example.test`));
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(checkoutId);

    const conflicted = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .set('Idempotency-Key', `${prefix}-main-key`)
      .send(registration(`${prefix}-other`, `${prefix}-owner@example.test`));
    expect(conflicted.status).toBe(409);
  });

  test('rejected fake payment does not provision; duplicate and mismatched events never activate', async () => {
    const rejectedCheckout = await request(app)
      .post('/api/v1/public/billing/checkouts')
      .set('Idempotency-Key', `${prefix}-rejected-key`)
      .send(registration(`${prefix}-rej`, `${prefix}-rej@example.test`));
    expect(rejectedCheckout.status).toBe(201);
    const rejId = rejectedCheckout.body.id;
    const rejected = await request(app)
      .post(`/api/v1/public/billing/checkouts/${rejId}/fake-payment`)
      .set('Idempotency-Key', `${prefix}-rejected-key`)
      .send({ outcome: 'rejected' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('failed');
    const rejTenant = await prisma.tenant.findUnique({ where: { slug: `${prefix}-rej` } });
    expect(rejTenant).toBeNull();
    await prisma.paymentEvent.deleteMany({ where: { checkoutSessionId: rejId } });
    await prisma.payment.deleteMany({ where: { checkoutSessionId: rejId } });
    await prisma.checkoutSession.delete({ where: { id: rejId } });

    // Amount mismatch event is recorded as evidence, activates nothing.
    const mismatch = await checkoutService.processPaymentEvent({
      provider: 'fake',
      providerEventId: `${prefix}-evt-mismatch`,
      providerPaymentId: `${prefix}-pay-mismatch`,
      eventType: 'payment_approved',
      amountMinor: 1n,
      currency: 'MXN',
      checkoutSessionId: checkoutId,
    });
    expect(mismatch.outcome).toBe('rejected_mismatch');
    const stillPending = await prisma.checkoutSession.findUniqueOrThrow({ where: { id: checkoutId } });
    expect(stillPending.status).toBe('pending');

    // Unknown checkout is recorded without effects.
    const unknown = await checkoutService.processPaymentEvent({
      provider: 'fake',
      providerEventId: `${prefix}-evt-unknown`,
      providerPaymentId: `${prefix}-pay-unknown`,
      eventType: 'payment_approved',
      amountMinor: 49900n,
      currency: 'MXN',
      checkoutSessionId: randomUUID(),
    });
    expect(unknown.outcome).toBe('rejected_unknown_checkout');
    await prisma.paymentEvent.deleteMany({ where: { providerEventId: { startsWith: prefix } } });
  });

  test('approved fake payment provisions exactly once and activates subscription with invoice', async () => {
    const paid = await request(app)
      .post(`/api/v1/public/billing/checkouts/${checkoutId}/fake-payment`)
      .set('Idempotency-Key', `${prefix}-main-key`)
      .send({ outcome: 'approved' });
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe('paid');
    expect(paid.body.tenantId).toBeTruthy();
    tenantId = paid.body.tenantId;

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.legacyCommercialExempt).toBe(false);
    const subs = await prisma.subscription.findMany({ where: { tenantId } });
    expect(subs).toHaveLength(1);
    expect(subs[0]!.status).toBe('active');
    const invoices = await prisma.billingInvoice.findMany({ where: { tenantId }, include: { items: true } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]!.totalMinor.toString()).toBe('49900');
    expect(invoices[0]!.items[0]!.amountMinor.toString()).toBe('49900');

    // Entitled capability enabled; non-entitled one is not.
    const crm = await prisma.tenantCapability.findUnique({
      where: { tenantId_capability: { tenantId, capability: 'crm' } },
    });
    expect(crm?.enabled).toBe(true);
    const campaigns = await prisma.tenantCapability.findUnique({
      where: { tenantId_capability: { tenantId, capability: 'campaigns' } },
    });
    expect(campaigns?.enabled ?? false).toBe(false);

    // Replaying the simulation on the paid checkout provisions nothing new.
    const again = await request(app)
      .post(`/api/v1/public/billing/checkouts/${checkoutId}/fake-payment`)
      .set('Idempotency-Key', `${prefix}-main-key`)
      .send({ outcome: 'approved' });
    expect(again.status).toBe(200);
    expect(again.body.tenantId).toBe(tenantId);
    expect(await prisma.subscription.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.tenant.count({ where: { slug: `${prefix}-co` } })).toBe(1);

    // Duplicate provider event replay is a no-op at the service seam.
    const dup = await checkoutService.processPaymentEvent({
      provider: 'fake',
      providerEventId: `${prefix}-evt-mismatch`,
      providerPaymentId: `${prefix}-pay-mismatch`,
      eventType: 'payment_approved',
      amountMinor: 1n,
      currency: 'MXN',
      checkoutSessionId: checkoutId,
    });
    // The mismatch event was cleaned up above, so this replays as mismatch again, still without effects.
    expect(dup.outcome).not.toBe('applied');
    expect(await prisma.subscription.count({ where: { tenantId } })).toBe(1);
  });

  test('commercial gate blocks non-entitled capabilities for incorporated tenants only', async () => {
    const gate = createCommercialCapabilityGate(prisma);
    expect(await gate.isBlocked(tenantId, 'crm')).toBe(false);
    expect(await gate.isBlocked(tenantId, 'campaigns')).toBe(true);

    // Enabling a non-entitled capability is rejected; entitled one is fine.
    await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
    const capabilities = new TenantCapabilityService(prisma, {}, gate);
    await expect(
      capabilities.setEnabled({ tenantId, capability: 'campaigns', enabled: true, actorUserId: adminId }),
    ).rejects.toMatchObject({ code: 'SUBSCRIPTION_ENTITLEMENT_REQUIRED' });

    // A legacy-exempt tenant (normal provisioning) keeps Phase 3 behavior.
    const legacy = await provisioning.provision({
      slug: `${prefix}-legacy`,
      name: 'Legacy Co',
      contactEmail: `${prefix}-legacy@example.test`,
      ownerFullName: 'Legacy Owner',
    });
    expect(await gate.isBlocked(legacy.tenant.id, 'campaigns')).toBe(false);
    await prisma.tenantMembershipRole.deleteMany({ where: { tenantId: legacy.tenant.id } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: legacy.tenant.id } });
    await prisma.tenantRole.deleteMany({ where: { tenantId: legacy.tenant.id } });
    await prisma.userInvitation.deleteMany({ where: { userId: legacy.tenant.ownerId ?? '' } });
    await prisma.tenantBranding.deleteMany({ where: { tenantId: legacy.tenant.id } });
    await prisma.tenant.delete({ where: { id: legacy.tenant.id } });
  });

  test('tenant workspace reads its subscription; cross-tenant and non-owner mutations are denied', async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: `${prefix}-owner@example.test` } });
    // Mirror invitation acceptance: provisioning leaves the owner inactive
    // until the password is set, and workspace context requires an active user.
    await prisma.user.update({ where: { id: owner.id }, data: { isActive: true } });
    await prisma.tenantMembership.updateMany({
      where: { tenantId, userId: owner.id },
      data: { status: 'active', joinedAt: new Date() },
    });
    ownerToken = `Bearer ${signAccessToken({ id: owner.id, email: owner.email, fullName: owner.fullName ?? '', roles: [] })}`;

    const mine = await request(app)
      .get('/api/v1/tenant/billing/subscription')
      .set('Authorization', ownerToken)
      .set('X-Tenant-ID', tenantId);
    expect(mine.status).toBe(200);
    expect(mine.body.subscription.status).toBe('active');
    expect(mine.body.canManage).toBe(true);
    expect(mine.body.payments).toHaveLength(1);
    expect(mine.body.invoices).toHaveLength(1);
    expect(mine.body.commercial.mode).toBe('allowed');

    // Outsider user with a workspace membership in ANOTHER tenant cannot read this one.
    const outsiderId = randomUUID();
    await prisma.user.create({
      data: { id: outsiderId, email: `${prefix}-outsider@example.test`, hashedPassword: 'unused', fullName: 'Outsider', isActive: true },
    });
    outsiderToken = `Bearer ${signAccessToken({ id: outsiderId, email: `${prefix}-outsider@example.test`, fullName: 'Outsider', roles: [] })}`;
    const cross = await request(app)
      .get('/api/v1/tenant/billing/subscription')
      .set('Authorization', outsiderToken)
      .set('X-Tenant-ID', tenantId);
    expect(cross.status).toBe(403);

    // Tenant owner token cannot use platform billing.
    const platform = await request(app)
      .get('/api/v1/platform/billing/plans')
      .set('Authorization', ownerToken);
    expect(platform.status).toBe(403);

    // Non-owner member cannot cancel: grant outsider a membership with workspace permission via owner role copy.
    const ownerMembership = await prisma.tenantMembership.findFirstOrThrow({
      where: { tenantId, userId: owner.id },
    });
    await prisma.tenantMembership.create({
      data: { tenantId, userId: outsiderId, status: 'active', joinedAt: new Date() },
    });
    const ownerRoles = await prisma.tenantMembershipRole.findMany({ where: { tenantId, membershipId: ownerMembership.id } });
    for (const role of ownerRoles) {
      await prisma.tenantMembershipRole.create({
        data: {
          tenantId,
          membershipId: (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId, userId: outsiderId } })).id,
          tenantRoleId: role.tenantRoleId,
        },
      });
    }
    const cancel = await request(app)
      .post('/api/v1/tenant/billing/subscription/cancel')
      .set('Authorization', outsiderToken)
      .set('X-Tenant-ID', tenantId)
      .send({ mode: 'at_period_end' });
    expect(cancel.status).toBe(403);
  });

  test('simulated renewal, cancel-at-period-end and maintenance lifecycle', async () => {
    const sub = await prisma.subscription.findFirstOrThrow({ where: { tenantId } });
    const beforeEnd = sub.currentPeriodEnd.toISOString();

    const renewed = await request(app)
      .post(`/api/v1/platform/billing/subscriptions/${sub.id}/simulate-renewal`)
      .set('Authorization', adminToken)
      .send({ outcome: 'approved' });
    expect(renewed.status).toBe(200);
    expect(renewed.body.currentPeriodEnd > beforeEnd).toBe(true);
    expect(await prisma.billingInvoice.count({ where: { tenantId } })).toBe(2);

    const rejected = await request(app)
      .post(`/api/v1/platform/billing/subscriptions/${sub.id}/simulate-renewal`)
      .set('Authorization', adminToken)
      .send({ outcome: 'rejected' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('past_due');

    // Recover with an approved renewal, then schedule cancel at period end.
    await request(app)
      .post(`/api/v1/platform/billing/subscriptions/${sub.id}/simulate-renewal`)
      .set('Authorization', adminToken)
      .send({ outcome: 'approved' });
    const canceled = await request(app)
      .post(`/api/v1/platform/billing/subscriptions/${sub.id}/cancel`)
      .set('Authorization', adminToken)
      .send({ mode: 'at_period_end' });
    expect(canceled.status).toBe(200);
    expect(canceled.body.cancelAtPeriodEnd).toBe(true);

    const future = new Date(Date.now() + 400 * 86_400_000).toISOString();
    const maintained = await request(app)
      .post('/api/v1/platform/billing/subscriptions/maintenance')
      .set('Authorization', adminToken)
      .send({ at: future });
    expect(maintained.status).toBe(200);
    expect(maintained.body.canceled).toBeGreaterThanOrEqual(1);
    const ended = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(ended.status).toBe('canceled');
  });
});
