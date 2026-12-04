BEGIN;

-- Old rejections cannot be attributed reliably. Preserve any historical rows.
ALTER TABLE saas.whatsapp_sends
  DROP CONSTRAINT whatsapp_sends_state_check,
  ADD CONSTRAINT whatsapp_sends_state_check CHECK (state IN (
    'queued', 'leased', 'sending', 'retryable', 'accepted', 'rejected', 'retry_exhausted', 'unknown', 'cancelled'
  ));

-- Keep the existing scoped thread read for recovered and cancelled states.
-- Adding a conversation write after the reaper locks a send could invert begin's lock order.
CREATE OR REPLACE FUNCTION saas.claim_simulated_whatsapp_send(p_hint uuid)
RETURNS TABLE (job_id uuid, token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  candidate uuid;
BEGIN
  WITH stale AS (
    SELECT id FROM saas.whatsapp_sends WHERE state IN ('leased', 'sending') AND lease_until <= clock_timestamp()
    ORDER BY lease_until, id LIMIT 32 FOR UPDATE SKIP LOCKED
  ) UPDATE saas.whatsapp_sends w
    SET state = CASE WHEN state = 'sending' THEN 'unknown' WHEN attempts = 5 THEN 'retry_exhausted' ELSE 'retryable' END,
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

CREATE OR REPLACE FUNCTION saas.finish_simulated_whatsapp_send(p_job uuid, p_token uuid, p_result text, p_external text)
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
    outcome := 'retry_exhausted';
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

COMMIT;
