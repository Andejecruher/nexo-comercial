BEGIN;
-- CreateEnum
CREATE TYPE "BoardVisibility" AS ENUM ('public', 'private', 'shared');

-- AlterEnum
CREATE TYPE "BoardColumnType_new" AS ENUM ('string', 'number', 'date', 'boolean', 'enum', 'enum_multi', 'relation_single', 'relation_multi', 'contact_single', 'contact_multi', 'product_single', 'product_multi', 'lookup', 'files');
ALTER TABLE "board_columns" ALTER COLUMN "type" TYPE "BoardColumnType_new" USING ((CASE type::text WHEN 'text' THEN 'string' WHEN 'status' THEN 'enum' WHEN 'relation' THEN CASE WHEN config->>'target_entity' = 'contacts' THEN 'contact_single' ELSE 'product_single' END ELSE type::text END)::"BoardColumnType_new");
ALTER TYPE "BoardColumnType" RENAME TO "BoardColumnType_old";
ALTER TYPE "BoardColumnType_new" RENAME TO "BoardColumnType";
DROP TYPE "BoardColumnType_old";


-- AlterTable
ALTER TABLE "boards" ADD COLUMN     "default_sort" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "owner_user_id" UUID,
ADD COLUMN     "purge_at" TIMESTAMPTZ(6),
ADD COLUMN     "row_level_security_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "schema_revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "shared_roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "shared_user_ids" UUID[] DEFAULT ARRAY[]::UUID[],
ADD COLUMN     "visibility" "BoardVisibility" NOT NULL DEFAULT 'public';

-- AlterTable
ALTER TABLE "board_columns" ADD COLUMN     "default_value" JSONB,
ADD COLUMN     "is_confidential" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "key" TEXT;

-- AlterTable
ALTER TABLE "board_items" ADD COLUMN     "owner_user_id" UUID,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "scope_group_ids" UUID[] DEFAULT ARRAY[]::UUID[];

-- CreateTable
CREATE TABLE "board_item_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "changes" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_item_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_views" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "type" TEXT NOT NULL DEFAULT 'table',
    "filters" JSONB NOT NULL DEFAULT '[]',
    "sort" JSONB NOT NULL DEFAULT '[]',
    "visible_properties" JSONB NOT NULL DEFAULT '[]',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "board_views_pkey" PRIMARY KEY ("id")
);

-- Conserva los identificadores externos existentes; las celdas pasan de UUID a key.
DO $$
DECLARE
  col record;
  words text[];
  base text;
  candidate text;
  suffix integer;
BEGIN
  FOR col IN SELECT * FROM board_columns ORDER BY tenant_id, board_id, position, id LOOP
    words := regexp_split_to_array(trim(both ' ' from regexp_replace(
      translate(lower(col.name), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9]+', ' ', 'g')), ' ');
    SELECT words[1] || coalesce(string_agg(initcap(word), '' ORDER BY ord), '') INTO base
      FROM unnest(words) WITH ORDINALITY AS w(word, ord) WHERE ord > 1;
    IF base !~ '^[a-z]' THEN base := 'campo' || base; END IF;
    candidate := base;
    suffix := 0;
    WHILE EXISTS (SELECT 1 FROM board_columns WHERE tenant_id = col.tenant_id AND board_id = col.board_id AND key = candidate) LOOP
      suffix := suffix + 1;
      candidate := base || '_' || suffix;
    END LOOP;
    UPDATE board_columns SET key = candidate WHERE id = col.id AND tenant_id = col.tenant_id;
    IF col.type = 'enum' THEN
      UPDATE board_items SET "values" = jsonb_set("values" - col.id::text, ARRAY[candidate], to_jsonb('opcion-' || opt.ord))
        FROM jsonb_array_elements(col.config->'options') WITH ORDINALITY opt(option, ord)
        WHERE tenant_id = col.tenant_id AND board_id = col.board_id AND "values"->>col.id::text = opt.option->>'label';
      UPDATE board_columns SET config = jsonb_build_object('options', (
        SELECT jsonb_agg(option || jsonb_build_object('id','opcion-' || ord,'order',ord-1,'color',coalesce(option->>'color','#64748b')) ORDER BY ord)
        FROM jsonb_array_elements(col.config->'options') WITH ORDINALITY opt(option, ord)
      )) WHERE tenant_id = col.tenant_id AND id = col.id;
    ELSE
      UPDATE board_items SET "values" = jsonb_set("values" - col.id::text, ARRAY[candidate], "values"->col.id::text)
        WHERE tenant_id = col.tenant_id AND board_id = col.board_id AND "values" ? col.id::text;
      IF col.type IN ('product_single', 'contact_single') THEN
        UPDATE board_columns SET config = '{}' WHERE tenant_id = col.tenant_id AND id = col.id;
      END IF;
    END IF;
  END LOOP;
END $$;
ALTER TABLE board_columns ALTER COLUMN key SET NOT NULL, ADD CHECK (key ~ '^[a-z][a-zA-Z0-9]*(_[a-z0-9]+)*$');
CREATE FUNCTION board_column_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.key, NEW.type) IS DISTINCT FROM (OLD.id, OLD.key, OLD.type) THEN
    RAISE EXCEPTION 'id, key y type son inmutables' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER board_column_identity BEFORE UPDATE ON board_columns FOR EACH ROW EXECUTE FUNCTION board_column_identity();
UPDATE boards SET purge_at = deleted_at + interval '30 days' WHERE deleted_at IS NOT NULL;
CREATE UNIQUE INDEX board_views_one_default ON board_views (tenant_id,board_id) WHERE is_default;
ALTER TABLE board_views ADD CHECK (type = 'table');

-- CreateIndex
CREATE INDEX "board_item_history_tenant_id_board_id_item_id_created_at_idx" ON "board_item_history"("tenant_id", "board_id", "item_id", "created_at");

-- CreateIndex
CREATE INDEX "board_views_tenant_id_board_id_idx" ON "board_views"("tenant_id", "board_id");

-- CreateIndex
CREATE UNIQUE INDEX "board_columns_tenant_id_board_id_key_key" ON "board_columns"("tenant_id", "board_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "board_items_tenant_id_board_id_id_key" ON "board_items"("tenant_id", "board_id", "id");

-- AddForeignKey
ALTER TABLE "board_item_history" ADD CONSTRAINT "board_item_history_tenant_id_board_id_item_id_fkey" FOREIGN KEY ("tenant_id", "board_id", "item_id") REFERENCES "board_items"("tenant_id", "board_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_views" ADD CONSTRAINT "board_views_tenant_id_board_id_fkey" FOREIGN KEY ("tenant_id", "board_id") REFERENCES "boards"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
