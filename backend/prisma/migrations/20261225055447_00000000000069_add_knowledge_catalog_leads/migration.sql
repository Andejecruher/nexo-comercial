-- Fase 3 — Base de conocimiento, catálogo comercial y registro de leads.
-- Aditivo y forward-only: sin DROP, sin cambios a tablas/contratos existentes.
-- El drift de default de línea base (ALTER COLUMN "id" DROP DEFAULT y los
-- renames de índices de whatsapp_send_reservations) se excluye deliberadamente,
-- siguiendo la convención del repo (ver nota de la migración 62).

-- ── Enums de dominio ───────────────────────────────────────────────────────────
CREATE TYPE "knowledge_article_category" AS ENUM ('faq', 'policies', 'shipping', 'payments', 'locations', 'hours', 'general');

CREATE TYPE "commercial_lead_intent_type" AS ENUM ('quote', 'order_intent', 'callback', 'partnership');

-- ── Base de conocimiento ───────────────────────────────────────────────────────
CREATE TABLE "knowledge_articles" (
    "id" UUID NOT NULL,
    "topic_id" UUID,
    "category" "knowledge_article_category" NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "content" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_published" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "tenant_id" UUID NOT NULL,

    CONSTRAINT "knowledge_articles_pkey" PRIMARY KEY ("id")
);

-- ── Catálogo comercial ─────────────────────────────────────────────────────────
CREATE TABLE "catalog_items" (
    "id" UUID NOT NULL,
    "sku" VARCHAR(100) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "category" VARCHAR(100) NOT NULL,
    "short_description" VARCHAR(500) NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "promo_price" DECIMAL(12,2),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'MXN',
    "in_stock" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "tenant_id" UUID NOT NULL,

    CONSTRAINT "catalog_items_pkey" PRIMARY KEY ("id")
);

-- ── Leads comerciales ──────────────────────────────────────────────────────────
CREATE TABLE "commercial_leads" (
    "id" UUID NOT NULL,
    "folio" VARCHAR(60) NOT NULL,
    "citizen_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "topic_id" UUID,
    "intent_type" "commercial_lead_intent_type" NOT NULL,
    "status" VARCHAR(30) NOT NULL DEFAULT 'open',
    "summary" TEXT NOT NULL,
    "items" JSONB,
    "estimated_budget" DECIMAL(12,2),
    "preferred_contact_time" VARCHAR(100),
    "assigned_department_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "tenant_id" UUID NOT NULL,

    CONSTRAINT "commercial_leads_pkey" PRIMARY KEY ("id")
);

-- ── Índices ────────────────────────────────────────────────────────────────────
CREATE INDEX "knowledge_articles_tenant_id_is_published_category_idx" ON "knowledge_articles"("tenant_id", "is_published", "category");

CREATE INDEX "knowledge_articles_tenant_id_topic_id_idx" ON "knowledge_articles"("tenant_id", "topic_id");

CREATE INDEX "catalog_items_tenant_id_is_active_in_stock_category_idx" ON "catalog_items"("tenant_id", "is_active", "in_stock", "category");

CREATE UNIQUE INDEX "catalog_items_tenant_id_sku_key" ON "catalog_items"("tenant_id", "sku");

CREATE INDEX "commercial_leads_tenant_id_conversation_id_status_idx" ON "commercial_leads"("tenant_id", "conversation_id", "status");

CREATE INDEX "commercial_leads_tenant_id_citizen_id_created_at_idx" ON "commercial_leads"("tenant_id", "citizen_id", "created_at");

CREATE UNIQUE INDEX "commercial_leads_tenant_id_folio_key" ON "commercial_leads"("tenant_id", "folio");

-- ── Foreign keys ───────────────────────────────────────────────────────────────
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "ai_topics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_citizen_id_fkey" FOREIGN KEY ("citizen_id") REFERENCES "citizens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "ai_topics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_assigned_department_id_fkey" FOREIGN KEY ("assigned_department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
