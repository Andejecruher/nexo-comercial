BEGIN;

ALTER TABLE saas.whatsapp_simulation_gates ADD COLUMN assignments boolean NOT NULL DEFAULT false;

INSERT INTO saas.permissions (slug, module_slug, description)
VALUES ('communications.simulation.assign', 'communications.history', 'Assign conversations in WhatsApp simulation');
INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
SELECT r.tenant_id, r.id, 'communications.simulation.assign' FROM saas.roles r
WHERE r.system_role AND r.slug IN ('owner', 'admin');

CREATE OR REPLACE FUNCTION saas.lock_simulated_whatsapp_line(p_tenant uuid, p_line uuid, p_feature text)
RETURNS TABLE (integration_id uuid, account_id uuid, meta_app_id text, waba_id text, phone_number_id text)
LANGUAGE sql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT i.id, a.id, i.meta_app_id::text, a.waba_id::text, l.phone_number_id::text
  FROM saas.whatsapp_lines l
  JOIN saas.whatsapp_business_accounts a
    ON (a.tenant_id, a.id, a.waba_id) = (l.tenant_id, l.account_id, l.waba_id)
  JOIN saas.whatsapp_integrations i
    ON (i.tenant_id, i.id, i.meta_app_id) = (a.tenant_id, a.integration_id, a.meta_app_id)
  JOIN saas.tenants t ON t.id = i.tenant_id
  JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (t.id, i.id)
  JOIN saas.subscriptions s ON s.tenant_id = t.id
  JOIN saas.plan_modules pm ON (pm.plan_id, pm.module_slug) = (s.plan_id, 'whatsapp')
  JOIN saas.modules m ON m.slug = pm.module_slug
  WHERE (l.tenant_id, l.id) = (p_tenant, p_line) AND l.enabled AND i.enabled AND t.status = 'active'
    AND s.status IN ('trialing', 'active') AND s.starts_at <= clock_timestamp()
    AND (s.ends_at IS NULL OR s.ends_at > clock_timestamp()) AND pm.enabled AND m.status = 'active'
    AND CASE p_feature
      WHEN 'receive' THEN g.receive WHEN 'batches' THEN g.batches WHEN 'send' THEN g.send
      WHEN 'media' THEN g.media WHEN 'realtime' THEN g.realtime WHEN 'assign' THEN g.assignments
      ELSE false END
  FOR SHARE OF l, a, i, t, g, s, pm, m;
$$;

-- Lock the actual entitlement rows read by the Phase 03 trigger. A DELETE
-- committed while validation waits removes the matching row at READ COMMITTED;
-- PostgreSQL rejects the stale row at stronger isolation levels instead.
CREATE FUNCTION saas.lock_simulated_whatsapp_assignee(p_tenant uuid, p_line uuid, p_member uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM FROM saas.communication_line_memberships g
  JOIN saas.whatsapp_lines l ON (l.tenant_id, l.id) = (g.tenant_id, g.line_id)
  JOIN saas.tenant_memberships m ON (m.tenant_id, m.id) = (g.tenant_id, g.membership_id)
  JOIN saas.users u ON u.id = m.user_id
  WHERE (g.tenant_id, g.line_id, g.membership_id) = (p_tenant, p_line, p_member)
    AND g.revoked_at IS NULL AND l.enabled AND m.status = 'active' AND u.status = 'active'
  FOR SHARE OF g, l, m, u;
  IF NOT FOUND THEN RAISE check_violation USING MESSAGE = 'Assignee has no active line access'; END IF;

  PERFORM FROM saas.tenant_member_roles mr
  JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
  JOIN saas.role_permissions p ON (p.tenant_id, p.role_id) = (r.tenant_id, r.id)
  JOIN saas.permissions perm ON perm.slug = p.permission_slug
  JOIN saas.modules module ON module.slug = perm.module_slug
  JOIN saas.subscriptions s ON s.tenant_id = mr.tenant_id
  JOIN saas.plan_modules pm ON (pm.plan_id, pm.module_slug) = (s.plan_id, module.slug)
  WHERE (mr.tenant_id, mr.membership_id, p.permission_slug) =
    (p_tenant, p_member, 'communications.history.read')
    AND module.technically_available AND module.status = 'active' AND pm.enabled
    AND s.status IN ('trialing', 'active') AND s.starts_at <= clock_timestamp()
    AND (s.ends_at IS NULL OR s.ends_at > clock_timestamp())
  ORDER BY r.id FOR SHARE OF mr, r, p, perm, module, s, pm;
  IF NOT FOUND THEN RAISE check_violation USING MESSAGE = 'Assignee has no active line access'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION saas.validate_conversation_assignee() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM saas.lock_simulated_whatsapp_assignee(NEW.tenant_id, NEW.line_id, NEW.membership_id);
  RETURN NEW;
END;
$$;

CREATE FUNCTION saas.assign_simulated_whatsapp_conversation(
  p_tenant uuid, p_line uuid, p_conversation uuid, p_assignee uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  actor record;
  ticket uuid;
  created uuid;
  current_assignment saas.conversation_assignments%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'assign');
  IF NOT FOUND OR NOT saas.lock_simulated_whatsapp_actor(
    p_tenant, p_line, actor.user_id, actor.membership_id, saas.context_uuid('nexo.session_id'),
    'communications.simulation.assign'
  ) THEN RAISE insufficient_privilege; END IF;
  PERFORM saas.lock_simulated_whatsapp_assignee(p_tenant, p_line, p_assignee);
  ticket := saas.ensure_active_conversation_ticket(p_tenant, p_line, p_conversation);

  SELECT * INTO current_assignment FROM saas.conversation_assignments
  WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, p_conversation) AND ended_at IS NULL;
  IF current_assignment.membership_id = p_assignee AND current_assignment.ticket_id = ticket THEN
    RETURN current_assignment.id;
  END IF;
  IF current_assignment.id IS NOT NULL THEN
    UPDATE saas.conversation_assignments SET ended_at = clock_timestamp() WHERE id = current_assignment.id;
  END IF;

  INSERT INTO saas.conversation_assignments (tenant_id, line_id, conversation_id, membership_id, ticket_id)
  VALUES (p_tenant, p_line, p_conversation, p_assignee, ticket) RETURNING id INTO STRICT created;
  UPDATE saas.conversations SET attendance_mode = 'human', bot_enabled = false
  WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation);
  UPDATE saas.conversation_meta SET version = version + 1, flow_state = 'HUMAN_FLOW', updated_at = clock_timestamp()
  WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, p_conversation);
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.simulation.assignment', created);
  PERFORM saas.record_simulated_whatsapp_change(p_tenant, p_line, p_conversation, 'assignment_changed');
  RETURN created;
END;
$$;

CREATE FUNCTION saas.mark_simulated_whatsapp_read(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  actor record;
  newest uuid;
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
  INSERT INTO saas.conversation_reads (tenant_id, line_id, conversation_id, membership_id, last_message_id)
  VALUES (p_tenant, p_line, p_conversation, actor.membership_id, newest)
  ON CONFLICT (tenant_id, line_id, conversation_id, membership_id) DO UPDATE
    SET last_message_id = EXCLUDED.last_message_id, updated_at = clock_timestamp();
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_thread(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  conversation_status text;
  actor record;
  send_ready boolean := false;
  assignment_ready boolean := false;
  read_ready boolean := false;
  realtime_ready boolean := false;
  media_ready boolean := false;
  eligible jsonb := '[]'::jsonb;
  sends jsonb;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND OR NOT saas.can_read_conversation_line(p_tenant, p_line) THEN RAISE no_data_found; END IF;
  SELECT status INTO conversation_status FROM saas.conversations
    WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation);
  IF NOT FOUND THEN RAISE no_data_found; END IF;

  IF conversation_status IN ('open', 'in_progress') THEN
    send_ready := saas.authorized(p_tenant, 'communications.simulation.send')
      AND EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'send'))
      AND saas.simulated_whatsapp_reply_window(p_tenant, p_line, p_conversation);
    assignment_ready := saas.authorized(p_tenant, 'communications.simulation.assign')
      AND EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'assign'));
  END IF;
  read_ready := EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'batches'));
  realtime_ready := EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'realtime'));
  media_ready := saas.authorized(p_tenant, 'communications.simulation.media.read')
    AND EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'media'));
  IF assignment_ready THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', candidates.id, 'label', candidates.email)), '[]'::jsonb)
    INTO eligible FROM (
      SELECT m.id, u.email FROM saas.communication_line_memberships g
      JOIN saas.tenant_memberships m ON (m.tenant_id, m.id) = (g.tenant_id, g.membership_id)
      JOIN saas.users u ON u.id = m.user_id
      WHERE (g.tenant_id, g.line_id) = (p_tenant, p_line) AND g.revoked_at IS NULL
        AND m.status = 'active' AND u.status = 'active' AND EXISTS (
          SELECT FROM saas.tenant_member_roles r JOIN saas.role_permissions p USING (tenant_id, role_id)
          WHERE (r.tenant_id, r.membership_id, p.permission_slug) =
            (p_tenant, m.id, 'communications.history.read')
        )
      ORDER BY u.email, m.id LIMIT 100
    ) candidates;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('messageId', jobs.message_id, 'state', jobs.state)), '[]'::jsonb)
  INTO sends FROM (
    SELECT message_id, state FROM saas.whatsapp_sends
    WHERE (tenant_id, line_id, conversation_id) = (p_tenant, p_line, p_conversation)
    ORDER BY created_at DESC, id DESC LIMIT 100
  ) jobs;
  RETURN jsonb_build_object('mode', 'simulation', 'send', send_ready, 'assign', assignment_ready,
    'read', read_ready, 'realtime', realtime_ready, 'media', media_ready, 'assignees', eligible, 'sends', sends);
END;
$$;

GRANT EXECUTE ON FUNCTION saas.assign_simulated_whatsapp_conversation(uuid, uuid, uuid, uuid),
  saas.mark_simulated_whatsapp_read(uuid, uuid, uuid), saas.simulated_whatsapp_thread(uuid, uuid, uuid) TO nexo_runtime;

COMMIT;
