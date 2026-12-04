BEGIN;

INSERT INTO saas.permissions (slug, module_slug, description)
VALUES ('communications.simulation.send', 'communications.history', 'Send replies in WhatsApp simulation');
INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
SELECT r.tenant_id, r.id, 'communications.simulation.send' FROM saas.roles r
WHERE r.system_role AND r.slug IN ('owner', 'admin');

CREATE TABLE saas.whatsapp_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  actor_member_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES saas.users(id),
  actor_session_id uuid NOT NULL REFERENCES saas.refresh_sessions(id),
  request_key varchar(128) NOT NULL,
  dispatch_phone varchar(15) NOT NULL CHECK (dispatch_phone ~ '^[1-9][0-9]{6,14}$'),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'sending', 'retryable', 'accepted', 'rejected', 'unknown', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, line_id, actor_member_id, request_key),
  UNIQUE (tenant_id, line_id, conversation_id, message_id),
  CHECK ((state IN ('leased', 'sending')) = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  FOREIGN KEY (tenant_id, actor_member_id) REFERENCES saas.tenant_memberships(tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES saas.whatsapp_integrations(tenant_id, id),
  FOREIGN KEY (tenant_id, line_id, conversation_id, message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id)
);
CREATE INDEX whatsapp_send_poll_idx
  ON saas.whatsapp_sends (available_at, id) WHERE state IN ('queued', 'retryable', 'leased', 'sending');
ALTER TABLE saas.whatsapp_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_sends FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_sends TO nexo_migrator USING (true) WITH CHECK (true);

-- Lock the actual authorization rows, not a cached permission or a claimed
-- tenant. Revoking any supporting role/grant, identity or session conflicts
-- with these locks. The line and contracted plan are locked by the caller.
CREATE FUNCTION saas.lock_simulated_whatsapp_actor(
  p_tenant uuid, p_line uuid, p_user uuid, p_member uuid, p_session uuid, p_permission text
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  permission_key text;
BEGIN
  PERFORM FROM saas.tenant_memberships m JOIN saas.users u ON u.id = m.user_id
  JOIN saas.refresh_sessions s ON s.user_id = u.id
  JOIN saas.communication_line_memberships g ON (g.tenant_id, g.membership_id) = (m.tenant_id, m.id)
  WHERE (m.tenant_id, m.id, m.user_id, s.id, g.line_id) = (p_tenant, p_member, p_user, p_session, p_line)
    AND m.status = 'active' AND u.status = 'active'
    AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND s.authz_version = u.authz_version
    AND g.revoked_at IS NULL FOR SHARE OF m, u, s, g;
  IF NOT FOUND THEN RETURN false; END IF;

  FOREACH permission_key IN ARRAY ARRAY['communications.history.read', p_permission] LOOP
    PERFORM FROM saas.tenant_member_roles mr
    JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
    JOIN saas.role_permissions rp ON (rp.tenant_id, rp.role_id) = (r.tenant_id, r.id)
    JOIN saas.permissions p ON p.slug = rp.permission_slug
    JOIN saas.modules m ON m.slug = p.module_slug
    JOIN saas.subscriptions s ON s.tenant_id = mr.tenant_id
    JOIN saas.plan_modules pm ON (pm.plan_id, pm.module_slug) = (s.plan_id, m.slug)
    WHERE (mr.tenant_id, mr.membership_id, p.slug) = (p_tenant, p_member, permission_key)
      AND m.technically_available AND m.status = 'active' AND pm.enabled
      AND s.status IN ('trialing', 'active') AND s.starts_at <= clock_timestamp()
      AND (s.ends_at IS NULL OR s.ends_at > clock_timestamp())
    ORDER BY r.id FOR SHARE OF mr, r, rp, p, m, s, pm;
    IF NOT FOUND THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_reply_window(p_tenant uuid, p_line uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT EXISTS (SELECT FROM saas.messages m
    WHERE (m.tenant_id, m.line_id, m.conversation_id) = (p_tenant, p_line, p_conversation)
      AND m.direction = 'inbound' AND m.created_at BETWEEN clock_timestamp() - interval '24 hours' AND clock_timestamp());
$$;

CREATE FUNCTION saas.queue_simulated_whatsapp_text(
  p_tenant uuid, p_line uuid, p_conversation uuid, p_request text, p_body text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  actor record;
  authority record;
  prior record;
  message uuid;
  recipient text;
  ticket uuid;
  result uuid;
BEGIN
  IF p_request IS NULL OR p_request !~ '^[A-Za-z0-9_-]{1,128}$'
    OR p_body IS NULL OR length(btrim(p_body)) NOT BETWEEN 1 AND 4096 THEN RAISE check_violation; END IF;
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'send');
  IF NOT FOUND OR NOT saas.lock_simulated_whatsapp_actor(
    p_tenant, p_line, actor.user_id, actor.membership_id, saas.context_uuid('nexo.session_id'),
    'communications.simulation.send'
  ) THEN RAISE insufficient_privilege; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'saas:wa:send:' || p_tenant || ':' || p_line || ':' || actor.membership_id || ':' || p_request, 0
  ));
  SELECT o.id, o.conversation_id, m.body INTO prior FROM saas.whatsapp_sends o JOIN saas.messages m
    ON (m.tenant_id, m.line_id, m.conversation_id, m.id) = (o.tenant_id, o.line_id, o.conversation_id, o.message_id)
  WHERE (o.tenant_id, o.line_id, o.actor_member_id, o.request_key) = (p_tenant, p_line, actor.membership_id, p_request);
  IF FOUND THEN
    IF (prior.conversation_id, prior.body) IS DISTINCT FROM (p_conversation, p_body) THEN RAISE check_violation; END IF;
    RETURN prior.id;
  END IF;

  PERFORM FROM saas.conversations WHERE (tenant_id, line_id, id) = (p_tenant, p_line, p_conversation)
    AND status IN ('open', 'in_progress') FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF NOT saas.simulated_whatsapp_reply_window(p_tenant, p_line, p_conversation) THEN RAISE check_violation; END IF;

  SELECT citizen.phone INTO STRICT recipient FROM saas.conversations c
  JOIN saas.citizens citizen ON (citizen.tenant_id, citizen.id) = (c.tenant_id, c.citizen_id)
  WHERE (c.tenant_id, c.line_id, c.id) = (p_tenant, p_line, p_conversation) FOR SHARE OF citizen;
  ticket := saas.ensure_active_conversation_ticket(p_tenant, p_line, p_conversation);
  INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key)
  VALUES (p_tenant, p_line, p_conversation, 'outbound', p_body,
    'wa-out:' || encode(saas.digest(actor.membership_id::text || ':' || p_request, 'sha256'), 'hex'))
  RETURNING id INTO STRICT message;
  INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
  VALUES (p_tenant, p_line, p_conversation, ticket, message);

  INSERT INTO saas.whatsapp_sends (tenant_id, line_id, conversation_id, message_id, integration_id,
    actor_member_id, actor_user_id, actor_session_id, request_key, dispatch_phone)
  VALUES (p_tenant, p_line, p_conversation, message, authority.integration_id,
    actor.membership_id, actor.user_id, saas.context_uuid('nexo.session_id'), p_request, recipient)
  RETURNING id INTO STRICT result;
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.simulation.send.queued', result);
  PERFORM saas.record_simulated_whatsapp_change(p_tenant, p_line, p_conversation, 'messages_changed');
  RETURN result;
END;
$$;

CREATE FUNCTION saas.claim_simulated_whatsapp_send(p_hint uuid)
RETURNS TABLE (job_id uuid, token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  candidate uuid;
BEGIN
  WITH stale AS (
    SELECT id FROM saas.whatsapp_sends WHERE state IN ('leased', 'sending') AND lease_until <= clock_timestamp()
    ORDER BY lease_until, id LIMIT 32 FOR UPDATE SKIP LOCKED
  ) UPDATE saas.whatsapp_sends w
    SET state = CASE WHEN state = 'sending' THEN 'unknown' WHEN attempts = 5 THEN 'rejected' ELSE 'retryable' END,
        lease_until = NULL, lease_token = NULL
    FROM stale WHERE w.id = stale.id;

  SELECT id INTO candidate FROM saas.whatsapp_sends
  WHERE (p_hint IS NULL OR id = p_hint) AND state IN ('queued', 'retryable')
    AND available_at <= clock_timestamp() AND attempts < 5
  ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE saas.whatsapp_sends AS w SET
    state = 'leased', attempts = attempts + 1, lease_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '30 seconds'
  WHERE w.id = candidate RETURNING w.id, w.lease_token;
END;
$$;

CREATE FUNCTION saas.begin_simulated_whatsapp_send(p_job uuid, p_token uuid)
RETURNS TABLE (line_id uuid, integration_id uuid, phone_number_id text, normalized_phone text, body text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  job saas.whatsapp_sends%ROWTYPE;
  authority record;
  authorized boolean;
  active boolean;
BEGIN
  SELECT * INTO job FROM saas.whatsapp_sends WHERE id = p_job;
  IF NOT FOUND OR job.state <> 'leased' OR job.lease_token IS DISTINCT FROM p_token
    OR job.lease_until <= clock_timestamp() THEN RETURN; END IF;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(job.tenant_id, job.line_id, 'send');
  authorized := FOUND AND authority.integration_id IS NOT DISTINCT FROM job.integration_id AND
    saas.lock_simulated_whatsapp_actor(job.tenant_id, job.line_id, job.actor_user_id, job.actor_member_id,
      job.actor_session_id, 'communications.simulation.send');
  PERFORM FROM saas.conversations c
  JOIN saas.citizens citizen ON (citizen.tenant_id, citizen.id) = (c.tenant_id, c.citizen_id)
  WHERE (c.tenant_id, c.line_id, c.id) = (job.tenant_id, job.line_id, job.conversation_id)
    AND c.status IN ('open', 'in_progress') AND citizen.phone = job.dispatch_phone
  FOR SHARE OF c, citizen;
  active := FOUND;
  IF NOT authorized OR NOT active OR NOT saas.simulated_whatsapp_reply_window(job.tenant_id, job.line_id, job.conversation_id) THEN
    UPDATE saas.whatsapp_sends SET state = 'cancelled', lease_token = NULL, lease_until = NULL
    WHERE id = p_job AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
    RETURN;
  END IF;
  UPDATE saas.whatsapp_sends SET state = 'sending'
  WHERE id = p_job AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT job.line_id, job.integration_id, authority.phone_number_id, job.dispatch_phone::text, m.body
    FROM saas.messages m
    WHERE (m.tenant_id, m.line_id, m.conversation_id, m.id) =
      (job.tenant_id, job.line_id, job.conversation_id, job.message_id);
END;
$$;

CREATE FUNCTION saas.finish_simulated_whatsapp_send(p_job uuid, p_token uuid, p_result text, p_external text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  job saas.whatsapp_sends%ROWTYPE;
  outcome text := p_result;
BEGIN
  IF p_result IS NULL OR p_result NOT IN ('accepted', 'rejected', 'retryable', 'unknown')
    OR (p_result = 'accepted' AND (p_external IS NULL OR p_external !~ '^sim-[A-Za-z0-9_-]{1,200}$'))
  THEN RAISE check_violation; END IF;
  SELECT * INTO job FROM saas.whatsapp_sends WHERE id = p_job;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  -- If any external attempt was authorized before disable, its outcome must
  -- not be retried automatically merely because writing the acknowledgement failed.
  PERFORM FROM saas.lock_simulated_whatsapp_line(job.tenant_id, job.line_id, 'send');
  IF NOT FOUND THEN outcome := 'unknown'; END IF;
  PERFORM FROM saas.whatsapp_sends WHERE id = p_job AND state = 'sending'
    AND lease_token = p_token AND lease_until > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  IF outcome = 'accepted' THEN
    BEGIN
      UPDATE saas.messages SET external_message_id = p_external
      WHERE (tenant_id, line_id, conversation_id, id) = (job.tenant_id, job.line_id, job.conversation_id, job.message_id);
      INSERT INTO saas.message_statuses (tenant_id, line_id, conversation_id, message_id, status, event_key, occurred_at)
      VALUES (job.tenant_id, job.line_id, job.conversation_id, job.message_id, 'sent', 'sim:accepted', clock_timestamp());
    EXCEPTION WHEN unique_violation THEN outcome := 'unknown';
    END;
  ELSIF outcome = 'retryable' AND job.attempts >= 5 THEN
    outcome := 'rejected';
  END IF;
  PERFORM saas.record_simulated_whatsapp_change(job.tenant_id, job.line_id, job.conversation_id, 'delivery_changed');
  UPDATE saas.whatsapp_sends SET state = outcome, lease_token = NULL, lease_until = NULL,
    available_at = CASE WHEN outcome = 'retryable' THEN clock_timestamp() + make_interval(secs => power(2, job.attempts)::int)
      ELSE available_at END
  WHERE id = p_job AND state = 'sending' AND lease_token = p_token AND lease_until > clock_timestamp();
  IF NOT FOUND THEN RAISE serialization_failure USING MESSAGE = 'Send lease expired before commit'; END IF;
  RETURN outcome;
END;
$$;

CREATE FUNCTION saas.cancel_simulated_whatsapp_line_sends() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  UPDATE saas.whatsapp_sends SET state = CASE WHEN state = 'sending' THEN 'unknown' ELSE 'cancelled' END,
    lease_token = NULL, lease_until = NULL
  WHERE (tenant_id, line_id) = (NEW.tenant_id, NEW.id) AND state IN ('queued', 'retryable', 'leased', 'sending');
  RETURN NEW;
END;
$$;
CREATE TRIGGER cancel_simulated_whatsapp_line_sends AFTER UPDATE OF enabled ON saas.whatsapp_lines
  FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled) EXECUTE FUNCTION saas.cancel_simulated_whatsapp_line_sends();

GRANT EXECUTE ON FUNCTION saas.queue_simulated_whatsapp_text(uuid, uuid, uuid, text, text) TO nexo_runtime;
GRANT EXECUTE ON FUNCTION saas.claim_simulated_whatsapp_send(uuid), saas.begin_simulated_whatsapp_send(uuid, uuid),
  saas.finish_simulated_whatsapp_send(uuid, uuid, text, text) TO nexo_worker;

COMMIT;
