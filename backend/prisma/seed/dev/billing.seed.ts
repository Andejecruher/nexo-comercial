import {
  BillingPeriod,
  PaymentProviderKind,
  PaymentStatus,
  PlanEntitlementKind,
  PlanStatus,
  PlanVersionStatus,
  PrismaClient,
  SubscriptionStatus,
  TenantCapabilityKey,
} from '@prisma/client';

/**
 * Local-only synthetic commercial catalogue (Phase 4).
 *
 * Creates three demo plans with published v1 (prices are fixtures, never
 * commercial decisions), an active subscription for demo Alfa and an expired
 * one for demo Beta. Idempotent: every write keys on a natural unique. Runs
 * only under SEED_TENANT_WORKSPACE=1 (see seed/index.ts) and never in
 * production. Prices are integer minor units: 49900 MXN = 499.00 MXN.
 */

interface PlanSpec {
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  monthlyMinor: bigint;
  annualMinor: bigint;
  capabilities: TenantCapabilityKey[];
  userLimit: bigint;
  modules: string[];
}

const PLANS: PlanSpec[] = [
  {
    slug: 'demo-basico',
    name: 'Básico (demo)',
    description: 'Plan sintético local para pruebas de contratación.',
    sortOrder: 10,
    monthlyMinor: 49900n,
    annualMinor: 499000n,
    capabilities: [
      TenantCapabilityKey.crm,
      TenantCapabilityKey.tickets,
      TenantCapabilityKey.messaging_read,
      TenantCapabilityKey.messaging_inbound,
    ],
    userLimit: 5n,
    modules: [],
  },
  {
    slug: 'demo-profesional',
    name: 'Profesional (demo)',
    description: 'Plan sintético local con mensajería y campañas.',
    sortOrder: 20,
    monthlyMinor: 149900n,
    annualMinor: 1499000n,
    capabilities: [
      TenantCapabilityKey.crm,
      TenantCapabilityKey.tickets,
      TenantCapabilityKey.campaigns,
      TenantCapabilityKey.templates,
      TenantCapabilityKey.messaging_read,
      TenantCapabilityKey.messaging_inbound,
      TenantCapabilityKey.messaging_media,
      TenantCapabilityKey.messaging_realtime,
    ],
    userLimit: 25n,
    // Phase 6 demo fixture: the local synthetic Profesional plan also carries
    // the `catalog` module so demo Alfa can exercise the commercial catalog.
    // This is a local seed only; prices are unchanged and no real plan is
    // modified by the application.
    modules: ['inventory', 'catalog'],
  },
  {
    slug: 'demo-empresarial',
    name: 'Empresarial (demo)',
    description: 'Plan sintético local con el catálogo completo de capacidades.',
    sortOrder: 30,
    monthlyMinor: 499900n,
    annualMinor: 4999000n,
    capabilities: [
      TenantCapabilityKey.crm,
      TenantCapabilityKey.tickets,
      TenantCapabilityKey.campaigns,
      TenantCapabilityKey.templates,
      TenantCapabilityKey.messaging_read,
      TenantCapabilityKey.messaging_inbound,
      TenantCapabilityKey.messaging_outbound,
      TenantCapabilityKey.messaging_media,
      TenantCapabilityKey.messaging_realtime,
      TenantCapabilityKey.workflows_execution,
      TenantCapabilityKey.human_approval,
    ],
    userLimit: 100n,
    modules: ['inventory', 'catalog'],
  },
];

async function seedPlan(prisma: PrismaClient, spec: PlanSpec, actorId: string | null) {
  const plan = await prisma.plan.upsert({
    where: { slug: spec.slug },
    update: { name: spec.name, description: spec.description, status: PlanStatus.published, isPublic: true, sortOrder: spec.sortOrder },
    create: {
      slug: spec.slug,
      name: spec.name,
      description: spec.description,
      status: PlanStatus.published,
      isPublic: true,
      sortOrder: spec.sortOrder,
      createdBy: actorId,
    },
    select: { id: true },
  });
  const version = await prisma.planVersion.upsert({
    where: { planId_version: { planId: plan.id, version: 1 } },
    update: { status: PlanVersionStatus.published, publishedAt: new Date() },
    create: {
      planId: plan.id,
      version: 1,
      status: PlanVersionStatus.published,
      publishedAt: new Date(),
      createdBy: actorId,
    },
    select: { id: true },
  });
  const monthly = await prisma.planPrice.upsert({
    where: {
      planVersionId_billingPeriod_currency: {
        planVersionId: version.id,
        billingPeriod: BillingPeriod.monthly,
        currency: 'MXN',
      },
    },
    update: { amountMinor: spec.monthlyMinor },
    create: { planVersionId: version.id, billingPeriod: BillingPeriod.monthly, currency: 'MXN', amountMinor: spec.monthlyMinor },
    select: { id: true },
  });
  await prisma.planPrice.upsert({
    where: {
      planVersionId_billingPeriod_currency: {
        planVersionId: version.id,
        billingPeriod: BillingPeriod.annual,
        currency: 'MXN',
      },
    },
    update: { amountMinor: spec.annualMinor },
    create: { planVersionId: version.id, billingPeriod: BillingPeriod.annual, currency: 'MXN', amountMinor: spec.annualMinor },
  });
  for (const capability of spec.capabilities) {
    await prisma.planEntitlement.upsert({
      where: { planVersionId_capability: { planVersionId: version.id, capability } },
      update: { kind: PlanEntitlementKind.capability },
      create: { planVersionId: version.id, kind: PlanEntitlementKind.capability, capability },
    });
  }
  await prisma.planEntitlement.upsert({
    where: { planVersionId_limitKey: { planVersionId: version.id, limitKey: 'users' } },
    update: { kind: PlanEntitlementKind.limit, limitValue: spec.userLimit },
    create: { planVersionId: version.id, kind: PlanEntitlementKind.limit, limitKey: 'users', limitValue: spec.userLimit },
  });
  for (const moduleKey of spec.modules) {
    await prisma.planEntitlement.upsert({
      where: { planVersionId_moduleKey: { planVersionId: version.id, moduleKey } },
      update: { kind: PlanEntitlementKind.module },
      create: { planVersionId: version.id, kind: PlanEntitlementKind.module, moduleKey },
    });
  }
  return { planId: plan.id, versionId: version.id, monthlyPriceId: monthly.id };
}

async function seedSyntheticCheckoutAndPayment(
  prisma: PrismaClient,
  input: {
    tenantId: string;
    tenantSlug: string;
    email: string;
    planVersionId: string;
    planPriceId: string;
    amountMinor: bigint;
    idempotencyKey: string;
    periodStart: Date;
    periodEnd: Date;
  },
) {
  const checkout = await prisma.checkoutSession.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    update: { status: 'paid', tenantId: input.tenantId },
    create: {
      idempotencyKey: input.idempotencyKey,
      planVersionId: input.planVersionId,
      planPriceId: input.planPriceId,
      amountMinor: input.amountMinor,
      currency: 'MXN',
      billingPeriod: BillingPeriod.monthly,
      status: 'paid',
      tenantId: input.tenantId,
      companyName: 'Tenant sintético (seed)',
      slug: input.tenantSlug,
      contactEmail: input.email,
      ownerFullName: 'Propietario sintético (seed)',
      timezone: 'America/Mexico_City',
      tenantCurrency: 'MXN',
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
      expiresAt: input.periodEnd,
    },
    select: { id: true },
  });
  const payment = await prisma.payment.upsert({
    where: { checkoutSessionId: checkout.id },
    update: {},
    create: {
      checkoutSessionId: checkout.id,
      provider: PaymentProviderKind.fake,
      providerPaymentId: `fake_pay_seed_${input.idempotencyKey}`,
      status: PaymentStatus.approved,
      amountMinor: input.amountMinor,
      currency: 'MXN',
    },
    select: { id: true },
  });
  return { checkoutId: checkout.id, paymentId: payment.id };
}

export async function seedBilling(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run the billing demo seed in production.');
  }
  if (process.env.SEED_TENANT_WORKSPACE !== '1') {
    throw new Error('Set SEED_TENANT_WORKSPACE=1 to run the local billing demo seed.');
  }

  const superadmin = await prisma.user.findUnique({
    where: { email: (process.env.SUPERADMIN_EMAIL ?? 'admin@nexocomercial.mx').toLowerCase().trim() },
    select: { id: true },
  });
  const actorId = superadmin?.id ?? null;

  const seeded: Record<string, Awaited<ReturnType<typeof seedPlan>>> = {};
  for (const spec of PLANS) seeded[spec.slug] = await seedPlan(prisma, spec, actorId);
  const profesional = PLANS.find((p) => p.slug === 'demo-profesional')!;
  const basico = PLANS.find((p) => p.slug === 'demo-basico')!;

  const alfa = await prisma.tenant.findUnique({ where: { slug: 'nexo-demo-alfa' }, select: { id: true, contactEmail: true } });
  if (alfa) {
    const now = new Date();
    const start = new Date(now.getTime() - 10 * 86_400_000);
    const end = new Date(now.getTime() + 20 * 86_400_000);
    const { checkoutId, paymentId } = await seedSyntheticCheckoutAndPayment(prisma, {
      tenantId: alfa.id,
      tenantSlug: 'nexo-demo-alfa',
      email: alfa.contactEmail,
      planVersionId: seeded['demo-profesional']!.versionId,
      planPriceId: seeded['demo-profesional']!.monthlyPriceId,
      amountMinor: profesional.monthlyMinor,
      idempotencyKey: 'seed-billing-alfa-v1',
      periodStart: start,
      periodEnd: end,
    });
    const sub = await prisma.subscription.upsert({
      where: { tenantId: alfa.id },
      update: {},
      create: {
        tenantId: alfa.id,
        planVersionId: seeded['demo-profesional']!.versionId,
        planPriceId: seeded['demo-profesional']!.monthlyPriceId,
        status: SubscriptionStatus.active,
        currentPeriodStart: start,
        currentPeriodEnd: end,
        checkoutSessionId: checkoutId,
      },
      select: { id: true },
    });
    await prisma.tenant.update({ where: { id: alfa.id }, data: { legacyCommercialExempt: false } });
    const existingEvent = await prisma.subscriptionEvent.findFirst({ where: { subscriptionId: sub.id, kind: 'activated' } });
    if (!existingEvent) {
      await prisma.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          kind: 'activated',
          fromStatus: SubscriptionStatus.pending,
          toStatus: SubscriptionStatus.active,
          metadata: { synthetic: true, source: 'seed-billing' },
        },
      });
    }
    const existingInvoice = await prisma.billingInvoice.findFirst({ where: { subscriptionId: sub.id } });
    if (!existingInvoice) {
      await prisma.billingInvoice.create({
        data: {
          folio: 'NC-SEED-ALFA-000001',
          tenantId: alfa.id,
          subscriptionId: sub.id,
          paymentId,
          periodStart: start,
          periodEnd: end,
          subtotalMinor: profesional.monthlyMinor,
          totalMinor: profesional.monthlyMinor,
          currency: 'MXN',
          status: 'paid',
          items: {
            create: {
              description: 'Suscripción Profesional (demo) — documento interno, no fiscal',
              quantity: 1,
              unitAmountMinor: profesional.monthlyMinor,
              amountMinor: profesional.monthlyMinor,
            },
          },
        },
      });
    }
  }

  const beta = await prisma.tenant.findUnique({ where: { slug: 'nexo-demo-beta' }, select: { id: true } });
  if (beta) {
    const now = new Date();
    const start = new Date(now.getTime() - 40 * 86_400_000);
    const end = new Date(now.getTime() - 9 * 86_400_000);
    const sub = await prisma.subscription.upsert({
      where: { tenantId: beta.id },
      update: {},
      create: {
        tenantId: beta.id,
        planVersionId: seeded['demo-basico']!.versionId,
        planPriceId: seeded['demo-basico']!.monthlyPriceId,
        status: SubscriptionStatus.expired,
        currentPeriodStart: start,
        currentPeriodEnd: end,
      },
      select: { id: true },
    });
    await prisma.tenant.update({ where: { id: beta.id }, data: { legacyCommercialExempt: false } });
    const existingEvent = await prisma.subscriptionEvent.findFirst({ where: { subscriptionId: sub.id } });
    if (!existingEvent) {
      await prisma.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          kind: 'admin_assigned',
          toStatus: SubscriptionStatus.expired,
          metadata: { synthetic: true, source: 'seed-billing-expired-fixture' },
        },
      });
    }
    void basico;
  }

  console.log('✅ Demo billing catalogue seeded (3 plans, Alfa active, Beta expired)');
}
