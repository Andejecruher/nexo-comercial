-- Add durable WhatsApp quota buckets and send reservations (W2-B6.4)
-- Additive only: no data transformation, no drops.

CREATE TABLE "whatsapp_rate_buckets" (
    "scope" VARCHAR(50) NOT NULL,
    "bucket_key" VARCHAR(255) NOT NULL,
    "capacity" INTEGER NOT NULL,
    "refill_rate_per_second" DECIMAL(18,6) NOT NULL,
    "tokens" DECIMAL(18,6) NOT NULL,
    "last_updated" TIMESTAMPTZ(6) NOT NULL,
    "next_eligible_at" TIMESTAMPTZ(6),

    CONSTRAINT "whatsapp_rate_buckets_pkey" PRIMARY KEY ("scope", "bucket_key")
);

CREATE TABLE "whatsapp_send_reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "line_id" UUID,
    "phone_number_id" VARCHAR(64),
    "operation_type" VARCHAR(32) NOT NULL,
    "operation_id" UUID NOT NULL,
    "attempt_key" VARCHAR(64) NOT NULL,
    "recipient" VARCHAR(32),
    "status" VARCHAR(24) NOT NULL,
    "reserved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "expires_at" TIMESTAMPTZ(6),
    "next_eligible_at" TIMESTAMPTZ(6),

    CONSTRAINT "whatsapp_send_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "whatsapp_send_reservations_tenant_op_attempt_key" UNIQUE ("tenant_id", "operation_type", "operation_id", "attempt_key")
);

CREATE INDEX "whatsapp_send_reservations_status_reserved_idx"
    ON "whatsapp_send_reservations" ("status", "reserved_at");

CREATE INDEX "whatsapp_send_reservations_tenant_line_idx"
    ON "whatsapp_send_reservations" ("tenant_id", "line_id");
