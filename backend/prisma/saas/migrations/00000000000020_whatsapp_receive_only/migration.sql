BEGIN;

-- Explicit operational modes. Existing controlled-dispatch rows keep their behavior;
-- receive-only starts suspended and can never be armed for provider dispatch.
ALTER TABLE saas.whatsapp_pilot_controls
  ADD COLUMN mode text NOT NULL DEFAULT 'controlled_dispatch'
    CHECK (mode IN ('controlled_dispatch', 'receive_only')),
  ADD COLUMN inbound_senders text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(inbound_senders) BETWEEN 0 AND 2),
  ADD COLUMN inbound_suspended_reason text NOT NULL DEFAULT 'disabled'
    CHECK (inbound_suspended_reason IN ('disabled', 'manual', 'senders_changed', 'active')),
  ADD CONSTRAINT whatsapp_pilot_receive_only_never_armed CHECK (
    mode <> 'receive_only' OR (armed_until IS NULL AND suspended_reason <> 'armed')
  );

ALTER TABLE saas.whatsapp_pilot_audit DROP CONSTRAINT whatsapp_pilot_audit_event_check;
ALTER TABLE saas.whatsapp_pilot_audit ADD CONSTRAINT whatsapp_pilot_audit_event_check CHECK (
  event IN (
    'initialized', 'armed', 'manual', 'unknown', 'recipients_changed', 'reconciled',
    'receive_initialized', 'receive_resumed', 'receive_suspended', 'receive_senders_changed'
  )
);

-- Independent, closed-by-default designation. No access token, send gate or media gate
-- is required. Pending outbound work makes designation fail instead of being drained.
CREATE FUNCTION saas.initialize_receive_only_whatsapp_pilot(
  p_tenant uuid, p_integration uuid, p_account uuid, p_line uuid, p_senders text[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE feature_not_supported USING MESSAGE = 'Receive-only designation requires READ COMMITTED';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas:wa:pilot:initialize', 0));
  IF EXISTS (SELECT FROM saas.whatsapp_pilot_controls WHERE id = 1) THEN RAISE unique_violation; END IF;
  UPDATE saas.tenants SET updated_at = updated_at WHERE id = p_tenant;
  IF NOT FOUND THEN RAISE check_violation; END IF;
  IF p_senders IS NULL OR cardinality(p_senders) NOT BETWEEN 1 AND 2
    OR cardinality(p_senders) IS DISTINCT FROM (
      SELECT count(DISTINCT phone)::int FROM unnest(p_senders) AS item(phone)
    ) OR EXISTS (
      SELECT FROM unnest(p_senders) AS item(phone)
      WHERE phone !~ '^[1-9][0-9]{7,14}$' OR phone ~ '^521[0-9]{10}$'
    )
  THEN RAISE check_violation; END IF;
  IF NOT EXISTS (
    SELECT FROM saas.whatsapp_lines l
    JOIN saas.whatsapp_business_accounts a
      ON (a.tenant_id, a.id, a.waba_id) = (l.tenant_id, l.account_id, l.waba_id)
    JOIN saas.whatsapp_integrations i
      ON (i.tenant_id, i.id, i.meta_app_id) = (a.tenant_id, a.integration_id, a.meta_app_id)
    JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (a.tenant_id, a.integration_id)
    WHERE (l.tenant_id, a.integration_id, a.id, l.id) = (p_tenant, p_integration, p_account, p_line)
      AND l.enabled AND i.enabled AND g.receive AND g.batches AND NOT g.send AND NOT g.media
  ) OR EXISTS (
    SELECT FROM saas.whatsapp_sends WHERE tenant_id = p_tenant
      AND state IN ('queued', 'retryable', 'leased', 'sending', 'unknown')
  ) THEN RAISE check_violation; END IF;

  -- A receive-only line must start clean. The CRM phone is mutable, so prior
  -- visible history cannot be proven to belong to the declared senders; fail
  -- closed by requiring no preexisting visible messages on the line. Pending
  -- inbound work would be projected after designation and is also rejected.
  IF EXISTS (
    SELECT FROM saas.whatsapp_inbox
    WHERE (tenant_id, line_id) = (p_tenant, p_line) AND handled_at IS NULL
  ) OR EXISTS (
    SELECT FROM saas.messages
    WHERE (tenant_id, line_id) = (p_tenant, p_line)
  ) THEN RAISE check_violation; END IF;

  INSERT INTO saas.whatsapp_pilot_controls (
    id, tenant_id, integration_id, account_id, line_id, mode,
    inbound_senders, inbound_suspended_reason, suspended_reason
  ) VALUES (
    1, p_tenant, p_integration, p_account, p_line, 'receive_only',
    p_senders, 'manual', 'manual'
  );
  INSERT INTO saas.whatsapp_pilot_audit (control_id, event) VALUES (1, 'receive_initialized');
END;
$$;

-- Inbound lifecycle is independent of dispatch arming and recipient configuration.
-- Every change also keeps dispatch disarmed. Emergency suspension does not depend on CAS.
CREATE FUNCTION saas.change_receive_only_whatsapp_pilot(
  p_actor uuid, p_session uuid, p_epoch bigint, p_action text, p_senders text[]
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  revised bigint;
  audit_event text;
BEGIN
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);
  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 FOR UPDATE;
  IF NOT FOUND OR pilot.mode <> 'receive_only' THEN RAISE insufficient_privilege; END IF;
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);
  IF p_action <> 'suspend' AND pilot.epoch IS DISTINCT FROM p_epoch THEN RAISE serialization_failure; END IF;

  CASE p_action
  WHEN 'suspend' THEN
    IF p_senders IS DISTINCT FROM ARRAY[]::text[] THEN RAISE check_violation; END IF;
    IF pilot.inbound_suspended_reason = 'manual' THEN RETURN pilot.epoch; END IF;
    UPDATE saas.whatsapp_pilot_controls SET inbound_suspended_reason = 'manual',
      armed_until = NULL, suspended_reason = 'manual', epoch = epoch + 1 WHERE id = 1;
    audit_event := 'receive_suspended';
  WHEN 'resume' THEN
    IF p_senders IS DISTINCT FROM ARRAY[]::text[] OR cardinality(pilot.inbound_senders) = 0
    THEN RAISE check_violation; END IF;
    UPDATE saas.whatsapp_pilot_controls SET inbound_suspended_reason = 'active',
      armed_until = NULL, suspended_reason = 'manual', epoch = epoch + 1 WHERE id = 1;
    audit_event := 'receive_resumed';
  WHEN 'senders' THEN
    IF p_senders IS NULL OR cardinality(p_senders) NOT BETWEEN 1 AND 2
      OR cardinality(p_senders) IS DISTINCT FROM (
        SELECT count(DISTINCT phone)::int FROM unnest(p_senders) AS item(phone)
      ) OR EXISTS (
        SELECT FROM unnest(p_senders) AS item(phone)
        WHERE phone !~ '^[1-9][0-9]{7,14}$' OR phone ~ '^521[0-9]{10}$'
      )
    THEN RAISE check_violation; END IF;
    UPDATE saas.whatsapp_pilot_controls SET inbound_senders = p_senders,
      inbound_suspended_reason = 'senders_changed', armed_until = NULL,
      suspended_reason = 'manual', epoch = epoch + 1 WHERE id = 1;
    audit_event := 'receive_senders_changed';
  ELSE RAISE check_violation;
  END CASE;
  INSERT INTO saas.whatsapp_pilot_audit (control_id, actor_id, event) VALUES (1, p_actor, audit_event);
  SELECT epoch INTO STRICT revised FROM saas.whatsapp_pilot_controls WHERE id = 1;
  RETURN revised;
END;
$$;

CREATE FUNCTION saas.read_receive_only_whatsapp_pilot_operator_state(p_actor uuid, p_session uuid)
RETURNS TABLE (epoch bigint, suspended boolean, reason text, inbound_senders text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);
  RETURN QUERY SELECT c.epoch, c.inbound_suspended_reason <> 'active',
    c.inbound_suspended_reason, c.inbound_senders
  FROM saas.whatsapp_pilot_controls c WHERE c.id = 1 AND c.mode = 'receive_only';
END;
$$;

-- One immutable request snapshot. The worker has EXECUTE only and cannot read
-- integrations, credentials, conversations, contacts or messages through this port.
CREATE FUNCTION saas.read_receive_only_whatsapp_directory(p_callback uuid)
RETURNS TABLE (
  tenant_id uuid, integration_id uuid, account_id uuid, line_id uuid,
  meta_app_id text, meta_waba_id text, phone_number_id text,
  tenant_status text, integration_status text, line_status text,
  app_secret bytea, verify_token bytea, inbound_senders text[], ingress_suspended boolean
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT p.tenant_id, p.integration_id, p.account_id, p.line_id,
    i.meta_app_id::text, a.waba_id::text, l.phone_number_id::text,
    t.status::text, CASE WHEN i.enabled THEN 'active' ELSE 'disabled' END,
    CASE WHEN l.enabled THEN 'active' ELSE 'disabled' END,
    secret.encrypted, verification.encrypted, p.inbound_senders,
    p.inbound_suspended_reason <> 'active'
  FROM saas.whatsapp_pilot_controls p
  JOIN saas.tenants t ON t.id = p.tenant_id
  JOIN saas.whatsapp_integrations i ON (i.tenant_id, i.id) = (p.tenant_id, p.integration_id)
  JOIN saas.whatsapp_business_accounts a
    ON (a.tenant_id, a.id, a.integration_id) = (p.tenant_id, p.account_id, p.integration_id)
  JOIN saas.whatsapp_lines l
    ON (l.tenant_id, l.id, l.account_id) = (p.tenant_id, p.line_id, p.account_id)
  LEFT JOIN saas.whatsapp_credentials secret
    ON (secret.tenant_id, secret.integration_id, secret.kind) = (p.tenant_id, p.integration_id, 'app_secret')
  LEFT JOIN saas.whatsapp_credentials verification
    ON (verification.tenant_id, verification.integration_id, verification.kind) = (p.tenant_id, p.integration_id, 'verify_token')
  WHERE p.id = 1 AND p.mode = 'receive_only' AND p.integration_id = p_callback;
$$;

-- Database enforcement mirrors HTTP admission and shares the control-row lock with
-- suspension/sender changes. The existing durable inbox remains the sole engine.
CREATE FUNCTION saas.accept_receive_only_whatsapp_delivery(p_events jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  incoming record;
BEGIN
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN RAISE check_violation; END IF;
  IF jsonb_array_length(p_events) > 128 OR octet_length(p_events::text) > 524288 THEN
    RAISE check_violation;
  END IF;

  -- Tenant-before-control lock order: sorted tenant fences first, then the
  -- control row, so admission and a concurrent designation cannot diverge.
  FOR incoming IN
    SELECT DISTINCT e."tenantId" AS "tenantId"
    FROM jsonb_to_recordset(p_events) AS e("tenantId" uuid)
    WHERE e."tenantId" IS NOT NULL
    ORDER BY 1
  LOOP
    PERFORM FROM saas.tenants t WHERE t.id = incoming."tenantId" FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END LOOP;

  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 FOR SHARE;
  IF NOT FOUND OR pilot.mode <> 'receive_only' OR pilot.inbound_suspended_reason <> 'active'
  THEN RAISE insufficient_privilege; END IF;
  FOR incoming IN
    SELECT e.* FROM jsonb_to_recordset(p_events) AS e(
      "tenantId" uuid, "integrationId" uuid, "lineId" uuid,
      kind text, phone text
    )
  LOOP
    IF (incoming."tenantId", incoming."integrationId", incoming."lineId") IS DISTINCT FROM
       (pilot.tenant_id, pilot.integration_id, pilot.line_id)
      OR incoming.kind IS DISTINCT FROM 'message'
      OR NOT COALESCE(incoming.phone = ANY(pilot.inbound_senders), false)
    THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  RETURN saas.accept_simulated_whatsapp_delivery_engine(p_events);
END;
$$;

-- Last-resort database barrier for direct queue calls, internal services and workers.
CREATE FUNCTION saas.deny_receive_only_whatsapp_dispatch()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT FROM saas.whatsapp_pilot_controls
    WHERE tenant_id = NEW.tenant_id AND mode = 'receive_only'
  ) THEN RAISE insufficient_privilege USING MESSAGE = 'Receive-only pilot cannot dispatch'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER whatsapp_receive_only_dispatch_deny
BEFORE INSERT OR UPDATE ON saas.whatsapp_sends
FOR EACH ROW WHEN (NEW.state IN ('queued', 'retryable', 'leased', 'sending', 'unknown'))
EXECUTE FUNCTION saas.deny_receive_only_whatsapp_dispatch();

-- Close the shared simulated-inbox engine so a worker holding EXECUTE on the
-- legacy entry point cannot bypass the receive-only admission wrapper. The
-- engine is renamed out of reach and re-exposed through a guarded wrapper that
-- rejects the designated receive-only tenant on the unauthenticated simulation
-- route while leaving every other tenant byte-for-byte unchanged.
ALTER FUNCTION saas.accept_simulated_whatsapp_delivery(jsonb)
  RENAME TO accept_simulated_whatsapp_delivery_engine;
REVOKE ALL ON FUNCTION saas.accept_simulated_whatsapp_delivery_engine(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION saas.accept_simulated_whatsapp_delivery_engine(jsonb) FROM nexo_worker;

CREATE FUNCTION saas.accept_simulated_whatsapp_delivery(p_events jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  receive_only boolean;
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  incoming record;
BEGIN
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN RAISE check_violation; END IF;
  IF jsonb_array_length(p_events) > 128 OR octet_length(p_events::text) > 524288 THEN
    RAISE check_violation;
  END IF;

  -- Tenant-before-control lock order: sorted tenant fences first, then the
  -- singleton mode, so designation and admission observe one policy.
  FOR incoming IN
    SELECT DISTINCT e."tenantId" AS "tenantId"
    FROM jsonb_to_recordset(p_events) AS e("tenantId" uuid)
    WHERE e."tenantId" IS NOT NULL
    ORDER BY 1
  LOOP
    PERFORM FROM saas.tenants t WHERE t.id = incoming."tenantId" FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END LOOP;

  SELECT (mode = 'receive_only') INTO receive_only FROM saas.whatsapp_pilot_controls WHERE id = 1;
  IF receive_only THEN
    SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1;
    -- The designated tenant is served only by the authenticated receive-only
    -- port. The unauthenticated simulation route must never admit it, even
    -- while ingress is active; every other tenant stays on the plain engine.
    FOR incoming IN
      SELECT e."tenantId" FROM jsonb_to_recordset(p_events) AS e("tenantId" uuid)
    LOOP
      IF incoming."tenantId" = pilot.tenant_id THEN RAISE insufficient_privilege; END IF;
    END LOOP;
  END IF;
  RETURN saas.accept_simulated_whatsapp_delivery_engine(p_events);
END;
$$;

REVOKE ALL ON FUNCTION saas.accept_simulated_whatsapp_delivery(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.accept_simulated_whatsapp_delivery(jsonb) TO nexo_worker;

-- Pilot-scoped batch ports for the receive-only principal. Dormant without a
-- receive-only designation and confined to that exact tenant+line, including
-- expired-lease recovery. Projection still delegates to the existing engine.
CREATE FUNCTION saas.claim_receive_only_whatsapp_batch(p_hint uuid, p_seconds integer)
RETURNS TABLE (batch_id uuid, token uuid, generation bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  candidate uuid;
  next_token uuid := gen_random_uuid();
BEGIN
  IF p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 120 THEN RAISE check_violation; END IF;
  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 AND mode = 'receive_only';
  IF NOT FOUND THEN RETURN; END IF;

  WITH expired AS (
    SELECT id FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id) = (pilot.tenant_id, pilot.line_id)
      AND state = 'leased' AND attempts = 8 AND lease_until <= clock_timestamp()
    ORDER BY available_at, id LIMIT 32 FOR UPDATE SKIP LOCKED
  )
  UPDATE saas.whatsapp_batches b SET state = 'failed', lease_token = NULL, lease_until = NULL
  FROM expired WHERE b.id = expired.id;

  SELECT b.id INTO candidate FROM saas.whatsapp_batches b
  WHERE (tenant_id, line_id) = (pilot.tenant_id, pilot.line_id)
    AND (p_hint IS NULL OR b.id = p_hint)
    AND b.available_at <= clock_timestamp() AND b.attempts < 8
    AND (b.state = 'pending' OR (b.state = 'leased' AND b.lease_until <= clock_timestamp()))
    AND NOT EXISTS (
      SELECT FROM saas.whatsapp_batches prior
      WHERE (prior.tenant_id, prior.line_id, prior.normalized_phone) = (b.tenant_id, b.line_id, b.normalized_phone)
        AND prior.generation < b.generation AND prior.state IN ('pending', 'leased')
    )
  ORDER BY b.available_at, b.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  RETURN QUERY UPDATE saas.whatsapp_batches b SET
    state = 'leased', attempts = b.attempts + 1, lease_token = next_token,
    lease_until = clock_timestamp() + make_interval(secs => p_seconds)
  WHERE b.id = candidate RETURNING b.id, b.lease_token, b.generation;
END;
$$;

CREATE FUNCTION saas.process_receive_only_whatsapp_batch(p_batch uuid, p_token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
BEGIN
  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 AND mode = 'receive_only';
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  IF NOT EXISTS (
    SELECT FROM saas.whatsapp_batches b
    WHERE b.id = p_batch AND (b.tenant_id, b.line_id) = (pilot.tenant_id, pilot.line_id)
  ) THEN RETURN 'stale'; END IF;
  RETURN saas.process_simulated_whatsapp_batch(p_batch, p_token);
END;
$$;

CREATE FUNCTION saas.retry_receive_only_whatsapp_batch(p_batch uuid, p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
BEGIN
  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 AND mode = 'receive_only';
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT FROM saas.whatsapp_batches b
    WHERE b.id = p_batch AND (b.tenant_id, b.line_id) = (pilot.tenant_id, pilot.line_id)
  ) THEN RETURN false; END IF;
  RETURN saas.retry_simulated_whatsapp_batch(p_batch, p_token);
END;
$$;

CREATE OR REPLACE FUNCTION saas.can_create_simulated_whatsapp_contact(p_tenant uuid, p_phone text) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT (session_user = 'nexo_worker' AND EXISTS (
    SELECT FROM saas.whatsapp_batches b JOIN saas.whatsapp_batch_items item
      USING (tenant_id, line_id, normalized_phone, generation)
    JOIN saas.whatsapp_inbox e ON (e.tenant_id, e.line_id, e.normalized_phone, e.id) =
      (item.tenant_id, item.line_id, item.normalized_phone, item.inbox_id)
    WHERE b.id = saas.context_uuid('nexo.wa_batch') AND b.lease_token = saas.context_uuid('nexo.wa_fence')
      AND b.tenant_id = p_tenant AND b.normalized_phone = p_phone
      AND b.state = 'leased' AND b.lease_until > clock_timestamp()
      AND e.id = saas.context_uuid('nexo.wa_event') AND e.kind = 'message' AND e.handled_at IS NULL
  )) OR (session_user = 'nexo_receive' AND EXISTS (
    SELECT FROM saas.whatsapp_pilot_controls pilot
    JOIN saas.whatsapp_batches b ON (b.tenant_id, b.line_id) = (pilot.tenant_id, pilot.line_id)
    JOIN saas.whatsapp_batch_items item
      ON (item.tenant_id, item.line_id, item.normalized_phone, item.generation) =
         (b.tenant_id, b.line_id, b.normalized_phone, b.generation)
    JOIN saas.whatsapp_inbox e ON (e.tenant_id, e.line_id, e.normalized_phone, e.id) =
      (item.tenant_id, item.line_id, item.normalized_phone, item.inbox_id)
    WHERE pilot.id = 1 AND pilot.mode = 'receive_only'
      AND b.id = saas.context_uuid('nexo.wa_batch') AND b.lease_token = saas.context_uuid('nexo.wa_fence')
      AND b.state = 'leased' AND b.lease_until > clock_timestamp()
      AND b.tenant_id = p_tenant AND b.normalized_phone = p_phone
      AND e.id = saas.context_uuid('nexo.wa_event') AND e.kind = 'message' AND e.handled_at IS NULL
  ));
$$;

CREATE OR REPLACE FUNCTION saas.audit_crm_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'citizens' AND TG_OP = 'INSERT' AND session_user IN ('nexo_worker', 'nexo_receive') THEN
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

REVOKE ALL ON FUNCTION saas.initialize_receive_only_whatsapp_pilot(uuid, uuid, uuid, uuid, text[]),
  saas.change_receive_only_whatsapp_pilot(uuid, uuid, bigint, text, text[]),
  saas.read_receive_only_whatsapp_pilot_operator_state(uuid, uuid),
  saas.read_receive_only_whatsapp_directory(uuid),
  saas.accept_receive_only_whatsapp_delivery(jsonb),
  saas.claim_receive_only_whatsapp_batch(uuid, integer),
  saas.process_receive_only_whatsapp_batch(uuid, uuid),
  saas.retry_receive_only_whatsapp_batch(uuid, uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA saas TO nexo_receive;
GRANT EXECUTE ON FUNCTION saas.change_receive_only_whatsapp_pilot(uuid, uuid, bigint, text, text[]),
  saas.read_receive_only_whatsapp_pilot_operator_state(uuid, uuid) TO nexo_platform;
GRANT EXECUTE ON FUNCTION saas.read_receive_only_whatsapp_directory(uuid),
  saas.accept_receive_only_whatsapp_delivery(jsonb),
  saas.claim_receive_only_whatsapp_batch(uuid, integer),
  saas.process_receive_only_whatsapp_batch(uuid, uuid),
  saas.retry_receive_only_whatsapp_batch(uuid, uuid) TO nexo_receive;

COMMIT;
