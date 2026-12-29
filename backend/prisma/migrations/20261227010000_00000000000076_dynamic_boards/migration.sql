-- CreateEnum
CREATE TYPE "BoardColumnType" AS ENUM ('text', 'number', 'date', 'boolean', 'status', 'relation');

-- CreateTable
CREATE TABLE "boards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,

    CONSTRAINT "boards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_columns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    "name" TEXT NOT NULL,
    "type" "BoardColumnType" NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "position" INTEGER NOT NULL DEFAULT 0,
    "is_required" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "board_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    "title" TEXT NOT NULL,
    "values" JSONB NOT NULL DEFAULT '{}',
    "position" INTEGER NOT NULL DEFAULT 0,
    "search_text" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "board_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "boards_tenant_id_id_key" ON "boards"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "board_columns_tenant_id_board_id_idx" ON "board_columns"("tenant_id", "board_id");

-- CreateIndex
CREATE INDEX "board_items_tenant_id_board_id_idx" ON "board_items"("tenant_id", "board_id");

-- CreateIndex
CREATE INDEX "board_items_values_idx" ON "board_items" USING GIN ("values");

-- AddForeignKey
ALTER TABLE "boards" ADD CONSTRAINT "boards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_tenant_id_board_id_fkey" FOREIGN KEY ("tenant_id", "board_id") REFERENCES "boards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_tenant_id_board_id_fkey" FOREIGN KEY ("tenant_id", "board_id") REFERENCES "boards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE board_columns ADD CHECK (jsonb_typeof(config) = 'object' AND position >= 0);
ALTER TABLE board_items ADD CHECK (jsonb_typeof("values") = 'object' AND position >= 0);

CREATE FUNCTION board_item_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT concat_ws(' ', NEW.title, string_agg(cell.value, ' ')) INTO NEW.search_text
  FROM jsonb_each_text(NEW."values") AS cell;
  RETURN NEW;
END;
$$;
CREATE TRIGGER board_items_search BEFORE INSERT OR UPDATE OF title, "values" ON board_items
  FOR EACH ROW EXECUTE FUNCTION board_item_search_text();
CREATE INDEX board_items_search_fts ON board_items USING gin(to_tsvector('simple', search_text));
