BEGIN;

CREATE FUNCTION saas.lock_simulated_whatsapp_pilot_operator(p_actor uuid, p_session uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM FROM saas.platform_admins a JOIN saas.users u ON u.id = a.user_id
    JOIN saas.refresh_sessions s ON s.user_id = u.id
  WHERE (u.id, s.id) = (p_actor, p_session) AND a.active AND u.status = 'active'
    AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND s.authz_version = u.authz_version
  FOR SHARE OF a, u, s;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION saas.change_simulated_whatsapp_pilot(p_actor uuid, p_session uuid, p_epoch bigint,
  p_action text, p_recipients text[], p_job uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  audit_event text;
  revised bigint;
BEGIN
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);

  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  -- Row locks protect against revocation, but do not stop time while
  -- the operator waits for the control lock.
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);
  -- Emergency stop is independent of CAS. Version checks still protect
  -- explicit arming, recipient changes and reconciliation.
  IF p_action IS DISTINCT FROM 'suspend' AND pilot.epoch IS DISTINCT FROM p_epoch
    THEN RAISE serialization_failure; END IF;

  CASE p_action
  WHEN 'suspend' THEN
    IF p_job IS NOT NULL OR cardinality(p_recipients) IS DISTINCT FROM 0 THEN RAISE check_violation; END IF;
    IF pilot.armed_until IS NULL AND pilot.suspended_reason = 'manual' THEN RETURN pilot.epoch; END IF;
    UPDATE saas.whatsapp_pilot_controls SET armed_until = NULL, suspended_reason = 'manual',
      epoch = epoch + 1 WHERE id = 1;
    audit_event := 'manual';
  WHEN 'recipients' THEN
    IF p_job IS NOT NULL OR p_recipients IS NULL OR cardinality(p_recipients) > 2
      OR cardinality(p_recipients) IS DISTINCT FROM (SELECT count(DISTINCT phone)::int FROM unnest(p_recipients) AS phones(phone))
      OR EXISTS (SELECT FROM unnest(p_recipients) AS phones(phone) WHERE
        phone !~ '^[1-9][0-9]{6,14}$' OR phone ~ '^521[0-9]{10}$')
    THEN RAISE check_violation; END IF;
    -- A configuration change invalidates every pending job from its prior epoch,
    -- even if a removed number later returns. A fresh human request is required.
    UPDATE saas.whatsapp_pilot_controls SET recipients = p_recipients,
      armed_until = NULL, suspended_reason = 'recipients_changed', epoch = epoch + 1 WHERE id = 1;
    audit_event := 'recipients_changed';
  WHEN 'arm' THEN
    IF p_job IS NOT NULL OR cardinality(p_recipients) IS DISTINCT FROM 0 OR cardinality(pilot.recipients) = 0
      OR pilot.armed_until > clock_timestamp()
      OR EXISTS (SELECT FROM saas.whatsapp_pilot_attempts
        WHERE control_id = 1 AND (outcome = 'in_flight' OR (outcome = 'unknown' AND reconciled_at IS NULL)))
    THEN RAISE check_violation; END IF;
    UPDATE saas.whatsapp_pilot_controls SET
      armed_until = clock_timestamp() + interval '60 minutes', suspended_reason = 'armed', epoch = epoch + 1 WHERE id = 1;
    audit_event := 'armed';
  WHEN 'reconcile' THEN
    IF p_job IS NULL OR cardinality(p_recipients) IS DISTINCT FROM 0 THEN RAISE check_violation; END IF;
    UPDATE saas.whatsapp_pilot_attempts SET reconciled_at = clock_timestamp()
    WHERE job_id = p_job AND control_id = 1 AND outcome = 'unknown' AND reconciled_at IS NULL;
    IF NOT FOUND THEN RAISE check_violation; END IF;
    audit_event := 'reconciled';
  ELSE RAISE check_violation;
  END CASE;
  INSERT INTO saas.whatsapp_pilot_audit (control_id, actor_id, event) VALUES (1, p_actor, audit_event);
  SELECT epoch INTO STRICT revised FROM saas.whatsapp_pilot_controls WHERE id = 1;
  RETURN revised;
END;
$$;

CREATE FUNCTION saas.read_simulated_whatsapp_pilot_operator_state(p_actor uuid, p_session uuid)
RETURNS TABLE (epoch bigint, suspended boolean, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM saas.lock_simulated_whatsapp_pilot_operator(p_actor, p_session);
  RETURN QUERY SELECT c.epoch, clock_timestamp() >= COALESCE(c.armed_until, '-infinity'::timestamptz),
    CASE WHEN c.armed_until <= clock_timestamp() THEN 'expired' ELSE c.suspended_reason END
  FROM saas.whatsapp_pilot_controls c WHERE id = 1;
END;
$$;

CREATE OR REPLACE FUNCTION saas.initialize_simulated_whatsapp_pilot(p_tenant uuid, p_integration uuid, p_account uuid, p_line uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  -- The inverse ordering matters too: under a fixed snapshot the installer
  -- could miss ordinary work that acquired the tenant lock first and committed
  -- without changing the tenant tuple. Read the outbox in a fresh statement.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE feature_not_supported USING MESSAGE = 'Pilot designation requires READ COMMITTED';
  END IF;
  -- Serialize an out-of-band setup with scope-changing operations at a fixed
  -- advisory key only for provisioning; runtime lifecycle uses the control row.
  PERFORM pg_advisory_xact_lock(hashtextextended('saas:wa:pilot:initialize', 0));
  IF EXISTS (SELECT FROM saas.whatsapp_pilot_controls WHERE id = 1) THEN RAISE unique_violation; END IF;
  -- Replace the tenant tuple as well as taking its lock: an older
  -- REPEATABLE READ snapshot must fail before it can miss the binding.
  UPDATE saas.tenants SET updated_at = updated_at WHERE id = p_tenant;
  IF NOT FOUND THEN RAISE check_violation; END IF;
  IF NOT EXISTS (
    SELECT FROM saas.whatsapp_lines l JOIN saas.whatsapp_business_accounts a
      ON (a.tenant_id, a.id, a.waba_id) = (l.tenant_id, l.account_id, l.waba_id)
    JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (a.tenant_id, a.integration_id)
    WHERE (l.tenant_id, a.integration_id, a.id, l.id) = (p_tenant, p_integration, p_account, p_line)
      AND l.enabled AND g.send
  ) OR EXISTS (
    SELECT FROM saas.whatsapp_sends WHERE tenant_id = p_tenant
      AND state IN ('queued', 'retryable', 'leased', 'sending', 'unknown')
  ) THEN RAISE check_violation; END IF;
  INSERT INTO saas.whatsapp_pilot_controls (id, tenant_id, integration_id, account_id, line_id)
    VALUES (1, p_tenant, p_integration, p_account, p_line);
  INSERT INTO saas.whatsapp_pilot_audit (control_id, event) VALUES (1, 'initialized');
END;
$$;

CREATE OR REPLACE FUNCTION saas.lock_simulated_whatsapp_line(p_tenant uuid, p_line uuid, p_feature text)
RETURNS TABLE (integration_id uuid, account_id uuid, meta_app_id text, waba_id text, phone_number_id text)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  -- Snapshot after the tenant lock. At READ COMMITTED the following
  -- statement sees the just-committed designation after any wait.
  -- At REPEATABLE READ the initializer's tuple update causes 40001.
  PERFORM FROM saas.tenants t WHERE t.id = p_tenant FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT i.id, a.id, i.meta_app_id::text, a.waba_id::text, l.phone_number_id::text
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
    AND NOT EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = t.id
      AND (p.integration_id, p.account_id, p.line_id) IS DISTINCT FROM (i.id, a.id, l.id))
  FOR SHARE OF l, a, i, g, s, pm, m;
END;
$$;

CREATE OR REPLACE FUNCTION saas.guard_simulated_whatsapp_pilot_send()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  pilot saas.whatsapp_pilot_controls%ROWTYPE;
  observed_at timestamptz;
BEGIN
  SELECT * INTO pilot FROM saas.whatsapp_pilot_controls WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  observed_at := clock_timestamp();

  IF TG_OP = 'INSERT' THEN
    IF (NEW.integration_id, NEW.line_id) IS DISTINCT FROM (pilot.integration_id, pilot.line_id)
      OR pilot.armed_until IS NULL OR pilot.armed_until <= observed_at
      OR NOT (NEW.dispatch_phone = ANY(pilot.recipients))
    THEN RAISE insufficient_privilege; END IF;
    NEW.pilot_epoch := pilot.epoch;
    RETURN NEW;
  END IF;

  IF OLD.state = 'leased' AND NEW.state = 'sending' THEN
    IF (NEW.integration_id, NEW.line_id, NEW.pilot_epoch) IS DISTINCT FROM (pilot.integration_id, pilot.line_id, pilot.epoch)
      OR pilot.armed_until IS NULL OR pilot.armed_until <= observed_at
      OR NOT (NEW.dispatch_phone = ANY(pilot.recipients))
    THEN
      NEW.state := 'cancelled';
      NEW.lease_until := NULL;
      NEW.lease_token := NULL;
    ELSIF NOT saas.simulated_whatsapp_pilot_has_quota(pilot.id, observed_at) THEN
      -- Quota contention is not an external attempt and must not burn one.
      NEW.state := 'queued';
      NEW.attempts := OLD.attempts - 1;
      NEW.lease_until := NULL;
      NEW.lease_token := NULL;
    ELSE
      -- Advance the physical control tuple without changing the policy epoch.
      -- A stale REPEATABLE READ transaction then fails at its row lock.
      UPDATE saas.whatsapp_pilot_controls SET epoch = epoch WHERE id = pilot.id;
      INSERT INTO saas.whatsapp_pilot_attempts(job_id, control_id, reserved_at)
      VALUES (OLD.id, pilot.id, observed_at);
    END IF;
  ELSIF OLD.state = 'leased' AND NEW.state IN ('retryable','retry_exhausted') THEN
    -- Reaper sees an expired claim that never crossed the authorization fence.
    NEW.state := 'queued';
    NEW.attempts := OLD.attempts - 1;
  ELSIF OLD.state = 'sending' AND NEW.state <> 'sending' THEN
    IF NEW.state NOT IN ('accepted', 'rejected', 'retry_exhausted', 'unknown') THEN RAISE check_violation; END IF;
    UPDATE saas.whatsapp_pilot_attempts SET outcome = NEW.state, closed_at = observed_at
      WHERE job_id = OLD.id AND control_id = pilot.id AND outcome = 'in_flight';
    IF NOT FOUND THEN RAISE check_violation; END IF;
    IF NEW.state = 'unknown' THEN
      UPDATE saas.whatsapp_pilot_controls SET armed_until = NULL, suspended_reason = 'unknown', epoch = epoch + 1
        WHERE id = pilot.id;
      INSERT INTO saas.whatsapp_pilot_audit(control_id, event) VALUES (pilot.id, 'unknown');
    ELSE
      -- Settlement also changes the quota predicate; fence any snapshot
      -- that predates the confirmed terminal state.
      UPDATE saas.whatsapp_pilot_controls SET epoch = epoch WHERE id = pilot.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION saas.lock_simulated_whatsapp_pilot_operator(uuid, uuid),
  saas.read_simulated_whatsapp_pilot_operator_state(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.read_simulated_whatsapp_pilot_operator_state(uuid, uuid) TO nexo_platform;

COMMIT;
