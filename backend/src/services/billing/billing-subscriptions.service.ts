import { randomUUID } from 'node:crypto';
import {
  BillingInvoiceStatus,
  PaymentEventOutcome,
  PaymentEventType,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { AppError } from '../../utils/app-error';
import { mapPrismaError } from '../../utils/prisma-errors';
import type { PrismaClient } from '@prisma/client';
import { writeBillingAudit } from './billing-audit';
import {
  AssignSubscriptionSchema,
  CancelSubscriptionSchema,
  ChangePlanSchema,
  SimulateRenewalSchema,
} from './billing.contract';
import { canTransition, invoiceFolio, isUsableStatus, periodEnd } from './billing.domain';
import { reconcilePlanCapabilities } from './plan-capability-reconciliation';
import { fakePaymentsEnabled, unavailableError, type FakeOutcome } from './payment-provider';

/**
 * Subscription lifecycle (Phase 4). One principal row per tenant; history in
 * SubscriptionEvent. Plan changes apply at the next period (no proration);
 * renewals are explicit simulated operations in this phase.
 */

const notFound = () => new AppError('Subscription not found', 404, 'SUBSCRIPTION_NOT_FOUND');
const conflict = (code: string, message: string) => new AppError(message, 409, code);

async function lockSubscription(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${id}::uuid FOR UPDATE`;
}

const subscriptionInclude = {
  tenant: { select: { id: true, name: true, slug: true, status: true, legacyCommercialExempt: true } },
  planVersion: {
    include: {
      plan: { select: { id: true, slug: true, name: true } },
      prices: true,
      entitlements: true,
    },
  },
  pendingPlanVersion: {
    include: { plan: { select: { id: true, slug: true, name: true } } },
  },
  events: { orderBy: { createdAt: 'desc' as const }, take: 50 },
} satisfies Prisma.SubscriptionInclude;

export type SubscriptionWithRelations = Prisma.SubscriptionGetPayload<{
  include: typeof subscriptionInclude;
}>;

export function serializeSubscription(sub: SubscriptionWithRelations, canManage = false) {
  return {
    id: sub.id,
    tenantId: sub.tenantId,
    tenant: sub.tenant,
    status: sub.status,
    currentPeriodStart: sub.currentPeriodStart.toISOString(),
    currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
    trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    canManage,
    plan: {
      id: sub.planVersion.plan.id,
      slug: sub.planVersion.plan.slug,
      name: sub.planVersion.plan.name,
      versionId: sub.planVersion.id,
      version: sub.planVersion.version,
    },
    price: {
      id: sub.planPriceId,
      billingPeriod: sub.planVersion.prices.find((p) => p.id === sub.planPriceId)?.billingPeriod ?? null,
      currency: sub.planVersion.prices.find((p) => p.id === sub.planPriceId)?.currency ?? null,
      amountMinor: sub.planVersion.prices.find((p) => p.id === sub.planPriceId)?.amountMinor.toString() ?? null,
    },
    pendingPlan: sub.pendingPlanVersion
      ? {
          planId: sub.pendingPlanVersion.plan.id,
          planSlug: sub.pendingPlanVersion.plan.slug,
          planName: sub.pendingPlanVersion.plan.name,
          versionId: sub.pendingPlanVersion.id,
          version: sub.pendingPlanVersion.version,
          priceId: sub.pendingPlanPriceId,
        }
      : null,
    entitlements: sub.planVersion.entitlements.map((e) => ({
      kind: e.kind,
      capability: e.capability,
      limitKey: e.limitKey,
      limitValue: e.limitValue?.toString() ?? null,
      moduleKey: e.moduleKey,
    })),
    events: sub.events.map((event) => ({
      id: event.id,
      kind: event.kind,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actorId: event.actorId,
      reason: event.reason,
      correlationId: event.correlationId,
      createdAt: event.createdAt.toISOString(),
    })),
    createdAt: sub.createdAt.toISOString(),
    updatedAt: sub.updatedAt.toISOString(),
  };
}

/** Issues the next internal billing document for a paid period. Amounts come
 * from the persisted price row, never from a request payload. */
export async function issueBillingInvoice(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    subscriptionId: string;
    paymentId?: string | null;
    periodStart: Date;
    periodEnd: Date;
    amountMinor: bigint;
    currency: string;
    description: string;
  },
): Promise<string> {
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing-invoice:${month}`}, 0))`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const count = await tx.billingInvoice.count({ where: { issuedAt: { gte: monthStart } } });
    const folio = invoiceFolio(now, count + 1 + attempt);
    try {
      const invoice = await tx.billingInvoice.create({
        data: {
          folio,
          tenantId: input.tenantId,
          subscriptionId: input.subscriptionId,
          paymentId: input.paymentId ?? null,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          subtotalMinor: input.amountMinor,
          totalMinor: input.amountMinor,
          currency: input.currency,
          status: BillingInvoiceStatus.paid,
          issuedAt: now,
          items: {
            create: {
              description: input.description,
              quantity: 1,
              unitAmountMinor: input.amountMinor,
              amountMinor: input.amountMinor,
            },
          },
        },
        select: { id: true },
      });
      return invoice.id;
    } catch (error) {
      if (!isUniqueFolioViolation(error) || attempt === 4) throw error;
    }
  }
  throw new Error('INVOICE_FOLIO_ALLOCATION_FAILED');
}

function isUniqueFolioViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as { code?: unknown; meta?: { target?: unknown } };
  if (code !== 'P2002') return false;
  const target = meta?.target;
  if (Array.isArray(target)) return target.some((v) => typeof v === 'string' && v.includes('folio'));
  return typeof target === 'string' && target.includes('folio');
}

export interface SubscriptionPaymentView {
  id: string;
  provider: string;
  providerPaymentId: string;
  status: string;
  amountMinor: string;
  currency: string;
  createdAt: string;
}

export class BillingSubscriptionsService {
  constructor(private readonly prisma: PrismaClient) {}

  async listSubscriptions(filters: { status?: string; search?: string; tenantId?: string; limit: number; offset: number }) {
    const where: Prisma.SubscriptionWhereInput = {};
    if (filters.status) where.status = filters.status as SubscriptionStatus;
    if (filters.tenantId) where.tenantId = filters.tenantId;
    if (filters.search) {
      where.tenant = {
        OR: [
          { name: { contains: filters.search, mode: 'insensitive' } },
          { slug: { contains: filters.search, mode: 'insensitive' } },
        ],
      };
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.subscription.findMany({
        where,
        include: subscriptionInclude,
        orderBy: { createdAt: 'desc' },
        take: filters.limit,
        skip: filters.offset,
      }),
      this.prisma.subscription.count({ where }),
    ]);
    return { subscriptions: rows.map((row) => serializeSubscription(row)), total };
  }

  async getSubscription(id: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { id }, include: subscriptionInclude });
    if (!sub) throw notFound();
    return sub;
  }

  async getByTenant(tenantId: string) {
    return this.prisma.subscription.findUnique({ where: { tenantId }, include: subscriptionInclude });
  }

  async listTenantPayments(tenantId: string): Promise<SubscriptionPaymentView[]> {
    const payments = await this.prisma.payment.findMany({
      where: { checkoutSession: { tenantId } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return payments.map((p) => ({
      id: p.id,
      provider: p.provider,
      providerPaymentId: p.providerPaymentId,
      status: p.status,
      amountMinor: p.amountMinor.toString(),
      currency: p.currency,
      createdAt: p.createdAt.toISOString(),
    }));
  }

  async listTenantInvoices(tenantId: string) {
    const invoices = await this.prisma.billingInvoice.findMany({
      where: { tenantId },
      include: { items: true },
      orderBy: { issuedAt: 'desc' },
      take: 100,
    });
    return invoices.map((invoice) => ({
      id: invoice.id,
      folio: invoice.folio,
      status: invoice.status,
      currency: invoice.currency,
      subtotalMinor: invoice.subtotalMinor.toString(),
      totalMinor: invoice.totalMinor.toString(),
      periodStart: invoice.periodStart.toISOString(),
      periodEnd: invoice.periodEnd.toISOString(),
      issuedAt: invoice.issuedAt.toISOString(),
      paymentId: invoice.paymentId,
      items: invoice.items.map((item) => ({
        id: item.id,
        description: item.description,
        quantity: item.quantity,
        unitAmountMinor: item.unitAmountMinor.toString(),
        amountMinor: item.amountMinor.toString(),
      })),
    }));
  }

  /** Platform-assigned subscription (incl. clearly synthetic local fixtures).
   * Incorporates the tenant commercially: clears the legacy exemption. */
  async assignSubscription(tenantId: string, input: unknown, actorId: string) {
    const data = AssignSubscriptionSchema.parse(input);
    const price = await this.prisma.planPrice.findUnique({
      where: { id: data.planPriceId },
      include: { planVersion: { include: { plan: true } } },
    });
    if (!price || price.planVersion.status !== 'published') {
      throw conflict('PLAN_PRICE_NOT_PUBLISHED', 'The selected price does not belong to a published plan version');
    }
    const now = new Date();
    const start = now;
    const trialEndsAt =
      data.status === 'trialing'
        ? new Date(now.getTime() + (data.trialDays ?? 14) * 86_400_000)
        : null;
    const end = periodEnd(start, price.billingPeriod);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
        if (!tenant) throw new AppError('Tenant not found', 404, 'TENANT_NOT_FOUND');
        const existing = await tx.subscription.findUnique({ where: { tenantId } });
        if (existing) throw conflict('SUBSCRIPTION_EXISTS', 'Tenant already has a principal subscription');
        const sub = await tx.subscription.create({
          data: {
            tenantId,
            planVersionId: price.planVersionId,
            planPriceId: price.id,
            status: data.status as SubscriptionStatus,
            currentPeriodStart: start,
            currentPeriodEnd: end,
            trialEndsAt,
          },
        });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: sub.id,
            kind: 'admin_assigned',
            fromStatus: null,
            toStatus: sub.status,
            actorId,
            reason: data.reason ?? null,
            metadata: { synthetic: true, planSlug: price.planVersion.plan.slug },
          },
        });
        await tx.tenant.update({ where: { id: tenantId }, data: { legacyCommercialExempt: false } });
        if (isUsableStatus(sub.status)) {
          await reconcilePlanCapabilities(tx, {
            tenantId,
            planVersionId: price.planVersionId,
            accountableUserId: actorId,
            reason: 'Platform-assigned subscription',
          });
        }
        await writeBillingAudit(tx, {
          actorId,
          action: 'billing.subscription.assign',
          targetType: 'Subscription',
          targetId: sub.id,
          metadata: { tenantId, planPriceId: price.id, status: sub.status, reason: data.reason ?? null },
        });
        return sub;
      });
    } catch (error) {
      throw mapPrismaError(error);
    }
  }

  async cancelSubscription(id: string, input: unknown, actorId: string, correlationId?: string) {
    const data = CancelSubscriptionSchema.parse(input);
    await this.prisma.$transaction(async (tx) => {
      await lockSubscription(tx, id);
      const sub = await tx.subscription.findUnique({ where: { id } });
      if (!sub) throw notFound();
      if (sub.status === 'canceled' || sub.status === 'expired') {
        throw conflict('SUBSCRIPTION_ALREADY_ENDED', 'Subscription already ended');
      }
      const previous = sub.status;
      const immediate = data.mode === 'immediate';
      const nextStatus = immediate ? SubscriptionStatus.canceled : previous;
      await tx.subscription.update({
        where: { id },
        data: immediate
          ? { status: nextStatus, cancelAtPeriodEnd: false }
          : { cancelAtPeriodEnd: true },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: id,
          kind: immediate ? 'canceled' : 'cancel_at_period_end_scheduled',
          fromStatus: previous,
          toStatus: nextStatus,
          actorId,
          reason: data.reason ?? null,
          correlationId: correlationId ?? null,
        },
      });
      await writeBillingAudit(tx, {
        actorId,
        action: immediate ? 'billing.subscription.cancel' : 'billing.subscription.cancel_at_period_end',
        targetType: 'Subscription',
        targetId: id,
        metadata: { tenantId: sub.tenantId, mode: data.mode, reason: data.reason ?? null },
      });
      return sub;
    });
    return this.getSubscription(id);
  }

  /** Schedules a plan change for the next period. No proration in Phase 4. */
  async schedulePlanChange(id: string, input: unknown, actorId: string, tenantId?: string) {
    const data = ChangePlanSchema.parse(input);
    const price = await this.prisma.planPrice.findUnique({
      where: { id: data.planPriceId },
      include: { planVersion: true },
    });
    if (!price || price.planVersion.status !== 'published') {
      throw conflict('PLAN_PRICE_NOT_PUBLISHED', 'The selected price does not belong to a published plan version');
    }
    await this.prisma.$transaction(async (tx) => {
      await lockSubscription(tx, id);
      const sub = await tx.subscription.findUnique({ where: { id } });
      if (!sub) throw notFound();
      if (tenantId && sub.tenantId !== tenantId) throw notFound();
      if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
        throw conflict('SUBSCRIPTION_NOT_CHANGEABLE', 'Only an active subscription can schedule a plan change');
      }
      if (sub.planPriceId === price.id) {
        throw conflict('SAME_PLAN_PRICE', 'Subscription is already on this price');
      }
      await tx.subscription.update({
        where: { id },
        data: { pendingPlanVersionId: price.planVersionId, pendingPlanPriceId: price.id },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: id,
          kind: 'plan_change_scheduled',
          fromStatus: sub.status,
          toStatus: sub.status,
          actorId,
          reason: data.reason ?? null,
          metadata: { pendingPlanPriceId: price.id },
        },
      });
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.subscription.plan_change_scheduled',
        targetType: 'Subscription',
        targetId: id,
        metadata: { tenantId: sub.tenantId, pendingPlanPriceId: price.id },
      });
      return sub;
    });
    return this.getSubscription(id);
  }

  /** Explicit local simulated renewal. Amounts come from the row; outcome
   * selects the fake-provider scenario. Guarded against production use. */
  async simulateRenewal(id: string, input: unknown, actorId: string) {
    if (!fakePaymentsEnabled()) throw unavailableError();
    const data = SimulateRenewalSchema.parse(input);
    const outcome: FakeOutcome = data.outcome;
    await this.prisma.$transaction(async (tx) => {
      await lockSubscription(tx, id);
      const sub = await tx.subscription.findUnique({
        where: { id },
        include: { planVersion: { include: { plan: true, prices: true } }, pendingPlanPrice: true },
      });
      if (!sub) throw notFound();
      if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
        throw conflict('SUBSCRIPTION_NOT_RENEWABLE', 'Only an active, trialing or past-due subscription can renew');
      }
      if (sub.cancelAtPeriodEnd) {
        throw conflict('SUBSCRIPTION_CANCELLATION_SCHEDULED', 'This subscription ends at the current period boundary');
      }
      const pendingPrice = sub.pendingPlanPrice;
      if (pendingPrice && sub.currentPeriodEnd.getTime() > Date.now()) {
        throw conflict('PLAN_CHANGE_NOT_DUE', 'The pending plan change applies at the current period boundary');
      }
      const price = pendingPrice ?? sub.planVersion.prices.find((p) => p.id === sub.planPriceId);
      if (!price) throw conflict('PLAN_PRICE_MISSING', 'Contracted price row is missing');
      const correlationId = randomUUID();
      await tx.paymentEvent.create({
        data: {
          provider: 'fake',
          providerEventId: `fake_evt_${randomUUID()}`,
          eventType:
            outcome === 'approved'
              ? PaymentEventType.renewal_approved
              : outcome === 'rejected'
                ? PaymentEventType.renewal_rejected
                : PaymentEventType.payment_pending,
          outcome: PaymentEventOutcome.applied,
          subscriptionId: sub.id,
          amountMinor: price.amountMinor,
          currency: price.currency,
          correlationId,
        },
      });

      if (outcome === 'approved') {
        const appliedPending = pendingPrice !== null;
        const nextPriceId = price.id;
        const nextVersionId = price.planVersionId;
        const periodStart = sub.currentPeriodEnd;
        const period = price.billingPeriod;
        const end = periodEnd(periodStart, period);
        await tx.subscription.update({
          where: { id },
          data: {
            status: SubscriptionStatus.active,
            planVersionId: nextVersionId,
            planPriceId: nextPriceId,
            pendingPlanVersionId: null,
            pendingPlanPriceId: null,
            cancelAtPeriodEnd: false,
            currentPeriodStart: periodStart,
            currentPeriodEnd: end,
          },
        });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: id,
            kind: 'renewed',
            fromStatus: sub.status,
            toStatus: SubscriptionStatus.active,
            actorId,
            reason: data.reason ?? null,
            correlationId,
            metadata: { appliedPendingPlanChange: appliedPending, simulated: true },
          },
        });
        if (appliedPending) {
          await tx.subscriptionEvent.create({
            data: {
              subscriptionId: id,
              kind: 'plan_change_applied',
              fromStatus: sub.status,
              toStatus: SubscriptionStatus.active,
              actorId,
              correlationId,
              metadata: { planPriceId: nextPriceId, simulated: true },
            },
          });
        }
        // Converge operational capabilities to the now-current plan version.
        // Administrative rows are preserved, so a renewal never lifts an
        // explicit suspension.
        await reconcilePlanCapabilities(tx, {
          tenantId: sub.tenantId,
          planVersionId: nextVersionId,
          accountableUserId: actorId,
          reason: appliedPending
            ? 'Plan change applied at renewal'
            : 'Subscription renewal',
        });
        await issueBillingInvoice(tx, {
          tenantId: sub.tenantId,
          subscriptionId: id,
          periodStart,
          periodEnd: end,
          amountMinor: price.amountMinor,
          currency: price.currency,
          description: appliedPending ? 'Renovación simulada — cambio de plan' : `Renovación simulada — ${sub.planVersion.plan.name}`,
        });
      } else if (outcome === 'rejected') {
        if (!canTransition(sub.status, SubscriptionStatus.past_due)) {
          throw conflict('INVALID_TRANSITION', `Cannot move ${sub.status} to past_due`);
        }
        await tx.subscription.update({ where: { id }, data: { status: SubscriptionStatus.past_due } });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: id,
            kind: 'renewal_failed',
            fromStatus: sub.status,
            toStatus: SubscriptionStatus.past_due,
            actorId,
            reason: data.reason ?? null,
            correlationId,
            metadata: { simulated: true },
          },
        });
      } else {
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: id,
            kind: 'renewal_failed',
            fromStatus: sub.status,
            toStatus: sub.status,
            actorId,
            reason: data.reason ?? 'Simulated renewal left pending',
            correlationId,
            metadata: { simulated: true, outcome: 'pending' },
          },
        });
      }
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.subscription.renewal_simulated',
        targetType: 'Subscription',
        targetId: id,
        metadata: { tenantId: sub.tenantId, outcome, simulated: true },
      });
      return sub;
    });
    return this.getSubscription(id);
  }

  /**
   * Explicit lifecycle maintenance with a verifiable clock: applies due
   * period-end endings (cancel-at-period-end → canceled; past period end →
   * expired). Renewals are never implicit here: they require simulateRenewal.
   */
  async runMaintenance(now: Date, actorId: string) {
    const due = await this.prisma.subscription.findMany({
      where: {
        currentPeriodEnd: { lte: now },
        status: { in: ['active', 'trialing', 'past_due', 'pending'] },
      },
      select: { id: true, tenantId: true, status: true, cancelAtPeriodEnd: true },
    });
    let canceled = 0;
    let expired = 0;
    for (const sub of due) {
      const status = await this.prisma.$transaction(async (tx) => {
        await lockSubscription(tx, sub.id);
        const fresh = await tx.subscription.findFirst({
          where: {
            id: sub.id,
            currentPeriodEnd: { lte: now },
            status: { in: ['active', 'trialing', 'past_due', 'pending'] },
          },
        });
        if (!fresh) return null;
        const toStatus = fresh.cancelAtPeriodEnd ? SubscriptionStatus.canceled : SubscriptionStatus.expired;
        await tx.subscription.update({ where: { id: sub.id }, data: { status: toStatus } });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: sub.id,
            kind: toStatus === SubscriptionStatus.canceled ? 'canceled' : 'expired',
            fromStatus: fresh.status,
            toStatus,
            actorId,
            reason: 'Lifecycle maintenance (period end reached)',
            metadata: { evaluatedAt: now.toISOString() },
          },
        });
        await writeBillingAudit(tx, {
          actorId,
          action: 'billing.subscription.lifecycle_maintenance',
          targetType: 'Subscription',
          targetId: sub.id,
          metadata: { tenantId: sub.tenantId, toStatus },
        });
        return toStatus;
      });
      if (status === SubscriptionStatus.canceled) canceled += 1;
      if (status === SubscriptionStatus.expired) expired += 1;
    }
    return { evaluated: due.length, canceled, expired, processedAt: now.toISOString() };
  }
}
