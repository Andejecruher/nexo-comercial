BEGIN;

INSERT INTO saas.modules (slug, name, technically_available)
VALUES ('whatsapp.campaigns', 'WhatsApp Campaigns', false)
ON CONFLICT (slug) DO NOTHING;
INSERT INTO saas.permissions (slug, module_slug, description) VALUES
  ('campaigns.read', 'whatsapp.campaigns', 'Read WhatsApp campaigns'),
  ('campaigns.manage', 'whatsapp.campaigns', 'Manage simulated campaigns and templates');
INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
SELECT r.tenant_id, r.id, p.slug FROM saas.roles r
CROSS JOIN saas.permissions p
WHERE r.system_role AND r.slug IN ('owner', 'admin') AND p.module_slug = 'whatsapp.campaigns';
INSERT INTO saas.plan_modules (plan_id, module_slug)
SELECT id, 'whatsapp.campaigns' FROM saas.plans WHERE code IN ('business', 'pro') AND version = 1
ON CONFLICT DO NOTHING;
INSERT INTO saas.plan_limits (plan_id, limit_key, value)
SELECT id, 'campaign_recipients_daily', 2000 FROM saas.plans WHERE code IN ('business', 'pro') AND version = 1
ON CONFLICT DO NOTHING;

ALTER TABLE saas.whatsapp_business_accounts
  ADD UNIQUE (tenant_id, id);
ALTER TABLE saas.whatsapp_lines
  ADD UNIQUE (tenant_id, id, account_id);
ALTER TABLE saas.whatsapp_sends
  ADD UNIQUE (tenant_id, line_id, id);

CREATE TABLE saas.whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  language varchar(16) NOT NULL CHECK (length(btrim(language)) > 0),
  body varchar(1024) NOT NULL CHECK (length(btrim(body)) > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'disabled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, account_id, id),
  UNIQUE (tenant_id, account_id, name, language),
  FOREIGN KEY (tenant_id, account_id) REFERENCES saas.whatsapp_business_accounts (tenant_id, id)
);

CREATE TABLE saas.whatsapp_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  account_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  template_id uuid NOT NULL,
  template_version integer NOT NULL,
  created_by_member_id uuid NOT NULL,
  actor_member_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES saas.users (id),
  actor_session_id uuid NOT NULL REFERENCES saas.refresh_sessions (id),
  request_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  name varchar(160) NOT NULL CHECK (length(btrim(name)) > 0),
  purpose varchar(1000) NOT NULL CHECK (length(btrim(purpose)) > 0),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'scheduled', 'paused', 'cancelled', 'completed')),
  scheduled_at timestamptz,
  quota_day date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, line_id, id),
  UNIQUE (tenant_id, created_by_member_id, request_key),
  FOREIGN KEY (tenant_id, created_by_member_id) REFERENCES saas.tenant_memberships (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_member_id) REFERENCES saas.tenant_memberships (tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES saas.whatsapp_integrations (tenant_id, id),
  FOREIGN KEY (tenant_id, line_id, account_id) REFERENCES saas.whatsapp_lines (tenant_id, id, account_id),
  FOREIGN KEY (tenant_id, account_id, template_id) REFERENCES saas.whatsapp_templates (tenant_id, account_id, id)
);

CREATE TABLE saas.whatsapp_campaign_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  phone varchar(15) NOT NULL CHECK (phone ~ '^[1-9][0-9]{7,14}$'),
  rendered_body varchar(4096) NOT NULL CHECK (length(btrim(rendered_body)) > 0),
  send_id uuid UNIQUE,
  cancelled_at timestamptz,
  UNIQUE (tenant_id, line_id, campaign_id, phone),
  FOREIGN KEY (tenant_id, line_id, campaign_id) REFERENCES saas.whatsapp_campaigns (tenant_id, line_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES saas.citizens (tenant_id, id),
  FOREIGN KEY (tenant_id, line_id, send_id) REFERENCES saas.whatsapp_sends (tenant_id, line_id, id)
);
CREATE INDEX whatsapp_campaigns_poll_idx ON saas.whatsapp_campaigns (scheduled_at, id) WHERE state = 'scheduled';
CREATE INDEX whatsapp_campaigns_tenant_page_idx ON saas.whatsapp_campaigns (tenant_id, created_at DESC, id DESC);
CREATE INDEX whatsapp_campaign_recipients_page_idx ON saas.whatsapp_campaign_recipients (tenant_id, line_id, campaign_id, id);
CREATE INDEX whatsapp_campaign_recipients_contact_idx ON saas.whatsapp_campaign_recipients (tenant_id, contact_id);

DO $rls$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['whatsapp_templates', 'whatsapp_campaigns', 'whatsapp_campaign_recipients'] LOOP
    EXECUTE format('ALTER TABLE saas.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE saas.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY migrator ON saas.%I TO nexo_migrator USING (true) WITH CHECK (true)', relation);
  END LOOP;
END
$rls$;

CREATE FUNCTION saas.campaign_account_visible(p_tenant uuid, p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT saas.authorized(p_tenant, 'campaigns.read') AND EXISTS (
    SELECT FROM saas.whatsapp_lines l WHERE (l.tenant_id, l.account_id) = (p_tenant, p_account)
      AND saas.can_read_conversation_line(p_tenant, l.id)
  );
$$;

CREATE POLICY runtime_read ON saas.whatsapp_templates FOR SELECT TO nexo_runtime
  USING (saas.campaign_account_visible(tenant_id, account_id));
CREATE POLICY runtime_read ON saas.whatsapp_campaigns FOR SELECT TO nexo_runtime
  USING (saas.authorized(tenant_id, 'campaigns.read') AND saas.can_read_conversation_line(tenant_id, line_id));
CREATE POLICY runtime_read ON saas.whatsapp_campaign_recipients FOR SELECT TO nexo_runtime
  USING (saas.authorized(tenant_id, 'campaigns.read') AND saas.can_read_conversation_line(tenant_id, line_id));

CREATE FUNCTION saas.write_simulated_whatsapp_template(
  p_tenant uuid, p_line uuid, p_id uuid, p_name text, p_language text, p_body text, p_status text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE authority record;
DECLARE actor record;
DECLARE result uuid;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'send');
  IF NOT FOUND OR EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = p_tenant)
    OR NOT saas.lock_simulated_whatsapp_actor(p_tenant, p_line, actor.user_id,
      actor.membership_id, saas.context_uuid('nexo.session_id'), 'campaigns.manage') THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO saas.whatsapp_templates (tenant_id, account_id, name, language, body, status)
    VALUES (p_tenant, authority.account_id, p_name, p_language, p_body, p_status) RETURNING id INTO result;
  ELSE
    UPDATE saas.whatsapp_templates SET name = p_name, language = p_language, body = p_body,
      status = p_status, version = version + 1
    WHERE (tenant_id, account_id, id) = (p_tenant, authority.account_id, p_id) RETURNING id INTO result;
    IF NOT FOUND THEN RAISE no_data_found; END IF;
  END IF;
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.campaign.template', result);
  RETURN result;
END;
$$;

CREATE FUNCTION saas.write_simulated_whatsapp_campaign(
  p_tenant uuid, p_id uuid, p_line uuid, p_template uuid, p_version integer, p_key uuid, p_hash text,
  p_name text, p_purpose text, p_recipients jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE authority record;
DECLARE actor record;
DECLARE prior saas.whatsapp_campaigns%ROWTYPE;
DECLARE result uuid;
DECLARE inserted integer;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND OR NOT saas.authorized(p_tenant, 'contacts.read') THEN RAISE insufficient_privilege; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO prior FROM saas.whatsapp_campaigns WHERE (tenant_id, id) = (p_tenant, p_id) FOR UPDATE;
    IF NOT FOUND OR NOT saas.can_read_conversation_line(p_tenant, prior.line_id) THEN RAISE no_data_found; END IF;
    IF prior.state <> 'draft' OR prior.line_id <> p_line THEN RAISE check_violation; END IF;
  END IF;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'send');
  IF NOT FOUND OR EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = p_tenant)
    OR NOT saas.lock_simulated_whatsapp_actor(p_tenant, p_line, actor.user_id,
      actor.membership_id, saas.context_uuid('nexo.session_id'), 'campaigns.manage') THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_id IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'saas:campaign:' || p_tenant || ':' || actor.membership_id || ':' || p_key, 0));
    SELECT * INTO prior FROM saas.whatsapp_campaigns
      WHERE (tenant_id, created_by_member_id, request_key) = (p_tenant, actor.membership_id, p_key);
    IF FOUND THEN
      IF prior.request_hash <> p_hash THEN RAISE check_violation; END IF;
      RETURN prior.id;
    END IF;
  END IF;
  PERFORM FROM saas.whatsapp_templates WHERE (tenant_id, account_id, id, version) =
    (p_tenant, authority.account_id, p_template, p_version) AND status = 'approved' FOR SHARE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF jsonb_typeof(p_recipients) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_recipients) NOT BETWEEN 1 AND 2000 THEN RAISE check_violation; END IF;

  IF p_id IS NULL THEN
    INSERT INTO saas.whatsapp_campaigns (tenant_id, line_id, account_id, integration_id,
      template_id, template_version, created_by_member_id, actor_member_id, actor_user_id, actor_session_id, request_key,
      request_hash, name, purpose)
    VALUES (p_tenant, p_line, authority.account_id, authority.integration_id, p_template, p_version,
      actor.membership_id, actor.membership_id, actor.user_id, saas.context_uuid('nexo.session_id'), p_key, p_hash, p_name, p_purpose)
    RETURNING id INTO result;
  ELSE
    UPDATE saas.whatsapp_campaigns SET name = p_name, purpose = p_purpose, template_id = p_template,
      template_version = p_version, updated_at = clock_timestamp()
    WHERE id = p_id RETURNING id INTO result;
    DELETE FROM saas.whatsapp_campaign_recipients WHERE (tenant_id, line_id, campaign_id) = (p_tenant, p_line, result);
  END IF;

  INSERT INTO saas.whatsapp_campaign_recipients (tenant_id, line_id, campaign_id, contact_id, phone, rendered_body)
  SELECT p_tenant, p_line, result, c.id, c.phone, input.body
  FROM jsonb_to_recordset(p_recipients) AS input(id uuid, phone text, body text)
  JOIN saas.citizens c ON (c.tenant_id, c.id, c.phone) = (p_tenant, input.id, input.phone)
  FOR SHARE OF c;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted <> jsonb_array_length(p_recipients) THEN RAISE check_violation; END IF;
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.campaign.saved', result);
  RETURN result;
END;
$$;

CREATE FUNCTION saas.transition_simulated_whatsapp_campaign(
  p_tenant uuid, p_campaign uuid, p_action text, p_schedule timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
DECLARE authority record;
DECLARE actor record;
DECLARE next_state text;
DECLARE admitted_at timestamptz;
DECLARE day date;
DECLARE quota bigint;
BEGIN
  IF NOT saas.authorized(p_tenant, 'campaigns.manage') THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO campaign FROM saas.whatsapp_campaigns WHERE (tenant_id, id) = (p_tenant, p_campaign) FOR UPDATE;
  IF NOT FOUND OR NOT saas.can_read_conversation_line(p_tenant, campaign.line_id) THEN RAISE no_data_found; END IF;
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF p_action = 'cancel' AND campaign.state IN ('draft', 'scheduled', 'paused') THEN
    next_state := 'cancelled';
  ELSIF p_action = 'pause' AND campaign.state = 'scheduled' THEN
    next_state := 'paused';
  ELSIF p_action IN ('schedule', 'resume') AND
        ((p_action = 'schedule' AND campaign.state = 'draft') OR (p_action = 'resume' AND campaign.state = 'paused')) THEN
    admitted_at := greatest(clock_timestamp(), COALESCE(p_schedule, clock_timestamp()));
    IF admitted_at > clock_timestamp() + interval '7 days' THEN RAISE check_violation; END IF;
    day := (admitted_at AT TIME ZONE 'UTC')::date;
    quota := saas.lock_quota(p_tenant, 'campaign_recipients_daily');
    SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_tenant, campaign.line_id, 'send');
    IF NOT FOUND OR authority.integration_id <> campaign.integration_id OR
      EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = p_tenant) OR
      NOT saas.authorized(p_tenant, 'contacts.read') OR NOT saas.lock_simulated_whatsapp_actor(p_tenant, campaign.line_id, actor.user_id, actor.membership_id,
        saas.context_uuid('nexo.session_id'), 'campaigns.manage') THEN RAISE insufficient_privilege; END IF;
    PERFORM FROM saas.whatsapp_templates
    WHERE (tenant_id, account_id, id, version) = (p_tenant, campaign.account_id, campaign.template_id, campaign.template_version)
      AND status = 'approved' FOR SHARE;
    IF NOT FOUND THEN RAISE check_violation; END IF;
    IF (SELECT count(*) FROM saas.whatsapp_campaign_recipients r JOIN saas.whatsapp_campaigns c
        ON (r.tenant_id, r.line_id, r.campaign_id) = (c.tenant_id, c.line_id, c.id)
        WHERE c.tenant_id = p_tenant AND (c.quota_day = day OR c.id = p_campaign)) > quota THEN
      RAISE check_violation USING MESSAGE = 'Campaign daily quota exceeded';
    END IF;
    IF campaign.quota_day IS NOT NULL AND campaign.quota_day <> day THEN RAISE check_violation; END IF;
    IF EXISTS (
      SELECT FROM saas.whatsapp_campaign_recipients r JOIN saas.citizens c
        ON (c.tenant_id, c.id) = (r.tenant_id, r.contact_id)
      WHERE r.campaign_id = p_campaign AND r.send_id IS NULL AND c.phone <> r.phone
    ) THEN RAISE check_violation; END IF;
    next_state := 'scheduled';
    UPDATE saas.whatsapp_campaigns SET scheduled_at = admitted_at, quota_day = day,
      actor_member_id = actor.membership_id, actor_user_id = actor.user_id,
      actor_session_id = saas.context_uuid('nexo.session_id') WHERE id = p_campaign;
  ELSE
    RAISE check_violation;
  END IF;
  UPDATE saas.whatsapp_campaigns SET state = next_state, updated_at = clock_timestamp() WHERE id = p_campaign;
  IF p_action = 'cancel' THEN
    UPDATE saas.whatsapp_campaign_recipients SET cancelled_at = clock_timestamp()
      WHERE (tenant_id, line_id, campaign_id) = (p_tenant, campaign.line_id, p_campaign) AND send_id IS NULL;
  END IF;
  IF p_action IN ('cancel', 'pause', 'resume') THEN
    UPDATE saas.whatsapp_sends s SET
      state = CASE WHEN p_action = 'cancel' THEN 'cancelled' ELSE 'queued' END,
      lease_token = NULL, lease_until = NULL,
      attempts = CASE WHEN s.state = 'leased' AND p_action = 'pause' THEN s.attempts - 1 ELSE s.attempts END,
      available_at = CASE p_action WHEN 'pause' THEN 'infinity'::timestamptz WHEN 'resume' THEN admitted_at ELSE s.available_at END,
      actor_member_id = CASE WHEN p_action = 'resume' THEN actor.membership_id ELSE s.actor_member_id END,
      actor_user_id = CASE WHEN p_action = 'resume' THEN actor.user_id ELSE s.actor_user_id END,
      actor_session_id = CASE WHEN p_action = 'resume' THEN saas.context_uuid('nexo.session_id') ELSE s.actor_session_id END
    FROM saas.whatsapp_campaign_recipients r
    WHERE (r.tenant_id, r.line_id, r.campaign_id) = (p_tenant, campaign.line_id, p_campaign)
      AND r.send_id = s.id AND s.state IN ('queued', 'leased', 'retryable');
  END IF;
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.campaign.' || p_action, p_campaign);
  RETURN next_state;
END;
$$;

CREATE FUNCTION saas.campaign_dispatch_authority(p_campaign saas.whatsapp_campaigns)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE authority record;
BEGIN
  IF p_campaign.state <> 'scheduled' OR p_campaign.scheduled_at > clock_timestamp() OR
    p_campaign.quota_day IS DISTINCT FROM (clock_timestamp() AT TIME ZONE 'UTC')::date THEN RETURN NULL; END IF;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_campaign.tenant_id, p_campaign.line_id, 'send');
  IF NOT FOUND OR EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = p_campaign.tenant_id)
    OR authority.integration_id <> p_campaign.integration_id OR authority.account_id <> p_campaign.account_id
    OR NOT saas.lock_simulated_whatsapp_actor(p_campaign.tenant_id, p_campaign.line_id, p_campaign.actor_user_id,
      p_campaign.actor_member_id, p_campaign.actor_session_id, 'campaigns.manage')
    OR NOT saas.lock_simulated_whatsapp_actor(p_campaign.tenant_id, p_campaign.line_id, p_campaign.actor_user_id,
      p_campaign.actor_member_id, p_campaign.actor_session_id, 'contacts.read') THEN RETURN NULL; END IF;
  PERFORM FROM saas.whatsapp_templates
    WHERE (tenant_id, account_id, id, version) =
      (p_campaign.tenant_id, p_campaign.account_id, p_campaign.template_id, p_campaign.template_version)
      AND status = 'approved' FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN authority.phone_number_id;
END;
$$;

CREATE FUNCTION saas.prepare_simulated_whatsapp_campaign() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
DECLARE recipient saas.whatsapp_campaign_recipients%ROWTYPE;
DECLARE conversation uuid;
DECLARE message uuid;
DECLARE ticket uuid;
DECLARE send uuid;
BEGIN
  SELECT c.* INTO campaign FROM saas.whatsapp_campaigns c
  WHERE c.state = 'scheduled' AND c.scheduled_at <= clock_timestamp()
    AND (EXISTS (SELECT FROM saas.whatsapp_campaign_recipients r WHERE r.campaign_id = c.id
      AND r.send_id IS NULL AND r.cancelled_at IS NULL)
      OR NOT EXISTS (SELECT FROM saas.whatsapp_campaign_recipients r JOIN saas.whatsapp_sends s ON s.id = r.send_id
        WHERE r.campaign_id = c.id AND s.state IN ('queued', 'leased', 'sending', 'retryable')))
  ORDER BY c.scheduled_at, c.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;
  SELECT r.* INTO recipient FROM saas.whatsapp_campaign_recipients r
  WHERE (r.tenant_id, r.line_id, r.campaign_id) = (campaign.tenant_id, campaign.line_id, campaign.id)
    AND r.send_id IS NULL AND r.cancelled_at IS NULL ORDER BY r.id LIMIT 1;
  IF NOT FOUND THEN
    IF EXISTS (SELECT FROM saas.whatsapp_campaign_recipients r JOIN saas.whatsapp_sends s ON s.id = r.send_id
      WHERE r.campaign_id = campaign.id AND s.state IN ('queued', 'leased', 'sending', 'retryable')) THEN RETURN 'pending'; END IF;
    UPDATE saas.whatsapp_campaigns SET state = 'completed', updated_at = clock_timestamp() WHERE id = campaign.id;
    RETURN 'completed';
  END IF;

  IF saas.campaign_dispatch_authority(campaign) IS NULL THEN
    UPDATE saas.whatsapp_campaign_recipients SET cancelled_at = clock_timestamp()
      WHERE campaign_id = campaign.id AND send_id IS NULL AND cancelled_at IS NULL;
    UPDATE saas.whatsapp_campaigns SET state = 'cancelled', updated_at = clock_timestamp() WHERE id = campaign.id;
    INSERT INTO saas.tenant_audit_events (tenant_id, actor_member_id, actor_user_id, action, target_id, correlation_id)
      VALUES (campaign.tenant_id, campaign.actor_member_id, campaign.actor_user_id,
        'whatsapp.campaign.authority_revoked', campaign.id, gen_random_uuid());
    RETURN 'cancelled';
  END IF;
  PERFORM FROM saas.citizens WHERE (tenant_id, id, phone) = (campaign.tenant_id, recipient.contact_id, recipient.phone) FOR SHARE;
  IF NOT FOUND THEN
    UPDATE saas.whatsapp_campaign_recipients SET cancelled_at = clock_timestamp() WHERE id = recipient.id;
    RETURN 'recipient_changed';
  END IF;

  conversation := saas.ensure_canonical_conversation(campaign.tenant_id, campaign.line_id, recipient.contact_id, 'agent');
  ticket := saas.ensure_active_conversation_ticket(campaign.tenant_id, campaign.line_id, conversation);
  INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, message_type, body, idempotency_key)
    VALUES (campaign.tenant_id, campaign.line_id, conversation, 'outbound', 'template',
      recipient.rendered_body, 'campaign:' || recipient.id) RETURNING id INTO message;
  INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
    VALUES (campaign.tenant_id, campaign.line_id, conversation, ticket, message);
  INSERT INTO saas.whatsapp_sends (tenant_id, line_id, conversation_id, message_id, integration_id,
    actor_member_id, actor_user_id, actor_session_id, request_key, dispatch_phone)
    VALUES (campaign.tenant_id, campaign.line_id, conversation, message, campaign.integration_id,
      campaign.actor_member_id, campaign.actor_user_id, campaign.actor_session_id, 'campaign:' || recipient.id,
      recipient.phone) RETURNING id INTO send;
  UPDATE saas.whatsapp_campaign_recipients SET send_id = send WHERE id = recipient.id;
  PERFORM saas.record_simulated_whatsapp_change(campaign.tenant_id, campaign.line_id, conversation, 'messages_changed');
  RETURN 'prepared';
END;
$$;

ALTER FUNCTION saas.begin_simulated_whatsapp_send(uuid, uuid) RENAME TO begin_simulated_whatsapp_reply;
REVOKE ALL ON FUNCTION saas.begin_simulated_whatsapp_reply(uuid, uuid) FROM PUBLIC, nexo_worker;
CREATE FUNCTION saas.begin_simulated_whatsapp_send(p_job uuid, p_token uuid)
RETURNS TABLE (line_id uuid, integration_id uuid, phone_number_id text, normalized_phone text, body text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE recipient saas.whatsapp_campaign_recipients%ROWTYPE;
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
DECLARE routing_phone text;
DECLARE began text;
BEGIN
  SELECT r.* INTO recipient FROM saas.whatsapp_campaign_recipients r WHERE r.send_id = p_job;
  IF NOT FOUND THEN
    RETURN QUERY SELECT * FROM saas.begin_simulated_whatsapp_reply(p_job, p_token);
    RETURN;
  END IF;
  SELECT c.* INTO STRICT campaign FROM saas.whatsapp_campaigns c WHERE c.id = recipient.campaign_id FOR SHARE;
  IF campaign.state = 'paused' THEN
    UPDATE saas.whatsapp_sends SET state = 'queued', attempts = attempts - 1,
      available_at = 'infinity', lease_token = NULL, lease_until = NULL
      WHERE id = p_job AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
    RETURN;
  END IF;
  routing_phone := saas.campaign_dispatch_authority(campaign);
  IF routing_phone IS NOT NULL THEN
    PERFORM FROM saas.citizens WHERE (tenant_id, id, phone) = (campaign.tenant_id, recipient.contact_id, recipient.phone) FOR SHARE;
    IF NOT FOUND THEN routing_phone := NULL; END IF;
  END IF;
  UPDATE saas.whatsapp_sends SET state = CASE WHEN routing_phone IS NOT NULL THEN 'sending' ELSE 'cancelled' END,
    lease_token = CASE WHEN routing_phone IS NOT NULL THEN lease_token END,
    lease_until = CASE WHEN routing_phone IS NOT NULL THEN lease_until END
  WHERE id = p_job AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp()
  RETURNING state INTO began;
  IF began = 'sending' THEN
    RETURN QUERY SELECT campaign.line_id, campaign.integration_id, routing_phone, recipient.phone::text, recipient.rendered_body::text;
  END IF;
END;
$$;

CREATE FUNCTION saas.simulated_campaign_results(p_tenant uuid, p_campaign uuid, p_after uuid)
RETURNS TABLE (id uuid, phone varchar, status text, receipt text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
BEGIN
  SELECT c.* INTO campaign FROM saas.whatsapp_campaigns c WHERE (c.tenant_id, c.id) = (p_tenant, p_campaign);
  IF NOT FOUND OR NOT saas.authorized(p_tenant, 'campaigns.read') OR
    NOT saas.can_read_conversation_line(p_tenant, campaign.line_id) THEN RAISE no_data_found; END IF;
  RETURN QUERY SELECT r.id, r.phone, COALESCE(s.state, CASE WHEN r.cancelled_at IS NULL THEN 'pending' ELSE 'cancelled' END),
    (SELECT ms.status FROM saas.message_statuses ms WHERE (ms.tenant_id, ms.line_id, ms.conversation_id, ms.message_id) =
      (s.tenant_id, s.line_id, s.conversation_id, s.message_id)
      ORDER BY CASE ms.status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END DESC,
        ms.occurred_at DESC LIMIT 1)
  FROM saas.whatsapp_campaign_recipients r LEFT JOIN saas.whatsapp_sends s ON s.id = r.send_id
  WHERE (r.tenant_id, r.line_id, r.campaign_id) = (p_tenant, campaign.line_id, p_campaign)
    AND (p_after IS NULL OR r.id > p_after)
  ORDER BY r.id LIMIT 101;
END;
$$;

REVOKE ALL ON FUNCTION saas.campaign_account_visible(uuid, uuid),
  saas.write_simulated_whatsapp_template(uuid, uuid, uuid, text, text, text, text),
  saas.write_simulated_whatsapp_campaign(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, jsonb),
  saas.transition_simulated_whatsapp_campaign(uuid, uuid, text, timestamptz),
  saas.campaign_dispatch_authority(saas.whatsapp_campaigns), saas.prepare_simulated_whatsapp_campaign(),
  saas.begin_simulated_whatsapp_send(uuid, uuid), saas.simulated_campaign_results(uuid, uuid, uuid) FROM PUBLIC;
GRANT SELECT ON saas.whatsapp_templates TO nexo_runtime;
GRANT SELECT (id, tenant_id, line_id, template_id, name, purpose, state, scheduled_at, created_at)
  ON saas.whatsapp_campaigns TO nexo_runtime;
GRANT EXECUTE ON FUNCTION saas.campaign_account_visible(uuid, uuid),
  saas.write_simulated_whatsapp_template(uuid, uuid, uuid, text, text, text, text),
  saas.write_simulated_whatsapp_campaign(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, jsonb),
  saas.transition_simulated_whatsapp_campaign(uuid, uuid, text, timestamptz),
  saas.simulated_campaign_results(uuid, uuid, uuid) TO nexo_runtime;
GRANT EXECUTE ON FUNCTION saas.prepare_simulated_whatsapp_campaign(),
  saas.begin_simulated_whatsapp_send(uuid, uuid) TO nexo_worker;

COMMIT;
