-- Phase 5: multi-tenant inventory management.
--
-- Additive only:
--  * `inventory` joins the closed capability enum. No capability row is
--    created, so every tenant keeps inventory disabled until platform
--    administration enables the row AND the commercial gate admits it
--    (capability entitlement `inventory` or Phase 4 module entitlement
--    `inventory` on a usable subscription; legacy-exempt tenants unchanged).
--  * Inventory master data, balances and immutable movements. Every private
--    row carries tenant_id; composite FKs to (tenant_id, id) make cross-tenant
--    references physically impossible.
--  * The four inventory tenant permissions are catalogue rows, NOT grants:
--    they are never attached to any role by this migration.
--
-- No tenant is enabled, no stock is seeded and no provider is called.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'inventory';

CREATE TYPE "inventory_product_kind" AS ENUM ('physical', 'service');
CREATE TYPE "inventory_movement_type" AS ENUM ('input', 'output', 'adjustment', 'transfer', 'reversal');

-- CreateTable
CREATE TABLE "product_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "category_id" UUID,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(1000),
    "kind" "inventory_product_kind" NOT NULL DEFAULT 'physical',
    "unit" VARCHAR(32) NOT NULL DEFAULT 'unit',
    "currency" CHAR(3) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "sku" VARCHAR(80) NOT NULL,
    "barcode" VARCHAR(80),
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "min_stock" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "reference_price_minor" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "address" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_locations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouse_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_balances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "inventory_movement_type" NOT NULL,
    "actor_id" UUID NOT NULL,
    "reference" VARCHAR(120),
    "reason" VARCHAR(500),
    "idempotency_key" VARCHAR(128),
    "request_hash" VARCHAR(64) NOT NULL,
    "reverses_movement_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movement_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "movement_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "previous_balance" DECIMAL(18,3),
    "source_warehouse_id" UUID,
    "source_location_id" UUID,
    "destination_warehouse_id" UUID,
    "destination_location_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_movement_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_product_categories_tenant_active" ON "product_categories"("tenant_id", "is_active");

CREATE UNIQUE INDEX "uq_product_categories_tenant_slug" ON "product_categories"("tenant_id", "slug");

CREATE UNIQUE INDEX "uq_product_categories_tenant_id" ON "product_categories"("tenant_id", "id");

CREATE INDEX "idx_products_tenant_category" ON "products"("tenant_id", "category_id");

CREATE INDEX "idx_products_tenant_active_kind" ON "products"("tenant_id", "is_active", "kind");

CREATE INDEX "idx_products_tenant_name" ON "products"("tenant_id", "name");

CREATE UNIQUE INDEX "uq_products_tenant_id" ON "products"("tenant_id", "id");

CREATE INDEX "idx_product_variants_tenant_product" ON "product_variants"("tenant_id", "product_id");

CREATE UNIQUE INDEX "uq_product_variants_tenant_sku" ON "product_variants"("tenant_id", "sku");

CREATE UNIQUE INDEX "uq_product_variants_tenant_id" ON "product_variants"("tenant_id", "id");

CREATE INDEX "idx_warehouses_tenant_active" ON "warehouses"("tenant_id", "is_active");

CREATE UNIQUE INDEX "uq_warehouses_tenant_code" ON "warehouses"("tenant_id", "code");

CREATE UNIQUE INDEX "uq_warehouses_tenant_id" ON "warehouses"("tenant_id", "id");

CREATE INDEX "idx_warehouse_locations_tenant_warehouse" ON "warehouse_locations"("tenant_id", "warehouse_id", "is_active");

CREATE UNIQUE INDEX "uq_warehouse_locations_warehouse_code" ON "warehouse_locations"("warehouse_id", "code");

CREATE UNIQUE INDEX "uq_warehouse_locations_tenant_id" ON "warehouse_locations"("tenant_id", "id");

CREATE INDEX "idx_inventory_balances_tenant_variant" ON "inventory_balances"("tenant_id", "variant_id");

CREATE INDEX "idx_inventory_balances_tenant_warehouse" ON "inventory_balances"("tenant_id", "warehouse_id");

CREATE UNIQUE INDEX "uq_inventory_balances_combination" ON "inventory_balances"("tenant_id", "variant_id", "warehouse_id", "location_id");

CREATE INDEX "idx_inventory_movements_tenant_created" ON "inventory_movements"("tenant_id", "created_at");

CREATE INDEX "idx_inventory_movements_tenant_type_created" ON "inventory_movements"("tenant_id", "type", "created_at");

CREATE UNIQUE INDEX "uq_inventory_movements_tenant_id" ON "inventory_movements"("tenant_id", "id");

CREATE UNIQUE INDEX "uq_inventory_movements_tenant_idempotency" ON "inventory_movements"("tenant_id", "idempotency_key");

CREATE UNIQUE INDEX "uq_inventory_movements_tenant_reversal" ON "inventory_movements"("tenant_id", "reverses_movement_id");

CREATE INDEX "idx_inventory_movement_items_tenant_movement" ON "inventory_movement_items"("tenant_id", "movement_id");

CREATE INDEX "idx_inventory_movement_items_tenant_variant_created" ON "inventory_movement_items"("tenant_id", "variant_id", "created_at");

CREATE UNIQUE INDEX "uq_inventory_movement_items_tenant_id" ON "inventory_movement_items"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "products" ADD CONSTRAINT "products_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "products" ADD CONSTRAINT "products_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "product_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "warehouse_locations" ADD CONSTRAINT "warehouse_locations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "warehouse_locations" ADD CONSTRAINT "warehouse_locations_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_tenant_id_variant_id_fkey" FOREIGN KEY ("tenant_id", "variant_id") REFERENCES "product_variants"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "warehouse_locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_tenant_id_reverses_movement_id_fkey" FOREIGN KEY ("tenant_id", "reverses_movement_id") REFERENCES "inventory_movements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_movement_id_fkey" FOREIGN KEY ("tenant_id", "movement_id") REFERENCES "inventory_movements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_variant_id_fkey" FOREIGN KEY ("tenant_id", "variant_id") REFERENCES "product_variants"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_source_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "source_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_source_location_id_fkey" FOREIGN KEY ("tenant_id", "source_location_id") REFERENCES "warehouse_locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_destination_warehouse_i_fkey" FOREIGN KEY ("tenant_id", "destination_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "inventory_movement_items_tenant_id_destination_location_id_fkey" FOREIGN KEY ("tenant_id", "destination_location_id") REFERENCES "warehouse_locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- CHECK constraints (physical integrity)
ALTER TABLE "product_variants" ADD CONSTRAINT "ck_product_variants_min_stock_nonnegative" CHECK ("min_stock" >= 0);
ALTER TABLE "product_variants" ADD CONSTRAINT "ck_product_variants_reference_price_nonnegative" CHECK ("reference_price_minor" IS NULL OR "reference_price_minor" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "ck_products_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "inventory_balances" ADD CONSTRAINT "ck_inventory_balances_quantity_nonnegative" CHECK ("quantity" >= 0);
ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "ck_inventory_movement_items_quantity_nonzero" CHECK ("quantity" <> 0);
ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "ck_inventory_movement_items_points_distinct" CHECK (
  "source_warehouse_id" IS NULL OR "destination_warehouse_id" IS NULL
  OR "source_warehouse_id" <> "destination_warehouse_id"
  OR "source_location_id" IS DISTINCT FROM "destination_location_id"
);
ALTER TABLE "inventory_movement_items" ADD CONSTRAINT "ck_inventory_movement_items_location_belongs_to_warehouse" CHECK (
  ("source_location_id" IS NULL OR "source_warehouse_id" IS NOT NULL)
  AND ("destination_location_id" IS NULL OR "destination_warehouse_id" IS NOT NULL)
);
ALTER TABLE "inventory_movements" ADD CONSTRAINT "ck_inventory_movements_reversal_shape" CHECK (
  ("type" = 'reversal' AND "reverses_movement_id" IS NOT NULL)
  OR ("type" <> 'reversal' AND "reverses_movement_id" IS NULL)
);
-- Barcode policy: unique per tenant when present (NULLs never collide).
CREATE UNIQUE INDEX "uq_product_variants_tenant_barcode" ON "product_variants"("tenant_id", "barcode") WHERE "barcode" IS NOT NULL;

-- Tenant inventory permissions (catalogue rows only; grants are explicit).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN (
      'tenant.inventory.read',
      'tenant.inventory.products.manage',
      'tenant.inventory.warehouses.manage',
      'tenant.inventory.movements.manage'
    )
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant inventory permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant inventory', 'tenant.inventory.read', 'tenant',
     'Read products, warehouses, balances and movements inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant inventory products', 'tenant.inventory.products.manage', 'tenant',
     'Create, edit and deactivate categories, products and variants inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant inventory warehouses', 'tenant.inventory.warehouses.manage', 'tenant',
     'Create, edit and deactivate warehouses and locations inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Register tenant inventory movements', 'tenant.inventory.movements.manage', 'tenant',
     'Register inputs, outputs, adjustments, transfers and compensating reversals inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END $$;
