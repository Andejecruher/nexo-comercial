BEGIN;

ALTER TABLE saas.whatsapp_inbox ADD COLUMN handled_at timestamptz;

-- Conversation-scoped invalidations contain no message body, phone or storage key.
CREATE TABLE saas.whatsapp_realtime_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  kind text NOT NULL CHECK (kind IN ('messages_changed', 'assignment_changed', 'delivery_changed', 'attachment_changed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, line_id, conversation_id, version),
  FOREIGN KEY (tenant_id, line_id, conversation_id)
    REFERENCES saas.conversations(tenant_id, line_id, id)
);
ALTER TABLE saas.whatsapp_realtime_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_realtime_events FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_realtime_events TO nexo_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION saas.record_simulated_whatsapp_change(p_tenant uuid, p_line uuid, p_conversation uuid, p_kind text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  next_version integer;
BEGIN
  UPDATE saas.conversations SET realtime_version = realtime_version + 1, updated_at = clock_timestamp()
  WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation)
  RETURNING realtime_version INTO STRICT next_version;

  INSERT INTO saas.whatsapp_realtime_events (tenant_id, line_id, conversation_id, version, kind)
  VALUES (p_tenant, p_line, p_conversation, next_version, p_kind);
END;
$$;

-- Distinguish machine provenance from a human CRM actor. A transaction setting
-- is only a selector; a matching live claim and Inbox row are mandatory.
CREATE TABLE saas.whatsapp_contact_creations (
  inbox_id uuid PRIMARY KEY REFERENCES saas.whatsapp_inbox(id),
  tenant_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES saas.citizens(tenant_id, id)
);
ALTER TABLE saas.whatsapp_contact_creations ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_contact_creations FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_contact_creations TO nexo_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION saas.can_create_simulated_whatsapp_contact(p_tenant uuid, p_phone text) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT session_user = 'nexo_worker' AND EXISTS (
    SELECT FROM saas.whatsapp_batches b JOIN saas.whatsapp_batch_items item
      USING (tenant_id, line_id, normalized_phone, generation)
    JOIN saas.whatsapp_inbox e ON (e.tenant_id, e.line_id, e.normalized_phone, e.id) =
      (item.tenant_id, item.line_id, item.normalized_phone, item.inbox_id)
    WHERE b.id = saas.context_uuid('nexo.wa_batch') AND b.lease_token = saas.context_uuid('nexo.wa_fence')
      AND b.tenant_id = p_tenant AND b.normalized_phone = p_phone
      AND b.state = 'leased' AND b.lease_until > clock_timestamp()
      AND e.id = saas.context_uuid('nexo.wa_event') AND e.kind = 'message' AND e.handled_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION saas.enforce_contact_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  quota bigint;
BEGIN
  IF session_user <> 'nexo_migrator' AND NOT saas.authorized(NEW.tenant_id, 'contacts.write')
    AND NOT saas.can_create_simulated_whatsapp_contact(NEW.tenant_id, NEW.phone)
  THEN RAISE insufficient_privilege USING MESSAGE = 'Contact write not permitted'; END IF;
  quota := saas.lock_quota(NEW.tenant_id, 'contacts');
  IF (SELECT count(*) FROM saas.citizens WHERE tenant_id = NEW.tenant_id) >= quota THEN
    RAISE check_violation USING MESSAGE = 'Contact quota exceeded';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION saas.audit_crm_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'citizens' AND TG_OP = 'INSERT' AND session_user = 'nexo_worker' THEN
    IF NOT saas.can_create_simulated_whatsapp_contact(NEW.tenant_id, NEW.phone) THEN
      RAISE insufficient_privilege;
    END IF;
    INSERT INTO saas.whatsapp_contact_creations (inbox_id, tenant_id, contact_id)
    VALUES (saas.context_uuid('nexo.wa_event'), NEW.tenant_id, NEW.id);
  ELSIF session_user <> 'nexo_migrator' THEN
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

CREATE FUNCTION saas.apply_simulated_whatsapp_message(p_event saas.whatsapp_inbox) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  contact uuid;
  conversation uuid;
  ticket uuid;
  message uuid;
BEGIN
  IF EXISTS (SELECT FROM saas.messages
    WHERE (tenant_id, line_id, external_message_id) = (p_event.tenant_id, p_event.line_id, p_event.external_id))
  THEN RETURN; END IF;
  SELECT id INTO contact FROM saas.citizens
  WHERE (tenant_id, phone) = (p_event.tenant_id, p_event.normalized_phone) FOR KEY SHARE;
  IF contact IS NULL THEN
    PERFORM set_config('nexo.wa_event', p_event.id::text, true);
    INSERT INTO saas.citizens (tenant_id, phone) VALUES (p_event.tenant_id, p_event.normalized_phone)
    RETURNING id INTO STRICT contact;
    PERFORM set_config('nexo.wa_event', '', true);
  END IF;
  conversation := saas.ensure_canonical_conversation(p_event.tenant_id, p_event.line_id, contact, 'citizen_recontact');
  ticket := saas.ensure_active_conversation_ticket(p_event.tenant_id, p_event.line_id, conversation);

  INSERT INTO saas.messages (
    tenant_id, line_id, conversation_id, direction, message_type, body,
    external_message_id, idempotency_key, created_at
  )
  VALUES (p_event.tenant_id, p_event.line_id, conversation, 'inbound', p_event.payload->>'type', p_event.payload->>'body',
    p_event.external_id, 'wa-in:' || encode(saas.digest(p_event.external_id, 'sha256'), 'hex'), p_event.occurred_at)
  ON CONFLICT (tenant_id, line_id, external_message_id) DO NOTHING RETURNING id INTO message;
  IF message IS NULL THEN RETURN; END IF;
  INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
  VALUES (p_event.tenant_id, p_event.line_id, conversation, ticket, message);
  UPDATE saas.conversation_meta SET version = version + 1, updated_at = clock_timestamp()
  WHERE (tenant_id, line_id, conversation_id) = (p_event.tenant_id, p_event.line_id, conversation);

  PERFORM saas.record_simulated_whatsapp_change(p_event.tenant_id, p_event.line_id, conversation, 'messages_changed');
END;
$$;

CREATE FUNCTION saas.process_simulated_whatsapp_batch(p_batch uuid, p_token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  work saas.whatsapp_batches%ROWTYPE;
  event_row saas.whatsapp_inbox%ROWTYPE;
  ownership record;
  allowed boolean;
BEGIN
  SELECT * INTO work FROM saas.whatsapp_batches WHERE id = p_batch;
  IF NOT FOUND OR work.state <> 'leased' OR work.lease_token IS DISTINCT FROM p_token
    OR work.lease_until <= clock_timestamp() THEN RETURN 'stale'; END IF;

  -- Contact creation uses the existing quota writer's tenant lock. Take it
  -- first only when a contact is absent, avoiding share-to-write lock upgrades.
  PERFORM FROM saas.citizens WHERE (tenant_id, phone) = (work.tenant_id, work.normalized_phone) FOR KEY SHARE;
  IF NOT FOUND THEN
    PERFORM FROM saas.tenants WHERE id = work.tenant_id FOR NO KEY UPDATE;
  END IF;

  -- Locks on line/control rows precede the work lock, matching ingress and line disable.
  SELECT * INTO ownership FROM saas.lock_simulated_whatsapp_line(work.tenant_id, work.line_id, 'batches');
  allowed := FOUND;
  PERFORM FROM saas.whatsapp_batches WHERE id = p_batch AND state = 'leased'
    AND lease_token = p_token AND lease_until > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  IF NOT allowed THEN
    UPDATE saas.whatsapp_batches SET state = 'cancelled', lease_token = NULL, lease_until = NULL WHERE id = p_batch;
    RETURN 'cancelled';
  END IF;

  PERFORM set_config('nexo.wa_batch', p_batch::text, true), set_config('nexo.wa_fence', p_token::text, true);
  FOR event_row IN
    SELECT e.* FROM saas.whatsapp_batch_items item JOIN saas.whatsapp_inbox e
      ON (e.tenant_id, e.line_id, e.normalized_phone, e.id) =
         (item.tenant_id, item.line_id, item.normalized_phone, item.inbox_id)
    WHERE (item.tenant_id, item.line_id, item.normalized_phone, item.generation) =
          (work.tenant_id, work.line_id, work.normalized_phone, work.generation)
      AND e.kind = 'message' AND e.handled_at IS NULL
    ORDER BY e.occurred_at, e.received_at, e.id
  LOOP
    IF event_row.integration_id IS DISTINCT FROM ownership.integration_id THEN RAISE insufficient_privilege; END IF;
    PERFORM saas.apply_simulated_whatsapp_message(event_row);
    UPDATE saas.whatsapp_inbox SET handled_at = clock_timestamp() WHERE id = event_row.id;
  END LOOP;
  PERFORM set_config('nexo.wa_batch', '', true), set_config('nexo.wa_fence', '', true);
  -- Receipt records keep their own pending state for the receipt processor.
  UPDATE saas.whatsapp_batches SET state = 'completed', lease_token = NULL, lease_until = NULL
  WHERE id = p_batch AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
  IF NOT FOUND THEN
    RAISE serialization_failure USING MESSAGE = 'Batch lease expired before commit';
  END IF;
  RETURN 'completed';
END;
$$;

CREATE FUNCTION saas.retry_simulated_whatsapp_batch(p_batch uuid, p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  UPDATE saas.whatsapp_batches SET
    state = CASE WHEN attempts >= 8 THEN 'failed' ELSE 'pending' END,
    available_at = clock_timestamp() + make_interval(secs => power(2, attempts)::int),
    lease_token = NULL, lease_until = NULL
  WHERE id = p_batch AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
  RETURN FOUND;
END;
$$;

GRANT EXECUTE ON FUNCTION saas.process_simulated_whatsapp_batch(uuid, uuid),
  saas.retry_simulated_whatsapp_batch(uuid, uuid) TO nexo_worker;

COMMIT;
