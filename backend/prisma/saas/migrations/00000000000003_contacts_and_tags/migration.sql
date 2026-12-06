BEGIN;

CREATE TABLE saas.citizens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  phone varchar(15) NOT NULL CHECK (phone ~ '^[1-9][0-9]{7,14}$'),
  name varchar(200) NOT NULL DEFAULT '',
  email varchar(320),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, phone)
);
CREATE TABLE saas.tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  name varchar(80) NOT NULL CHECK (length(btrim(name)) > 0),
  color varchar(7) NOT NULL DEFAULT '#374151' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, name)
);
CREATE TABLE saas.citizen_tags (
  tenant_id uuid NOT NULL,
  citizen_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  assigned_by_member_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, citizen_id, tag_id),
  FOREIGN KEY (tenant_id, citizen_id) REFERENCES saas.citizens(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tag_id) REFERENCES saas.tags(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assigned_by_member_id) REFERENCES saas.tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX ON saas.citizen_tags (tenant_id,tag_id);

DO $rls$
DECLARE
  row record;
BEGIN
  FOR row IN SELECT * FROM (VALUES ('citizens','contacts'),('tags','tags'),('citizen_tags','tags')) AS scope(relation, permission)
  LOOP
    EXECUTE format('ALTER TABLE saas.%I ENABLE ROW LEVEL SECURITY', row.relation);
    EXECUTE format('ALTER TABLE saas.%I FORCE ROW LEVEL SECURITY', row.relation);
    EXECUTE format('CREATE POLICY migrator ON saas.%I TO nexo_migrator USING (true) WITH CHECK (true)', row.relation);
    EXECUTE format('CREATE POLICY runtime_read ON saas.%I FOR SELECT TO nexo_runtime USING (saas.authorized(tenant_id,%L))',
      row.relation, row.permission || '.read');
    EXECUTE format('CREATE POLICY runtime_insert ON saas.%I FOR INSERT TO nexo_runtime WITH CHECK (saas.authorized(tenant_id,%L))',
      row.relation, row.permission || '.write');
    EXECUTE format('CREATE POLICY runtime_update ON saas.%I FOR UPDATE TO nexo_runtime USING (saas.authorized(tenant_id,%L)) WITH CHECK (saas.authorized(tenant_id,%L))',
      row.relation, row.permission || '.write', row.permission || '.write');
    EXECUTE format('CREATE POLICY runtime_delete ON saas.%I FOR DELETE TO nexo_runtime USING (saas.authorized(tenant_id,%L))',
      row.relation, row.permission || '.write');
  END LOOP;
END;
$rls$;

CREATE FUNCTION saas.current_membership() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT membership_id FROM saas.current_actor();
$$;

CREATE POLICY runtime_assignment_actor ON saas.citizen_tags AS RESTRICTIVE FOR INSERT TO nexo_runtime
  WITH CHECK (assigned_by_member_id = saas.current_membership() AND saas.authorized(tenant_id,'contacts.read'));

CREATE FUNCTION saas.enforce_contact_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  quota bigint;
BEGIN
  IF session_user <> 'nexo_migrator' AND NOT saas.authorized(NEW.tenant_id, 'contacts.write') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Contact write not permitted';
  END IF;
  quota := saas.lock_quota(NEW.tenant_id, 'contacts');
  IF (SELECT count(*) FROM saas.citizens WHERE tenant_id = NEW.tenant_id) >= quota THEN
    RAISE check_violation USING MESSAGE = 'Contact quota exceeded';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_contact_quota BEFORE INSERT ON saas.citizens FOR EACH ROW EXECUTE FUNCTION saas.enforce_contact_quota();

CREATE FUNCTION saas.audit_crm_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF session_user <> 'nexo_migrator' THEN
    IF TG_TABLE_NAME = 'citizen_tags' THEN
      PERFORM saas.record_tenant_event(COALESCE(NEW.tenant_id, OLD.tenant_id),
        'contact.tag.' || lower(TG_OP), COALESCE(NEW.citizen_id, OLD.citizen_id));
    ELSE
      PERFORM saas.record_tenant_event(COALESCE(NEW.tenant_id, OLD.tenant_id),
        TG_TABLE_NAME || '.' || lower(TG_OP), COALESCE(NEW.id, OLD.id));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER audit_contacts AFTER INSERT OR UPDATE OR DELETE ON saas.citizens FOR EACH ROW EXECUTE FUNCTION saas.audit_crm_mutation();
CREATE TRIGGER audit_tags AFTER INSERT OR UPDATE OR DELETE ON saas.tags FOR EACH ROW EXECUTE FUNCTION saas.audit_crm_mutation();
CREATE TRIGGER audit_assignments AFTER INSERT OR DELETE ON saas.citizen_tags FOR EACH ROW EXECUTE FUNCTION saas.audit_crm_mutation();

GRANT EXECUTE ON FUNCTION saas.current_membership() TO nexo_runtime;
GRANT SELECT, DELETE ON saas.citizens, saas.tags, saas.citizen_tags TO nexo_runtime;
GRANT INSERT (tenant_id,phone,name,email), UPDATE (phone,name,email,updated_at) ON saas.citizens TO nexo_runtime;
GRANT INSERT (tenant_id,name,color), UPDATE (name,color,updated_at) ON saas.tags TO nexo_runtime;
GRANT INSERT (tenant_id,citizen_id,tag_id,assigned_by_member_id) ON saas.citizen_tags TO nexo_runtime;

UPDATE saas.modules SET technically_available = true WHERE slug = 'crm';

COMMIT;
