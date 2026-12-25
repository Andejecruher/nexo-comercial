-- No ownership guesses or data rewrites: reject the migration on invalid legacy rows.
BEGIN;

ALTER TABLE "ai_tools" ADD CONSTRAINT "ai_tools_kind_owner_check"
  CHECK (("kind" = 'internal') = ("tenant_id" IS NULL));

CREATE UNIQUE INDEX "uq_ai_topics_id_tenant" ON "ai_topics" ("id", "tenant_id");
ALTER TABLE "ai_topic_tools"
  ADD CONSTRAINT "ai_topic_tools_topic_owner_fkey"
  FOREIGN KEY ("topic_id", "tenant_id") REFERENCES "ai_topics" ("id", "tenant_id")
  ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "ai_topic_tools" DROP CONSTRAINT "ai_topic_tools_topic_id_fkey";

-- A tenant's tool cannot move into another scope after its links are validated.
CREATE FUNCTION ai_tool_owner_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'Cannot change AI tool owner' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ai_tool_owner_immutable
  BEFORE UPDATE OF tenant_id ON "ai_tools"
  FOR EACH ROW EXECUTE FUNCTION ai_tool_owner_immutable();

-- A regular composite FK cannot express the global-internal exception.
CREATE FUNCTION ai_topic_tool_check_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM "ai_tools" t WHERE t.id = NEW.tool_id
    AND (t.tenant_id = NEW.tenant_id OR (t.tenant_id IS NULL AND t.kind = 'internal'))
  ) THEN
    RAISE EXCEPTION 'AI topic tool owner mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ai_topic_tool_check_owner
  BEFORE INSERT OR UPDATE OF tool_id, tenant_id ON "ai_topic_tools"
  FOR EACH ROW EXECUTE FUNCTION ai_topic_tool_check_owner();

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM "ai_topic_tools" l JOIN "ai_tools" t ON t.id = l.tool_id
    WHERE t.tenant_id IS NOT NULL AND t.tenant_id <> l.tenant_id
  ) THEN
    RAISE EXCEPTION 'Existing AI topic tool owner mismatch' USING ERRCODE = '23514';
  END IF;
END;
$$;

COMMIT;
