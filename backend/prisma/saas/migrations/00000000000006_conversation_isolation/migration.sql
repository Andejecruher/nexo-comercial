BEGIN;

-- History is separately entitled; it never enables the operational WhatsApp module.
INSERT INTO saas.modules (slug, name, technically_available)
VALUES ('communications.history', 'Conversation History', true);

INSERT INTO saas.permissions (slug, module_slug, description)
VALUES ('communications.history.read', 'communications.history', 'Consult history on explicitly granted lines');

INSERT INTO saas.plan_modules (plan_id, module_slug, enabled)
SELECT plan_id, 'communications.history', enabled
FROM saas.plan_modules WHERE module_slug = 'whatsapp';

-- Tenant role grants and line grants are separate. No automatic line grants.
INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
SELECT r.tenant_id, r.id, 'communications.history.read' FROM saas.roles r
WHERE r.system_role AND r.slug IN ('owner', 'admin')
ON CONFLICT (tenant_id, role_id, permission_slug) DO NOTHING;

CREATE TABLE saas.communication_line_memberships (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, line_id, membership_id),
  FOREIGN KEY (tenant_id, line_id) REFERENCES saas.whatsapp_lines(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE INDEX communication_line_memberships_actor_idx
  ON saas.communication_line_memberships (tenant_id, membership_id, line_id) WHERE revoked_at IS NULL;

CREATE TABLE saas.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  citizen_id uuid NOT NULL,
  channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel = 'whatsapp'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  is_canonical boolean NOT NULL DEFAULT true,
  attendance_mode text NOT NULL DEFAULT 'bot' CHECK (attendance_mode IN ('bot', 'human')),
  bot_enabled boolean NOT NULL DEFAULT false,
  realtime_version integer NOT NULL DEFAULT 0 CHECK (realtime_version >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, line_id, id),
  FOREIGN KEY (tenant_id, line_id) REFERENCES saas.whatsapp_lines(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, citizen_id) REFERENCES saas.citizens(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX conversations_canonical_uq
  ON saas.conversations (tenant_id, line_id, citizen_id, channel) WHERE is_canonical;
CREATE UNIQUE INDEX conversations_active_uq
  ON saas.conversations (tenant_id, line_id, citizen_id, channel) WHERE status IN ('open', 'in_progress');
CREATE INDEX conversations_page_idx ON saas.conversations (tenant_id, line_id, created_at DESC, id DESC);
CREATE INDEX conversations_status_page_idx ON saas.conversations (tenant_id, line_id, status, created_at DESC, id DESC);
CREATE INDEX conversations_contact_idx ON saas.conversations (tenant_id, citizen_id, line_id);

CREATE TABLE saas.conversation_meta (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  flow_state text NOT NULL DEFAULT 'BOT_FLOW'
    CHECK (flow_state IN ('BOT_FLOW', 'REGISTERING', 'DEPARTMENT_ROUTING', 'HUMAN_FLOW', 'ESCALATED', 'CLOSED')),
  locked_by_member_id uuid,
  locked_at timestamptz,
  fsm_lock_token varchar(64),
  fsm_locked_at timestamptz,
  handover_at timestamptz,
  handoff_kind varchar(50),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, line_id, conversation_id),
  FOREIGN KEY (tenant_id, line_id, conversation_id) REFERENCES saas.conversations(tenant_id, line_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, locked_by_member_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((locked_by_member_id IS NULL) = (locked_at IS NULL)),
  CHECK ((fsm_lock_token IS NULL) = (fsm_locked_at IS NULL))
);
ALTER TABLE saas.conversations
  ADD CONSTRAINT conversations_meta_required_fkey FOREIGN KEY (tenant_id, line_id, id)
    REFERENCES saas.conversation_meta(tenant_id, line_id, conversation_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE saas.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  message_type text NOT NULL DEFAULT 'text' CHECK (message_type IN (
    'text', 'image', 'audio', 'video', 'document', 'location', 'template',
    'interactive', 'sticker', 'contacts', 'unsupported', 'system'
  )),
  body text NOT NULL,
  external_message_id varchar(255) CHECK (length(btrim(external_message_id)) > 0),
  idempotency_key varchar(255) NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  meta jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(meta) = 'object'),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, line_id, external_message_id),
  UNIQUE (tenant_id, line_id, idempotency_key),
  UNIQUE (tenant_id, line_id, conversation_id, id),
  FOREIGN KEY (tenant_id, line_id, conversation_id) REFERENCES saas.conversations(tenant_id, line_id, id) ON DELETE RESTRICT
);
CREATE INDEX messages_history_idx ON saas.messages (tenant_id, line_id, conversation_id, created_at DESC, id DESC);
CREATE INDEX messages_unread_idx ON saas.messages (tenant_id, line_id, conversation_id, created_at, id)
  WHERE direction = 'inbound';

CREATE TABLE saas.message_statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  event_key varchar(255) NOT NULL CHECK (length(btrim(event_key)) > 0),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, line_id, message_id, event_key),
  FOREIGN KEY (tenant_id, line_id, conversation_id, message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT
);
CREATE INDEX message_statuses_history_idx
  ON saas.message_statuses (tenant_id, line_id, conversation_id, message_id, occurred_at, id);

CREATE TABLE saas.tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')),
  priority text NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  title varchar(255),
  close_reason varchar(50),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, line_id, conversation_id, id),
  FOREIGN KEY (tenant_id, line_id, conversation_id) REFERENCES saas.conversations(tenant_id, line_id, id) ON DELETE RESTRICT,
  CHECK ((status IN ('RESOLVED', 'CLOSED')) = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX tickets_active_uq ON saas.tickets (tenant_id, line_id, conversation_id)
  WHERE status IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX tickets_history_idx ON saas.tickets (tenant_id, line_id, conversation_id, created_at DESC, id DESC);

-- Sole ticket/message association: a message can belong to at most one ticket.
CREATE TABLE saas.ticket_messages (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  ticket_id uuid NOT NULL,
  message_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, line_id, conversation_id, message_id),
  FOREIGN KEY (tenant_id, line_id, conversation_id, ticket_id)
    REFERENCES saas.tickets(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, line_id, conversation_id, message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT
);
CREATE INDEX ticket_messages_ticket_idx ON saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id);

CREATE TABLE saas.conversation_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  ticket_id uuid,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  FOREIGN KEY (tenant_id, line_id, conversation_id) REFERENCES saas.conversations(tenant_id, line_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, line_id, conversation_id, ticket_id)
    REFERENCES saas.tickets(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);
CREATE UNIQUE INDEX conversation_assignments_active_uq
  ON saas.conversation_assignments (tenant_id, line_id, conversation_id) WHERE ended_at IS NULL;
CREATE INDEX conversation_assignments_history_idx
  ON saas.conversation_assignments (tenant_id, line_id, conversation_id, assigned_at DESC, id DESC);
CREATE INDEX conversation_assignments_membership_idx ON saas.conversation_assignments (tenant_id, membership_id);

CREATE TABLE saas.conversation_reads (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  last_message_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, line_id, conversation_id, membership_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, line_id, conversation_id, last_message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT
);
CREATE INDEX conversation_reads_membership_idx ON saas.conversation_reads (tenant_id, membership_id);

CREATE TABLE saas.conversation_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  object_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  storage_key text GENERATED ALWAYS AS (
    'tenants/' || tenant_id::text || '/communications/' || line_id::text || '/' ||
    conversation_id::text || '/attachments/' || object_id::text
  ) STORED UNIQUE,
  file_name varchar(255) NOT NULL CHECK (length(btrim(file_name)) > 0),
  mime_type varchar(127) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, line_id, conversation_id, message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id) ON DELETE RESTRICT
);
CREATE INDEX conversation_attachments_message_idx
  ON saas.conversation_attachments (tenant_id, line_id, conversation_id, message_id, id);

CREATE FUNCTION saas.conversation_history_authorized(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT saas.authorized(p_tenant, 'communications.history.read') AND EXISTS (
    SELECT FROM saas.entitlements(p_tenant) WHERE slug = 'whatsapp' AND contracted
  );
$$;

CREATE FUNCTION saas.can_read_conversation_line(p_tenant uuid, p_line uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT saas.conversation_history_authorized(p_tenant) AND EXISTS (
    SELECT FROM saas.current_actor() a
    JOIN saas.communication_line_memberships g ON (g.tenant_id, g.membership_id) = (a.tenant_id, a.membership_id)
    JOIN saas.whatsapp_lines l ON (l.tenant_id, l.id) = (g.tenant_id, g.line_id)
    WHERE a.tenant_id = p_tenant AND g.line_id = p_line AND g.revoked_at IS NULL AND l.enabled
  );
$$;

CREATE FUNCTION saas.history_lines(p_tenant uuid) RETURNS TABLE (id uuid, name varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT l.id, l.name FROM saas.current_actor() a
  JOIN saas.communication_line_memberships g ON (g.tenant_id, g.membership_id) = (a.tenant_id, a.membership_id)
  JOIN saas.whatsapp_lines l ON (l.tenant_id, l.id) = (g.tenant_id, g.line_id)
  WHERE a.tenant_id = p_tenant AND g.revoked_at IS NULL AND l.enabled
    AND saas.conversation_history_authorized(p_tenant)
  ORDER BY l.name, l.id;
$$;

CREATE FUNCTION saas.history_contacts(p_tenant uuid, p_line uuid)
RETURNS TABLE (id uuid, name varchar, phone varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT c.id, c.name, c.phone FROM saas.citizens c
  WHERE c.tenant_id = p_tenant AND saas.can_read_conversation_line(p_tenant, p_line)
    AND EXISTS (
      SELECT FROM saas.conversations v WHERE v.tenant_id = c.tenant_id
        AND v.line_id = p_line AND v.citizen_id = c.id
    );
$$;

GRANT EXECUTE ON FUNCTION saas.conversation_history_authorized(uuid),
  saas.can_read_conversation_line(uuid, uuid), saas.history_lines(uuid), saas.history_contacts(uuid, uuid) TO nexo_runtime;

CREATE FUNCTION saas.keep_conversation_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  key text;
BEGIN
  FOREACH key IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW) -> key IS DISTINCT FROM to_jsonb(OLD) -> key THEN
      RAISE check_violation USING MESSAGE = 'Conversation scope is immutable';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER conversation_identity BEFORE UPDATE OF tenant_id, line_id, id, citizen_id, channel, created_at
  ON saas.conversations FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'id', 'citizen_id', 'channel', 'created_at');
CREATE TRIGGER message_identity BEFORE UPDATE OF tenant_id, line_id, id, conversation_id, created_at
  ON saas.messages FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'id', 'conversation_id', 'created_at');
CREATE TRIGGER attachment_identity BEFORE UPDATE OF tenant_id, line_id, id, conversation_id, message_id, object_id
  ON saas.conversation_attachments FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'id', 'conversation_id', 'message_id', 'object_id');
CREATE TRIGGER read_identity BEFORE UPDATE OF tenant_id, line_id, conversation_id, membership_id
  ON saas.conversation_reads FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'conversation_id', 'membership_id');
CREATE TRIGGER assignment_identity BEFORE UPDATE OF tenant_id, line_id, id, conversation_id, membership_id, ticket_id
  ON saas.conversation_assignments FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'id', 'conversation_id', 'membership_id', 'ticket_id');
CREATE TRIGGER ticket_identity BEFORE UPDATE OF tenant_id, line_id, id, conversation_id
  ON saas.tickets FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'id', 'conversation_id');

CREATE TRIGGER line_membership_identity BEFORE UPDATE OF tenant_id, line_id, membership_id
  ON saas.communication_line_memberships FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'membership_id');
CREATE TRIGGER meta_identity BEFORE UPDATE OF tenant_id, line_id, conversation_id
  ON saas.conversation_meta FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'conversation_id');
CREATE TRIGGER message_status_identity BEFORE UPDATE OF tenant_id, line_id, conversation_id, message_id, id
  ON saas.message_statuses FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'conversation_id', 'message_id', 'id');
CREATE TRIGGER ticket_message_identity BEFORE UPDATE OF tenant_id, line_id, conversation_id, ticket_id, message_id
  ON saas.ticket_messages FOR EACH ROW
  EXECUTE FUNCTION saas.keep_conversation_identity('tenant_id', 'line_id', 'conversation_id', 'ticket_id', 'message_id');

CREATE FUNCTION saas.create_conversation_meta() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  INSERT INTO saas.conversation_meta (tenant_id, line_id, conversation_id, flow_state)
  VALUES (NEW.tenant_id, NEW.line_id, NEW.id, CASE
    WHEN NEW.status = 'closed' THEN 'CLOSED'
    WHEN NEW.attendance_mode = 'human' THEN 'HUMAN_FLOW' ELSE 'BOT_FLOW' END);
  RETURN NEW;
END;
$$;
CREATE TRIGGER create_conversation_meta AFTER INSERT ON saas.conversations
  FOR EACH ROW EXECUTE FUNCTION saas.create_conversation_meta();

CREATE FUNCTION saas.validate_conversation_assignee() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM FROM saas.communication_line_memberships g
  JOIN saas.whatsapp_lines l ON (l.tenant_id, l.id) = (g.tenant_id, g.line_id)
  JOIN saas.tenant_memberships m ON (m.tenant_id, m.id) = (g.tenant_id, g.membership_id)
  JOIN saas.users u ON u.id = m.user_id
  WHERE (g.tenant_id, g.line_id, g.membership_id) = (NEW.tenant_id, NEW.line_id, NEW.membership_id)
    AND g.revoked_at IS NULL AND l.enabled AND m.status = 'active' AND u.status = 'active'
    AND EXISTS (
      SELECT FROM saas.tenant_member_roles mr JOIN saas.role_permissions p USING (tenant_id, role_id)
      WHERE (mr.tenant_id, mr.membership_id) = (m.tenant_id, m.id)
        AND p.permission_slug = 'communications.history.read'
    )
  FOR SHARE OF g, l, m, u;
  IF NOT FOUND THEN RAISE check_violation USING MESSAGE = 'Assignee has no active line access'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_conversation_assignee BEFORE INSERT ON saas.conversation_assignments
  FOR EACH ROW EXECUTE FUNCTION saas.validate_conversation_assignee();

-- Migration/fixture operations only. Runtime and operational workers cannot execute them.
CREATE FUNCTION saas.ensure_canonical_conversation(p_tenant uuid, p_line uuid, p_citizen uuid, p_reopen_reason text)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  existing saas.conversations%ROWTYPE;
  result uuid;
  next_mode text;
BEGIN
  IF p_reopen_reason IS NULL OR p_reopen_reason NOT IN ('agent', 'citizen_recontact') THEN
    RAISE check_violation USING MESSAGE = 'Unknown reopen reason';
  END IF;
  PERFORM FROM saas.whatsapp_lines WHERE tenant_id = p_tenant AND id = p_line AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE foreign_key_violation USING MESSAGE = 'Active line required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas:canonical:' || p_tenant || ':' || p_line || ':' || p_citizen || ':whatsapp', 0));
  next_mode := CASE WHEN p_reopen_reason = 'agent' THEN 'human' ELSE 'bot' END;

  SELECT c.* INTO existing FROM saas.conversations c
  WHERE (c.tenant_id, c.line_id, c.citizen_id, c.channel) = (p_tenant, p_line, p_citizen, 'whatsapp')
  ORDER BY (c.status IN ('open', 'in_progress')) DESC, c.is_canonical DESC, c.updated_at DESC, c.id DESC
  LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO saas.conversations (tenant_id, line_id, citizen_id, attendance_mode)
      VALUES (p_tenant, p_line, p_citizen, next_mode) RETURNING id INTO result;
    RETURN result;
  END IF;

  IF NOT existing.is_canonical THEN
    UPDATE saas.conversations SET is_canonical = false
      WHERE (tenant_id, line_id, citizen_id, channel) = (p_tenant, p_line, p_citizen, 'whatsapp') AND is_canonical;
    UPDATE saas.conversations SET is_canonical = true WHERE id = existing.id;
  END IF;
  IF existing.status = 'closed' OR EXISTS (
    SELECT FROM saas.conversation_meta
    WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, existing.id) AND flow_state = 'CLOSED'
  ) THEN
    UPDATE saas.conversations SET status = 'open', attendance_mode = next_mode, bot_enabled = false,
      realtime_version = realtime_version + 1, updated_at = now() WHERE id = existing.id;
    UPDATE saas.conversation_meta SET
      flow_state = CASE WHEN next_mode = 'human' THEN 'HUMAN_FLOW' ELSE 'BOT_FLOW' END,
      version = version + 1, locked_by_member_id = NULL, locked_at = NULL, fsm_lock_token = NULL,
      fsm_locked_at = NULL, handover_at = NULL, handoff_kind = NULL, updated_at = now()
    WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, existing.id);
    UPDATE saas.tickets SET status = 'CLOSED', closed_at = now(), close_reason = 'cycle_restart', updated_at = now()
    WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, existing.id)
      AND status IN ('OPEN', 'IN_PROGRESS');
    UPDATE saas.conversation_assignments SET ended_at = now()
    WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, existing.id) AND ended_at IS NULL;
  END IF;
  RETURN existing.id;
END;
$$;

CREATE FUNCTION saas.ensure_active_conversation_ticket(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  result uuid;
BEGIN
  PERFORM FROM saas.whatsapp_lines WHERE tenant_id = p_tenant AND id = p_line AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE foreign_key_violation USING MESSAGE = 'Active line required'; END IF;
  PERFORM FROM saas.conversations
  WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation) AND status IN ('open','in_progress')
  FOR UPDATE;
  IF NOT FOUND THEN RAISE check_violation USING MESSAGE = 'Active conversation required'; END IF;
  SELECT id INTO result FROM saas.tickets
  WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, p_conversation) AND status IN ('OPEN','IN_PROGRESS');
  IF result IS NULL THEN
    INSERT INTO saas.tickets (tenant_id, line_id, conversation_id)
    VALUES (p_tenant, p_line, p_conversation) RETURNING id INTO result;
  END IF;
  RETURN result;
END;
$$;

DO $rls$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['communication_line_memberships', 'conversations', 'conversation_meta',
    'messages', 'message_statuses', 'tickets', 'ticket_messages', 'conversation_assignments',
    'conversation_reads', 'conversation_attachments'] LOOP
    EXECUTE format('ALTER TABLE saas.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE saas.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY migrator ON saas.%I TO nexo_migrator USING (true) WITH CHECK (true)', relation);
    IF relation NOT IN ('communication_line_memberships', 'conversation_reads') THEN
      EXECUTE format('CREATE POLICY runtime_history ON saas.%I FOR SELECT TO nexo_runtime
        USING (saas.can_read_conversation_line(tenant_id, line_id))', relation);
    END IF;
  END LOOP;
END;
$rls$;
CREATE POLICY runtime_own_reads ON saas.conversation_reads FOR SELECT TO nexo_runtime
  USING (saas.can_read_conversation_line(tenant_id, line_id) AND membership_id = saas.current_membership());

GRANT SELECT ON saas.conversations, saas.message_statuses, saas.tickets, saas.ticket_messages,
  saas.conversation_assignments, saas.conversation_reads TO nexo_runtime;
GRANT SELECT (tenant_id, line_id, conversation_id, flow_state, version, updated_at)
  ON saas.conversation_meta TO nexo_runtime;
GRANT SELECT (tenant_id, line_id, conversation_id, id, direction, message_type, body, created_at)
  ON saas.messages TO nexo_runtime;
GRANT SELECT (tenant_id, line_id, conversation_id, id, message_id, file_name, mime_type, size_bytes, created_at)
  ON saas.conversation_attachments TO nexo_runtime;

COMMIT;
