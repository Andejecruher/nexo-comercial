import {
  CheckoutStatus,
  PaymentEventOutcome,
  PaymentEventType,
  PaymentStatus,
  PlanVersionStatus,
  SubscriptionStatus,
  TenantStatus,
} from '@prisma/client';
import { AppError } from '../../utils/app-error';
import { mapPrismaError } from '../../utils/prisma-errors';
import { enqueueAuthorizationInvalidation } from '../authorization/authorization-invalidation.service';
import type { TenantProvisioningService } from '../tenants/tenant-provisioning.service';
import type { Prisma, PrismaClient } from '@prisma/client';
import { writeBillingAudit } from './billing-audit';
import { CreateCheckoutSchema, FakePaymentScenarioSchema } from './billing.contract';
import { periodEnd } from './billing.domain';
import { issueBillingInvoice } from './billing-subscriptions.service';
import { reconcilePlanCapabilities } from './plan-capability-reconciliation';
import {
  FakePaymentProvider,
  fakePaymentsEnabled,
  unavailableError,
  type FakeOutcome,
  type PaymentProvider,
} from './payment-provider';

/**
 * Checkout + simulated payment processing (Phase 4).
 *
 * Trust boundary: the client selects a published `planPriceId` and supplies
 * registration data. Amount, currency, period and entitlements ALWAYS come
 * from the persisted published price/version rows. A subscription activates
 * only after a provider event whose amount/currency match the persisted
 * checkout intent; the fake provider derives its result server-side and is
 * disabled outside local environments. No card data exists anywhere here.
 */

const CHECKOUT_TTL_MS = 30 * 60_000;

const conflict = (code: string, message: string) => new AppError(message, 409, code);
const notFound = () => new AppError('Checkout not found', 404, 'CHECKOUT_NOT_FOUND');

export function serializeCheckout(checkout: {
  id: string;
  idempotencyKey: string;
  status: string;
  amountMinor: bigint;
  currency: string;
  billingPeriod: string;
  planVersionId: string;
  planPriceId: string;
  tenantId: string | null;
  expiresAt: Date;
  createdAt: Date;
  payment?: { id: string; status: string; providerPaymentId: string } | null;
}) {
  return {
    id: checkout.id,
    status: checkout.status,
    amountMinor: checkout.amountMinor.toString(),
    currency: checkout.currency,
    billingPeriod: checkout.billingPeriod,
    planVersionId: checkout.planVersionId,
    planPriceId: checkout.planPriceId,
    tenantId: checkout.tenantId,
    expiresAt: checkout.expiresAt.toISOString(),
    createdAt: checkout.createdAt.toISOString(),
    payment: checkout.payment
      ? {
          id: checkout.payment.id,
          status: checkout.payment.status,
          providerPaymentId: checkout.payment.providerPaymentId,
        }
      : null,
  };
}

export interface ProcessPaymentEventInput {
  provider: 'fake';
  providerEventId: string;
  providerPaymentId: string;
  eventType: PaymentEventType;
  amountMinor: bigint;
  currency: string;
  checkoutSessionId: string;
  correlationId?: string;
}

export class CheckoutService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly provisioning: Pick<TenantProvisioningService, 'provision'>,
    private readonly provider: PaymentProvider = new FakePaymentProvider(),
  ) {}

  async createCheckout(input: unknown, idempotencyKey: string) {
    const data = CreateCheckoutSchema.parse(input);
    const price = await this.prisma.planPrice.findUnique({
      where: { id: data.planPriceId },
      include: { planVersion: { include: { plan: true } } },
    });
    if (
      !price ||
      price.planVersion.status !== PlanVersionStatus.published ||
      price.planVersion.plan.status !== 'published' ||
      !price.planVersion.plan.isPublic
    ) {
      throw conflict('PLAN_PRICE_NOT_PUBLISHED', 'The selected price is not a published public offer');
    }

    const expiresAt = new Date(Date.now() + CHECKOUT_TTL_MS);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.checkoutSession.findUnique({ where: { idempotencyKey } });
        if (existing) {
          if (
            existing.planPriceId !== data.planPriceId ||
            existing.contactEmail !== data.registration.contactEmail ||
            existing.slug !== data.registration.slug
          ) {
            throw conflict('IDEMPOTENCY_KEY_CONFLICT', 'Idempotency key was already used for a different checkout');
          }
          return serializeCheckout(existing);
        }
        const checkout = await tx.checkoutSession.create({
          data: {
            idempotencyKey,
            planVersionId: price.planVersionId,
            planPriceId: price.id,
            amountMinor: price.amountMinor,
            currency: price.currency,
            billingPeriod: price.billingPeriod,
            expiresAt,
            companyName: data.registration.name,
            slug: data.registration.slug,
            contactEmail: data.registration.contactEmail,
            contactPhone: data.registration.contactPhone ?? null,
            ownerFullName: data.registration.ownerFullName,
            timezone: data.registration.timezone,
            tenantCurrency: data.registration.currency,
            primaryColor: data.registration.primaryColor,
            secondaryColor: data.registration.secondaryColor,
          },
        });
        await writeBillingAudit(tx, {
          actorId: null,
          action: 'billing.checkout.create',
          targetType: 'CheckoutSession',
          targetId: checkout.id,
          metadata: {
            planPriceId: price.id,
            amountMinor: price.amountMinor.toString(),
            currency: price.currency,
            billingPeriod: price.billingPeriod,
          },
        });
        return serializeCheckout(checkout);
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      // Concurrent replay with the same key: return the winning checkout.
      const existing = await this.prisma.checkoutSession.findUnique({ where: { idempotencyKey } }).catch(() => null);
      if (existing && existing.planPriceId === data.planPriceId) return serializeCheckout(existing);
      throw mapPrismaError(error);
    }
  }

  async getCheckout(id: string, idempotencyKey: string) {
    const checkout = await this.prisma.checkoutSession.findUnique({
      where: { id },
      include: { payment: true },
    });
    if (!checkout || checkout.idempotencyKey !== idempotencyKey) throw notFound();
    await this.expireIfDue(checkout.id, checkout.status, checkout.expiresAt);
    const fresh = await this.prisma.checkoutSession.findUniqueOrThrow({
      where: { id },
      include: { payment: true },
    });
    return serializeCheckout(fresh);
  }

  /** Local simulation endpoint logic. The client picks the scenario only;
   * provider amounts come from the persisted checkout row. */
  async simulateFakePayment(id: string, idempotencyKey: string, input: unknown) {
    const { outcome } = FakePaymentScenarioSchema.parse(input);
    if (!fakePaymentsEnabled()) throw unavailableError();
    const checkout = await this.prisma.checkoutSession.findUnique({ where: { id } });
    if (!checkout || checkout.idempotencyKey !== idempotencyKey) throw notFound();
    if (checkout.status === CheckoutStatus.paid) {
      if (!checkout.tenantId) await this.completeProvisioning(id);
      return this.getCheckout(id, idempotencyKey);
    }
    if (checkout.status !== CheckoutStatus.pending) {
      throw conflict('CHECKOUT_NOT_PAYABLE', `Checkout in status ${checkout.status} cannot be paid`);
    }
    await this.expireIfDue(id, checkout.status, checkout.expiresAt);
    const fresh = await this.prisma.checkoutSession.findUniqueOrThrow({ where: { id } });
    if (fresh.status !== CheckoutStatus.pending) {
      throw conflict('CHECKOUT_NOT_PAYABLE', 'Checkout is no longer payable');
    }

    const charge = this.provider.charge(
      {
        checkoutId: fresh.id,
        amountMinor: fresh.amountMinor,
        currency: fresh.currency,
        billingPeriod: fresh.billingPeriod,
      },
      outcome as FakeOutcome,
    );
    const eventType =
      outcome === 'approved'
        ? PaymentEventType.payment_approved
        : outcome === 'rejected'
          ? PaymentEventType.payment_rejected
          : PaymentEventType.payment_pending;
    await this.processPaymentEvent({
      provider: 'fake',
      providerEventId: charge.providerEventId,
      providerPaymentId: charge.providerPaymentId,
      eventType,
      amountMinor: charge.amountMinor,
      currency: charge.currency,
      checkoutSessionId: fresh.id,
      correlationId: charge.correlationId,
    });
    return this.getCheckout(id, idempotencyKey);
  }

  /**
   * Provider-event evidence is written once. A compatible approved replay
   * can finish activation if the original activation transaction failed.
   */
  async processPaymentEvent(input: ProcessPaymentEventInput) {
    const paymentStatus =
      input.eventType === PaymentEventType.payment_approved
        ? PaymentStatus.approved
        : input.eventType === PaymentEventType.payment_rejected
          ? PaymentStatus.rejected
          : input.eventType === PaymentEventType.payment_canceled
            ? PaymentStatus.canceled
            : PaymentStatus.pending;

    const processed = await this.prisma.$transaction(async (tx) => {
      const eventKey = `billing-event:${input.provider}:${input.providerEventId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${eventKey}, 0))`;
      const existingEvent = await tx.paymentEvent.findUnique({
        where: { provider_providerEventId: { provider: input.provider, providerEventId: input.providerEventId } },
        include: { payment: { select: { providerPaymentId: true } } },
      });
      if (existingEvent) {
        const shouldProvision =
          existingEvent.outcome === PaymentEventOutcome.applied &&
          existingEvent.eventType === PaymentEventType.payment_approved &&
          existingEvent.checkoutSessionId === input.checkoutSessionId &&
          existingEvent.eventType === input.eventType &&
          existingEvent.amountMinor === input.amountMinor &&
          existingEvent.currency === input.currency &&
          existingEvent.payment?.providerPaymentId === input.providerPaymentId;
        return { result: { outcome: 'duplicate' as const, eventId: existingEvent.id }, shouldProvision };
      }

      await tx.$queryRaw`SELECT id FROM checkout_sessions WHERE id = ${input.checkoutSessionId}::uuid FOR UPDATE`;
      const checkout = await tx.checkoutSession.findUnique({ where: { id: input.checkoutSessionId } });
      if (!checkout) {
        await this.recordEvent(tx, input, PaymentEventOutcome.rejected_unknown_checkout, null, null);
        return { result: { outcome: 'rejected_unknown_checkout' as const }, shouldProvision: false };
      }
      if (checkout.amountMinor !== input.amountMinor || checkout.currency !== input.currency) {
        await this.recordEvent(tx, input, PaymentEventOutcome.rejected_mismatch, null, checkout.id);
        return { result: { outcome: 'rejected_mismatch' as const }, shouldProvision: false };
      }

      const existingPayment = await tx.payment.findUnique({
        where: { checkoutSessionId: checkout.id },
      });
      if (
        checkout.status === CheckoutStatus.expired ||
        (checkout.status === CheckoutStatus.pending && checkout.expiresAt.getTime() <= Date.now())
      ) {
        throw conflict('CHECKOUT_NOT_PAYABLE', 'Checkout is no longer payable');
      }
      let paymentId: string;
      if (!existingPayment) {
        const payment = await tx.payment.create({
          data: {
            checkoutSessionId: checkout.id,
            provider: input.provider,
            providerPaymentId: input.providerPaymentId,
            status: paymentStatus,
            amountMinor: input.amountMinor,
            currency: input.currency,
            correlationId: input.correlationId ?? null,
          },
          select: { id: true },
        });
        paymentId = payment.id;
      } else {
        if (existingPayment.status !== PaymentStatus.pending && existingPayment.status !== paymentStatus) {
          throw conflict('PAYMENT_ALREADY_SETTLED', 'Checkout payment already reached a final status');
        }
        if (existingPayment.status === PaymentStatus.pending) {
          await tx.payment.update({
            where: { id: existingPayment.id },
            data: { status: paymentStatus, providerPaymentId: input.providerPaymentId },
          });
        }
        paymentId = existingPayment.id;
      }
      await tx.paymentEvent.create({
        data: {
          provider: input.provider,
          providerEventId: input.providerEventId,
          eventType: input.eventType,
          outcome: PaymentEventOutcome.applied,
          paymentId,
          checkoutSessionId: checkout.id,
          amountMinor: input.amountMinor,
          currency: input.currency,
          correlationId: input.correlationId ?? null,
        },
      });
      if (paymentStatus === PaymentStatus.approved) {
        await tx.checkoutSession.update({
          where: { id: checkout.id },
          data: { status: CheckoutStatus.paid },
        });
      } else if (paymentStatus === PaymentStatus.rejected || paymentStatus === PaymentStatus.canceled) {
        await tx.checkoutSession.update({
          where: { id: checkout.id },
          data: { status: paymentStatus === PaymentStatus.rejected ? CheckoutStatus.failed : CheckoutStatus.canceled },
        });
      }
      await writeBillingAudit(tx, {
        actorId: null,
        action: 'billing.payment.processed',
        targetType: 'Payment',
        targetId: paymentId,
        metadata: {
          checkoutSessionId: checkout.id,
          providerEventId: input.providerEventId,
          eventType: input.eventType,
          outcome: 'applied',
        },
      });
      return {
        result: { outcome: 'applied' as const, paymentId },
        shouldProvision: paymentStatus === PaymentStatus.approved,
      };
    });

    if (processed.shouldProvision) {
      await this.completeProvisioning(input.checkoutSessionId);
    }
    return processed.result;
  }

  /**
   * Payment commits first so a compatible replay can retry a rolled-back activation.
   * The tenant, subscription, capability, invoice and invitation rows commit
   * together; only the checkout's own committed link is reusable.
   */
  async completeProvisioning(checkoutId: string) {
    const checkout = await this.prisma.checkoutSession.findUnique({ where: { id: checkoutId } });
    if (!checkout) throw notFound();
    if (checkout.status !== CheckoutStatus.paid) {
      throw conflict('CHECKOUT_NOT_PAID', 'Provisioning requires an approved payment');
    }
    if (checkout.tenantId) return { tenantId: checkout.tenantId, alreadyProvisioned: true };

    try {
      const provisioned = await this.provisioning.provision(
        {
          name: checkout.companyName,
          slug: checkout.slug,
          contactEmail: checkout.contactEmail,
          ...(checkout.contactPhone !== null ? { contactPhone: checkout.contactPhone } : {}),
          ownerFullName: checkout.ownerFullName,
          timezone: checkout.timezone,
          currency: checkout.tenantCurrency,
          primaryColor: checkout.primaryColor,
          secondaryColor: checkout.secondaryColor,
        },
        undefined,
        { afterCreate: (tx, { tenant, owner }) => this.activateCheckout(tx, checkoutId, tenant.id, owner.id) },
      );
      return { tenantId: provisioned.tenant.id, alreadyProvisioned: false };
    } catch (error) {
      const fresh = await this.prisma.checkoutSession.findUnique({ where: { id: checkoutId } });
      if (fresh?.tenantId) return { tenantId: fresh.tenantId, alreadyProvisioned: true };
      throw error;
    }
  }

  private async activateCheckout(
    tx: Prisma.TransactionClient,
    checkoutId: string,
    tenantId: string,
    ownerId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM checkout_sessions WHERE id = ${checkoutId}::uuid FOR UPDATE`;
    const checkout = await tx.checkoutSession.findUniqueOrThrow({ where: { id: checkoutId } });
    const payment = await tx.payment.findUnique({ where: { checkoutSessionId: checkoutId } });
    if (
      checkout.tenantId || checkout.status !== CheckoutStatus.paid ||
      payment?.status !== PaymentStatus.approved ||
      payment.amountMinor !== checkout.amountMinor || payment.currency !== checkout.currency
    ) {
      throw conflict('CHECKOUT_NOT_PROVISIONABLE', 'Checkout is already linked or lacks a matching approved payment');
    }
    const version = await tx.planVersion.findUniqueOrThrow({
      where: { id: checkout.planVersionId },
      include: { plan: true },
    });
    const start = new Date();
    const end = periodEnd(start, checkout.billingPeriod);

    const subscription = await tx.subscription.create({
      data: {
        tenantId,
        planVersionId: checkout.planVersionId,
        planPriceId: checkout.planPriceId,
        status: SubscriptionStatus.active,
        currentPeriodStart: start,
        currentPeriodEnd: end,
        checkoutSessionId: checkout.id,
      },
    });
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: subscription.id,
        kind: 'activated',
        fromStatus: SubscriptionStatus.pending,
        toStatus: SubscriptionStatus.active,
        correlationId: payment.correlationId,
        metadata: { checkoutSessionId: checkout.id, planSlug: version.plan.slug },
      },
    });
    // A self-service purchase with an approved payment makes the company
    // operational. Access still requires an activated membership, so this
    // never grants workspace access by itself; an administrative suspension
    // remains effective for any later transition.
    await tx.tenant.update({
      where: { id: tenantId },
      data: { legacyCommercialExempt: false, status: TenantStatus.active },
    });
    await enqueueAuthorizationInvalidation(tx, {
      subject: 'tenant',
      subjectId: tenantId,
      tenantId,
      reason: 'tenant.status_changed',
    });
    await reconcilePlanCapabilities(tx, {
      tenantId,
      planVersionId: checkout.planVersionId,
      accountableUserId: ownerId,
      includeCheckoutCapabilities: true,
      reason: `Included in plan ${version.plan.slug} v${version.version} (checkout provisioning)`,
    });
    await issueBillingInvoice(tx, {
      tenantId,
      subscriptionId: subscription.id,
      paymentId: payment.id,
      periodStart: start,
      periodEnd: end,
      amountMinor: checkout.amountMinor,
      currency: checkout.currency,
      description: `Suscripción ${version.plan.name} (${checkout.billingPeriod === 'monthly' ? 'mensual' : 'anual'}) — documento interno, no fiscal`,
    });
    await tx.checkoutSession.update({ where: { id: checkoutId }, data: { tenantId } });
    await writeBillingAudit(tx, {
      actorId: null,
      action: 'billing.subscription.activate',
      targetType: 'Subscription',
      targetId: subscription.id,
      metadata: { tenantId, checkoutSessionId: checkout.id, planVersionId: checkout.planVersionId },
    });
  }

  private async recordEvent(
    tx: Prisma.TransactionClient,
    input: ProcessPaymentEventInput,
    outcome: PaymentEventOutcome,
    paymentId: string | null,
    checkoutSessionId: string | null,
  ) {
    await tx.paymentEvent.create({
      data: {
        provider: input.provider,
        providerEventId: input.providerEventId,
        eventType: input.eventType,
        outcome,
        paymentId,
        checkoutSessionId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        correlationId: input.correlationId ?? null,
      },
    });
  }

  private async expireIfDue(id: string, status: string, expiresAt: Date) {
    if (status !== CheckoutStatus.pending || expiresAt.getTime() > Date.now()) return;
    await this.prisma.checkoutSession.updateMany({
      where: { id, status: CheckoutStatus.pending },
      data: { status: CheckoutStatus.expired },
    });
  }
}
