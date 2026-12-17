-- Phase 6: multi-tenant commercial catalog.
--
-- Additive only:
--  * `catalog` joins the closed capability enum. No capability row is
--    created: every tenant keeps it disabled until platform administration
--    enables the row AND the commercial gate admits it (capability
--    entitlement `catalog` or the Phase 4 module entitlement `catalog` on a
--    usable subscription; legacy-exempt tenants unchanged).
--  * The catalog references inventory products/variants; it never copies
--    stock. Availability is derived from InventoryBalance at read time.
--  * Every private row carries tenant_id and composite FKs to (tenant_id, id)
--    make cross-tenant references physically impossible.
--  * The three catalog tenant permissions are catalogue rows, NOT grants.
--
-- No tenant is enabled and no catalog data is seeded.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'catalog';

CREATE TYPE "catalog_item_status" AS ENUM ('draft', 'published', 'unpublished', 'archived');
CREATE TYPE "catalog_price_visibility" AS ENUM ('visible', 'hidden', 'on_request');
CREATE TYPE "catalog_out_of_stock_behavior" AS ENUM ('show_unavailable', 'hide');

CREATE TABLE "commercial_catalogs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(1000),
    "public_slug" VARCHAR(100) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "contact_email" VARCHAR(254),
    "contact_phone" VARCHAR(30),
    "whatsapp_phone" VARCHAR(30),
    "show_prices" BOOLEAN NOT NULL DEFAULT true,
    "out_of_stock_behavior" "catalog_out_of_stock_behavior" NOT NULL DEFAULT 'show_unavailable',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "commercial_catalogs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "catalog_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "category_id" UUID,
    "slug" VARCHAR(160) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000),
    "status" "catalog_item_status" NOT NULL DEFAULT 'draft',
    "price_visibility" "catalog_price_visibility" NOT NULL DEFAULT 'visible',
    "is_featured" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "catalog_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog_item_variants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "price_minor" BIGINT,
    "currency" CHAR(3) NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "catalog_item_variants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog_images" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "storage_key" VARCHAR(1024) NOT NULL,
    "mime_type" VARCHAR(64) NOT NULL DEFAULT 'image/webp',
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_images_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_commercial_catalogs_tenant" ON "commercial_catalogs"("tenant_id");
CREATE UNIQUE INDEX "uq_commercial_catalogs_public_slug" ON "commercial_catalogs"("public_slug");
CREATE INDEX "idx_commercial_catalogs_slug_active" ON "commercial_catalogs"("public_slug", "is_active");
CREATE UNIQUE INDEX "uq_commercial_catalogs_tenant_id" ON "commercial_catalogs"("tenant_id", "id");

CREATE INDEX "idx_catalog_items_tenant_status" ON "catalog_items"("tenant_id", "status");
CREATE INDEX "idx_catalog_items_tenant_category" ON "catalog_items"("tenant_id", "category_id");
CREATE UNIQUE INDEX "uq_catalog_items_catalog_product" ON "catalog_items"("catalog_id", "product_id");
CREATE UNIQUE INDEX "uq_catalog_items_catalog_slug" ON "catalog_items"("catalog_id", "slug");
CREATE UNIQUE INDEX "uq_catalog_items_tenant_id" ON "catalog_items"("tenant_id", "id");

CREATE INDEX "idx_catalog_item_variants_tenant_variant" ON "catalog_item_variants"("tenant_id", "variant_id");
CREATE UNIQUE INDEX "uq_catalog_item_variants_item_variant" ON "catalog_item_variants"("catalog_item_id", "variant_id");
CREATE UNIQUE INDEX "uq_catalog_item_variants_tenant_id" ON "catalog_item_variants"("tenant_id", "id");

CREATE UNIQUE INDEX "uq_catalog_images_storage_key" ON "catalog_images"("storage_key");
CREATE INDEX "idx_catalog_images_tenant_item" ON "catalog_images"("tenant_id", "catalog_item_id");
CREATE UNIQUE INDEX "uq_catalog_images_tenant_id" ON "catalog_images"("tenant_id", "id");
CREATE UNIQUE INDEX "uq_catalog_images_item_sort" ON "catalog_images"("catalog_item_id", "sort_order");
-- One primary image per publication, enforced physically.
CREATE UNIQUE INDEX "uq_catalog_images_item_primary" ON "catalog_images"("catalog_item_id") WHERE "is_primary";

ALTER TABLE "commercial_catalogs" ADD CONSTRAINT "commercial_catalogs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_tenant_id_catalog_id_fkey" FOREIGN KEY ("tenant_id", "catalog_id") REFERENCES "commercial_catalogs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "product_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_item_variants" ADD CONSTRAINT "catalog_item_variants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_item_variants" ADD CONSTRAINT "catalog_item_variants_tenant_id_catalog_item_id_fkey" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "catalog_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "catalog_item_variants" ADD CONSTRAINT "catalog_item_variants_tenant_id_variant_id_fkey" FOREIGN KEY ("tenant_id", "variant_id") REFERENCES "product_variants"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_images" ADD CONSTRAINT "catalog_images_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "catalog_images" ADD CONSTRAINT "catalog_images_tenant_id_catalog_item_id_fkey" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "catalog_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- CHECK constraints (physical integrity)
ALTER TABLE "commercial_catalogs" ADD CONSTRAINT "ck_commercial_catalogs_slug_format" CHECK ("public_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "commercial_catalogs" ADD CONSTRAINT "ck_commercial_catalogs_contact_email" CHECK ("contact_email" IS NULL OR "contact_email" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$');
ALTER TABLE "commercial_catalogs" ADD CONSTRAINT "ck_commercial_catalogs_phone_format" CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^\+?[0-9 ()-]{6,30}$');
ALTER TABLE "commercial_catalogs" ADD CONSTRAINT "ck_commercial_catalogs_whatsapp_format" CHECK ("whatsapp_phone" IS NULL OR "whatsapp_phone" ~ '^\+?[0-9]{6,30}$');
ALTER TABLE "catalog_items" ADD CONSTRAINT "ck_catalog_items_slug_format" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "catalog_items" ADD CONSTRAINT "ck_catalog_items_title_nonempty" CHECK (length(btrim("title")) > 0);
ALTER TABLE "catalog_items" ADD CONSTRAINT "ck_catalog_items_archive_shape" CHECK ("archived_at" IS NULL OR "status" = 'archived');
ALTER TABLE "catalog_item_variants" ADD CONSTRAINT "ck_catalog_item_variants_price_nonnegative" CHECK ("price_minor" IS NULL OR "price_minor" >= 0);
ALTER TABLE "catalog_item_variants" ADD CONSTRAINT "ck_catalog_item_variants_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "catalog_images" ADD CONSTRAINT "ck_catalog_images_dimensions" CHECK ("width" > 0 AND "height" > 0);
ALTER TABLE "catalog_images" ADD CONSTRAINT "ck_catalog_images_webp_only" CHECK ("mime_type" = 'image/webp');

-- Tenant catalog permissions (catalogue rows only; grants are explicit).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN (
      'tenant.catalog.read',
      'tenant.catalog.manage',
      'tenant.catalog.publish'
    )
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant catalog permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant catalog', 'tenant.catalog.read', 'tenant',
     'Read the commercial catalog, its publications and images inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant catalog', 'tenant.catalog.manage', 'tenant',
     'Create and edit publications, prices, variants, images and storefront settings inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Publish tenant catalog', 'tenant.catalog.publish', 'tenant',
     'Publish, unpublish and archive commercial publications and open the public storefront inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END $$;
