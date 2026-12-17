-- CreateEnum
CREATE TYPE "plan_status" AS ENUM ('draft', 'published', 'archived');

-- CreateEnum
CREATE TYPE "plan_version_status" AS ENUM ('draft', 'published', 'superseded');

-- CreateEnum
CREATE TYPE "billing_period" AS ENUM ('monthly', 'annual');

-- CreateEnum
CREATE TYPE "plan_entitlement_kind" AS ENUM ('capability', 'limit', 'module');

-- CreateEnum
CREATE TYPE "subscription_status" AS ENUM ('pending', 'trialing', 'active', 'past_due', 'canceled', 'expired');

-- CreateEnum
CREATE TYPE "subscription_event_kind" AS ENUM ('created', 'activated', 'renewed', 'renewal_failed', 'canceled', 'cancel_at_period_end_scheduled', 'reactivated', 'expired', 'plan_change_scheduled', 'plan_change_applied', 'admin_assigned');

-- CreateEnum
CREATE TYPE "checkout_status" AS ENUM ('pending', 'paid', 'failed', 'canceled', 'expired');

-- CreateEnum
CREATE TYPE "payment_provider_kind" AS ENUM ('fake');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('pending', 'approved', 'rejected', 'canceled');

-- CreateEnum
CREATE TYPE "payment_event_type" AS ENUM ('payment_approved', 'payment_rejected', 'payment_pending', 'payment_canceled', 'renewal_approved', 'renewal_rejected');

-- CreateEnum
CREATE TYPE "payment_event_outcome" AS ENUM ('applied', 'duplicate', 'rejected_mismatch', 'rejected_unknown_checkout');

-- CreateEnum
CREATE TYPE "billing_invoice_status" AS ENUM ('issued', 'paid', 'void');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "legacy_commercial_exempt" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "status" "plan_status" NOT NULL DEFAULT 'draft',
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_versions" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "plan_version_status" NOT NULL DEFAULT 'draft',
    "published_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "plan_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_prices" (
    "id" UUID NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "billing_period" "billing_period" NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_entitlements" (
    "id" UUID NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "kind" "plan_entitlement_kind" NOT NULL,
    "capability" "tenant_capability_key",
    "limit_key" VARCHAR(64),
    "limit_value" BIGINT,
    "module_key" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "plan_price_id" UUID NOT NULL,
    "status" "subscription_status" NOT NULL DEFAULT 'pending',
    "current_period_start" TIMESTAMPTZ(6) NOT NULL,
    "current_period_end" TIMESTAMPTZ(6) NOT NULL,
    "trial_ends_at" TIMESTAMPTZ(6),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "pending_plan_version_id" UUID,
    "pending_plan_price_id" UUID,
    "checkout_session_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_events" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "kind" "subscription_event_kind" NOT NULL,
    "from_status" "subscription_status",
    "to_status" "subscription_status",
    "actor_id" UUID,
    "reason" VARCHAR(500),
    "correlation_id" VARCHAR(128),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_sessions" (
    "id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "plan_price_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "billing_period" "billing_period" NOT NULL,
    "status" "checkout_status" NOT NULL DEFAULT 'pending',
    "tenant_id" UUID,
    "company_name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "contact_email" VARCHAR(254) NOT NULL,
    "contact_phone" VARCHAR(30),
    "owner_full_name" VARCHAR(255) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "tenant_currency" VARCHAR(3) NOT NULL,
    "primary_color" VARCHAR(7) NOT NULL,
    "secondary_color" VARCHAR(7) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "checkout_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "checkout_session_id" UUID NOT NULL,
    "provider" "payment_provider_kind" NOT NULL,
    "provider_payment_id" VARCHAR(128) NOT NULL,
    "status" "payment_status" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "correlation_id" VARCHAR(128),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "provider" "payment_provider_kind" NOT NULL,
    "provider_event_id" VARCHAR(128) NOT NULL,
    "event_type" "payment_event_type" NOT NULL,
    "outcome" "payment_event_outcome" NOT NULL,
    "payment_id" UUID,
    "checkout_session_id" UUID,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "correlation_id" VARCHAR(128),
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "subscription_id" UUID,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_invoices" (
    "id" UUID NOT NULL,
    "folio" VARCHAR(32) NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "payment_id" UUID,
    "period_start" TIMESTAMPTZ(6) NOT NULL,
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "subtotal_minor" BIGINT NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" "billing_invoice_status" NOT NULL DEFAULT 'issued',
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_invoice_items" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_amount_minor" BIGINT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_plans_slug" ON "plans"("slug");

-- CreateIndex
CREATE INDEX "idx_plans_public_order" ON "plans"("status", "is_public", "sort_order");

-- CreateIndex
CREATE INDEX "idx_plan_versions_plan_status" ON "plan_versions"("plan_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_versions_plan_version" ON "plan_versions"("plan_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_versions_plan_id" ON "plan_versions"("plan_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_prices_version_period_currency" ON "plan_prices"("plan_version_id", "billing_period", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_prices_version_id" ON "plan_prices"("plan_version_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_entitlements_version_capability" ON "plan_entitlements"("plan_version_id", "capability");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_entitlements_version_limit" ON "plan_entitlements"("plan_version_id", "limit_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_plan_entitlements_version_module" ON "plan_entitlements"("plan_version_id", "module_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_subscriptions_tenant" ON "subscriptions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_subscriptions_checkout" ON "subscriptions"("checkout_session_id");

-- CreateIndex
CREATE INDEX "idx_subscriptions_status_period_end" ON "subscriptions"("status", "current_period_end");

-- CreateIndex
CREATE INDEX "idx_subscription_events_subscription_created" ON "subscription_events"("subscription_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_checkout_sessions_idempotency" ON "checkout_sessions"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_checkout_sessions_tenant" ON "checkout_sessions"("tenant_id");

-- CreateIndex
CREATE INDEX "idx_checkout_sessions_status_expires" ON "checkout_sessions"("status", "expires_at");

-- CreateIndex
CREATE INDEX "idx_checkout_sessions_slug" ON "checkout_sessions"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payments_checkout" ON "payments"("checkout_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payments_provider_id" ON "payments"("provider", "provider_payment_id");

-- CreateIndex
CREATE INDEX "idx_payment_events_checkout_received" ON "payment_events"("checkout_session_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_events_provider_id" ON "payment_events"("provider", "provider_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_billing_invoices_folio" ON "billing_invoices"("folio");

-- CreateIndex
CREATE INDEX "idx_billing_invoices_tenant_issued" ON "billing_invoices"("tenant_id", "issued_at");

-- AddForeignKey
ALTER TABLE "plan_versions" ADD CONSTRAINT "plan_versions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "plan_prices" ADD CONSTRAINT "plan_prices_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "plan_versions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "plan_versions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "plan_versions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_version_id_plan_price_id_fkey" FOREIGN KEY ("plan_version_id", "plan_price_id") REFERENCES "plan_prices"("plan_version_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pending_plan_version_id_fkey" FOREIGN KEY ("pending_plan_version_id") REFERENCES "plan_versions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pending_plan_version_id_pending_plan_price_i_fkey" FOREIGN KEY ("pending_plan_version_id", "pending_plan_price_id") REFERENCES "plan_prices"("plan_version_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_checkout_session_id_fkey" FOREIGN KEY ("checkout_session_id") REFERENCES "checkout_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "plan_versions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_plan_version_id_plan_price_id_fkey" FOREIGN KEY ("plan_version_id", "plan_price_id") REFERENCES "plan_prices"("plan_version_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_checkout_session_id_fkey" FOREIGN KEY ("checkout_session_id") REFERENCES "checkout_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_checkout_session_id_fkey" FOREIGN KEY ("checkout_session_id") REFERENCES "checkout_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "billing_invoices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Phase 4 integrity checks. Money is integer minor units; no floating point.
ALTER TABLE "plan_prices" ADD CONSTRAINT "chk_plan_prices_amount_nonnegative"
  CHECK ("amount_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "plan_versions" ADD CONSTRAINT "chk_plan_versions_version_positive"
  CHECK ("version" > 0);
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "chk_plan_entitlements_exactly_one_target"
  CHECK (
    ("kind" = 'capability' AND "capability" IS NOT NULL AND "limit_key" IS NULL AND "module_key" IS NULL)
    OR ("kind" = 'limit' AND "capability" IS NULL AND "limit_key" IS NOT NULL AND "limit_value" IS NOT NULL AND "module_key" IS NULL AND "limit_value" >= 0)
    OR ("kind" = 'module' AND "capability" IS NULL AND "limit_key" IS NULL AND "module_key" IS NOT NULL)
  );
ALTER TABLE "subscriptions" ADD CONSTRAINT "chk_subscriptions_period"
  CHECK ("current_period_end" > "current_period_start"
    AND (("pending_plan_version_id" IS NULL AND "pending_plan_price_id" IS NULL)
      OR ("pending_plan_version_id" IS NOT NULL AND "pending_plan_price_id" IS NOT NULL)));
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "chk_checkout_sessions_amount"
  CHECK ("amount_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$' AND "tenant_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_amount"
  CHECK ("amount_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "payment_events" ADD CONSTRAINT "chk_payment_events_amount"
  CHECK ("amount_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "billing_invoices" ADD CONSTRAINT "chk_billing_invoices_totals"
  CHECK ("subtotal_minor" >= 0 AND "total_minor" >= 0 AND "total_minor" = "subtotal_minor"
    AND "currency" ~ '^[A-Z]{3}$' AND "period_end" > "period_start");
ALTER TABLE "billing_invoice_items" ADD CONSTRAINT "chk_billing_invoice_items_amounts"
  CHECK ("quantity" > 0 AND "unit_amount_minor" >= 0 AND "amount_minor" >= 0
    AND "amount_minor" = "unit_amount_minor" * "quantity");
-- Transitional policy: every tenant row existing at deploy time keeps
-- legacy_commercial_exempt = true (DEFAULT above) until a subscription is
-- explicitly assigned, which clears the flag in the same transaction.
