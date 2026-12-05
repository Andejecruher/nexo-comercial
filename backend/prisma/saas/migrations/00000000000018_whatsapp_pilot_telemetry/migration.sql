BEGIN;

-- Internal pilot monitor only. Each count is capped so diagnostics do not
-- compete without bound with processing; 1000 indicates saturation.
CREATE FUNCTION saas.read_simulated_whatsapp_pilot_state(p_tenant uuid, p_line uuid)
RETURNS TABLE (
  suspended boolean, in_flight integer, attempts_today integer,
  pending_inbox integer, expired_claims integer, unknown_attempts integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  WITH limits AS (
    SELECT statement_timestamp() AS observed_at,
           date_trunc('day', statement_timestamp(), 'UTC') AS utc_start
  )
  SELECT (c.armed_until IS NULL OR c.armed_until <= t.observed_at),
    (SELECT count(*)::int FROM saas.whatsapp_pilot_attempts a
      WHERE a.control_id = c.id AND a.outcome = 'in_flight'),
    (SELECT count(*)::int FROM (
      SELECT 1 FROM saas.whatsapp_pilot_attempts a WHERE a.control_id = c.id
        AND COALESCE(a.closed_at, t.observed_at) >= t.utc_start AND a.reserved_at < t.utc_start + interval '24 hours' LIMIT 1000
    ) current_day),
    (SELECT count(*)::int FROM (
      SELECT 1 FROM saas.whatsapp_inbox i
      WHERE (i.tenant_id, i.line_id) = (c.tenant_id, c.line_id) AND i.handled_at IS NULL LIMIT 1000
    ) pending),
    LEAST(1000,
      (SELECT count(*)::int FROM (
        SELECT 1 FROM saas.whatsapp_batches b
        WHERE (b.tenant_id, b.line_id) = (c.tenant_id, c.line_id) AND b.lease_until <= t.observed_at LIMIT 1000
      ) expired_batches) +
      (SELECT count(*)::int FROM (
        SELECT 1 FROM saas.whatsapp_sends d
        WHERE (d.tenant_id, d.line_id) = (c.tenant_id, c.line_id) AND d.lease_until <= t.observed_at LIMIT 1000
      ) expired_dispatch) +
      (SELECT count(*)::int FROM (
        SELECT 1 FROM saas.whatsapp_media_jobs m
        WHERE (m.tenant_id, m.line_id) = (c.tenant_id, c.line_id) AND m.lease_until <= t.observed_at LIMIT 1000
      ) expired_media)
    ),
    (SELECT count(*)::int FROM (
      SELECT 1 FROM saas.whatsapp_pilot_attempts a
      WHERE a.control_id = c.id AND a.outcome = 'unknown' AND a.reconciled_at IS NULL LIMIT 1000
    ) ambiguous)
  FROM saas.whatsapp_pilot_controls c CROSS JOIN limits t
  WHERE (c.tenant_id, c.line_id) = (p_tenant, p_line);
$$;

REVOKE ALL ON FUNCTION saas.read_simulated_whatsapp_pilot_state(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.read_simulated_whatsapp_pilot_state(uuid, uuid) TO nexo_worker;

COMMIT;
