BEGIN;

-- Simulated integrations opt into policy out of band. Match the legacy
-- sliding idle/max-wait formula without reading or changing legacy configuration.
-- Keep the previous 3-second policy for opted-in integrations at upgrade;
-- new gates use legacy's immediate default.
ALTER TABLE saas.whatsapp_simulation_gates
  ADD COLUMN batch_window_ms integer NOT NULL DEFAULT 3000 CHECK (batch_window_ms >= 0),
  ADD COLUMN batch_max_wait_ms integer NOT NULL DEFAULT 30000 CHECK (batch_max_wait_ms > 0);
ALTER TABLE saas.whatsapp_simulation_gates ALTER COLUMN batch_window_ms SET DEFAULT 0;

-- Each new generation snapshots its policy; pre-upgrade rows keep the
-- fixed deadline already promised. Zero idle time makes a single-event
-- generation immediately eligible subject to its predecessor.
ALTER TABLE saas.whatsapp_batches
  ADD COLUMN batch_window_ms integer CHECK (batch_window_ms >= 0),
  ADD COLUMN batch_max_wait_ms integer CHECK (batch_max_wait_ms > 0),
  ADD CONSTRAINT whatsapp_batches_policy_pair_check
    CHECK ((batch_window_ms IS NULL) = (batch_max_wait_ms IS NULL)),
  DROP CONSTRAINT whatsapp_batches_check,
  ADD CONSTRAINT whatsapp_batches_deadline_check
    CHECK (closes_at > opened_at OR (closes_at = opened_at AND batch_window_ms IS NOT DISTINCT FROM 0));

CREATE OR REPLACE FUNCTION saas.assign_simulated_whatsapp_batch(p_event saas.whatsapp_inbox) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  current_batch saas.whatsapp_batches%ROWTYPE;
  next_generation bigint;
  boundary_time timestamptz;
  deadline timestamptz;
  idle_ms integer;
  max_wait_ms integer;
BEGIN
  -- Serialize creation, not execution, for this exact logical scope.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'saas:wa:batch:' || p_event.tenant_id || ':' || p_event.line_id || ':' || p_event.normalized_phone, 0
  ));
  SELECT * INTO current_batch FROM saas.whatsapp_batches
  WHERE (tenant_id, line_id, normalized_phone) = (p_event.tenant_id, p_event.line_id, p_event.normalized_phone)
  ORDER BY generation DESC LIMIT 1 FOR UPDATE;

  boundary_time := clock_timestamp();
  IF current_batch.state = 'pending' AND current_batch.attempts = 0 AND current_batch.closes_at > boundary_time
    AND NOT EXISTS (
      SELECT FROM saas.whatsapp_batch_items
      WHERE (tenant_id, line_id, normalized_phone, generation) =
        (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, current_batch.generation)
      OFFSET 127 LIMIT 1
    ) THEN
    next_generation := current_batch.generation;
    IF current_batch.batch_window_ms IS NOT NULL THEN
      deadline := LEAST(
        current_batch.opened_at + current_batch.batch_max_wait_ms * interval '1 millisecond',
        boundary_time + current_batch.batch_window_ms * interval '1 millisecond'
      );
      UPDATE saas.whatsapp_batches SET closes_at = deadline, available_at = deadline
      WHERE id = current_batch.id;
    END IF;
  ELSE
    next_generation := coalesce(current_batch.generation, 0) + 1;
    SELECT g.batch_window_ms, g.batch_max_wait_ms INTO STRICT idle_ms, max_wait_ms
    FROM saas.whatsapp_simulation_gates g
    WHERE (g.tenant_id, g.integration_id) = (p_event.tenant_id, p_event.integration_id);

    deadline := boundary_time + LEAST(idle_ms, max_wait_ms) * interval '1 millisecond';
    INSERT INTO saas.whatsapp_batches
      (tenant_id, line_id, normalized_phone, generation, opened_at, closes_at, available_at,
        batch_window_ms, batch_max_wait_ms)
    VALUES (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, next_generation,
      boundary_time, deadline, deadline, idle_ms, max_wait_ms);
  END IF;
  INSERT INTO saas.whatsapp_batch_items (tenant_id, line_id, normalized_phone, generation, inbox_id)
  VALUES (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, next_generation, p_event.id);
END;
$$;

-- Use the existing locked cycle-restart path on inbound resolved recontact.
-- The old ticket/messages remain historical; active-ticket allocation is unchanged.
CREATE OR REPLACE FUNCTION saas.ensure_canonical_conversation(p_tenant uuid, p_line uuid, p_citizen uuid, p_reopen_reason text)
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
  IF existing.status = 'closed'
    OR (p_reopen_reason = 'citizen_recontact' AND existing.status = 'resolved')
    OR EXISTS (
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

-- A read watermark measures what was durable and visible, not provider chronology.
-- The nullable message column leaves existing history on the Phase 03 cursor.
ALTER TABLE saas.messages ADD COLUMN inbound_ordinal bigint
  CHECK (inbound_ordinal IS NULL OR (direction = 'inbound' AND inbound_ordinal > 0));
CREATE UNIQUE INDEX messages_inbound_ordinal_uq
  ON saas.messages (tenant_id, line_id, conversation_id, inbound_ordinal) WHERE inbound_ordinal IS NOT NULL;
CREATE TRIGGER message_inbound_ordinal_identity BEFORE UPDATE OF inbound_ordinal ON saas.messages
  FOR EACH ROW EXECUTE FUNCTION saas.keep_conversation_identity('inbound_ordinal');

ALTER TABLE saas.conversation_reads
  ADD COLUMN last_inbound_ordinal bigint NOT NULL DEFAULT 0 CHECK (last_inbound_ordinal >= 0);
REVOKE SELECT ON saas.conversation_reads FROM nexo_runtime;
GRANT SELECT (tenant_id, line_id, conversation_id, membership_id, last_message_id, updated_at)
  ON saas.conversation_reads TO nexo_runtime;

CREATE OR REPLACE FUNCTION saas.apply_simulated_whatsapp_message(p_event saas.whatsapp_inbox) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  contact uuid;
  conversation uuid;
  ticket uuid;
  message uuid;
  next_ordinal bigint;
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

  -- The canonical workflow holds the same conversation lock as mark-read.
  -- Reuse the version advanced by each successful append; unlike MAX(message),
  -- it remains monotonic even if history ever needs a privileged data repair.
  SELECT version::bigint + 1 INTO STRICT next_ordinal
  FROM saas.conversation_meta
  WHERE (tenant_id, line_id, conversation_id) = (p_event.tenant_id, p_event.line_id, conversation);

  INSERT INTO saas.messages (
    tenant_id, line_id, conversation_id, direction, message_type, body,
    external_message_id, idempotency_key, created_at, inbound_ordinal
  )
  VALUES (p_event.tenant_id, p_event.line_id, conversation, 'inbound', p_event.payload->>'type', p_event.payload->>'body',
    p_event.external_id, 'wa-in:' || encode(saas.digest(p_event.external_id, 'sha256'), 'hex'), p_event.occurred_at, next_ordinal)
  ON CONFLICT (tenant_id, line_id, external_message_id) DO NOTHING RETURNING id INTO message;
  IF message IS NULL THEN RETURN; END IF;
  INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
  VALUES (p_event.tenant_id, p_event.line_id, conversation, ticket, message);
  UPDATE saas.conversation_meta SET version = version + 1, updated_at = clock_timestamp()
  WHERE (tenant_id, line_id, conversation_id) = (p_event.tenant_id, p_event.line_id, conversation);

  PERFORM saas.record_simulated_whatsapp_change(p_event.tenant_id, p_event.line_id, conversation, 'messages_changed');
END;
$$;

CREATE OR REPLACE FUNCTION saas.mark_simulated_whatsapp_read(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  actor record;
  newest uuid;
  newest_ordinal bigint;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'batches');
  IF NOT FOUND OR NOT saas.lock_simulated_whatsapp_actor(
    p_tenant, p_line, actor.user_id, actor.membership_id, saas.context_uuid('nexo.session_id'),
    'communications.history.read'
  ) THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM saas.conversations WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation) FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  SELECT id INTO newest FROM saas.messages
  WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, p_conversation) AND direction = 'inbound'
  ORDER BY created_at DESC, id DESC LIMIT 1;
  IF newest IS NULL THEN RETURN; END IF;
  SELECT COALESCE(max(m.inbound_ordinal), 0) INTO newest_ordinal
  FROM saas.messages m
  WHERE (m.tenant_id, m.line_id, m.conversation_id) = (p_tenant, p_line, p_conversation)
    AND m.inbound_ordinal IS NOT NULL;

  INSERT INTO saas.conversation_reads AS mark
    (tenant_id, line_id, conversation_id, membership_id, last_message_id, last_inbound_ordinal)
  VALUES (p_tenant, p_line, p_conversation, actor.membership_id, newest, newest_ordinal)
  ON CONFLICT (tenant_id, line_id, conversation_id, membership_id) DO UPDATE
    SET last_message_id = EXCLUDED.last_message_id,
      last_inbound_ordinal = GREATEST(mark.last_inbound_ordinal, EXCLUDED.last_inbound_ordinal),
      updated_at = clock_timestamp()
    WHERE mark.last_message_id IS DISTINCT FROM EXCLUDED.last_message_id
      OR mark.last_inbound_ordinal < EXCLUDED.last_inbound_ordinal;
END;
$$;

-- Runtime sees only the scoped aggregate. Never grant direct access to
-- Inbox or to the internal message-order column.
CREATE FUNCTION saas.conversation_unread_count(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT CASE WHEN saas.can_read_conversation_line(p_tenant, p_line) THEN (
    SELECT count(*)::text
    FROM saas.messages m
    LEFT JOIN saas.conversation_reads r ON (r.tenant_id, r.line_id, r.conversation_id, r.membership_id)
      = (p_tenant, p_line, p_conversation, saas.current_membership())
    LEFT JOIN saas.messages seen ON (seen.tenant_id, seen.line_id, seen.conversation_id, seen.id)
      = (r.tenant_id, r.line_id, r.conversation_id, r.last_message_id)
    WHERE (m.tenant_id, m.line_id, m.conversation_id) = (p_tenant, p_line, p_conversation)
      AND m.direction = 'inbound'
      AND CASE WHEN m.inbound_ordinal IS NOT NULL
        THEN m.inbound_ordinal > COALESCE(r.last_inbound_ordinal, 0)
        ELSE COALESCE((m.created_at, m.id) > (seen.created_at, seen.id), true)
      END
  ) END;
$$;
GRANT EXECUTE ON FUNCTION saas.conversation_unread_count(uuid, uuid, uuid) TO nexo_runtime;

COMMIT;
