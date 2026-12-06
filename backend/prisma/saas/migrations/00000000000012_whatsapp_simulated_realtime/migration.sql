BEGIN;

-- Called once per local socket in a short-lived runtime transaction. The shared
-- row locks stay held until the caller has either enqueued the notification or
-- discarded it. No permission is inherited from a room or from a broker.
CREATE FUNCTION saas.read_simulated_whatsapp_realtime(
  p_user uuid, p_session uuid, p_tenant uuid, p_line uuid, p_conversation uuid
) RETURNS TABLE (id uuid, version integer, type text, valid_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  member_id uuid;
  authority_ends timestamptz;
BEGIN
  -- Match the lock order used by simulated send and assignment: line, actor, then conversation.
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'realtime');
  IF NOT FOUND THEN RETURN; END IF;

  member_id := saas.resolve_membership(p_user, p_session, p_tenant);
  IF member_id IS NULL OR NOT saas.lock_simulated_whatsapp_actor(
    p_tenant, p_line, p_user, member_id, p_session, 'communications.history.read'
  ) THEN RETURN; END IF;

  PERFORM FROM saas.conversations c
  WHERE (c.tenant_id, c.line_id, c.id) = (p_tenant, p_line, p_conversation) FOR KEY SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  -- Physical row locks cannot stop the clock. Return a conservative lease on
  -- the authorization decision, measured after waiting for every relevant lock.
  SELECT least(s.expires_at, t.ends_at) INTO authority_ends
  FROM saas.refresh_sessions s JOIN saas.subscriptions t ON t.tenant_id = p_tenant
  WHERE s.id = p_session AND t.status IN ('trialing', 'active');

  RETURN QUERY
    SELECT latest.id, coalesce(latest.version, 0), latest.kind, bounded.valid_ms
    FROM (SELECT least(2147483647,
      floor(extract(epoch FROM (authority_ends - clock_timestamp())) * 1000))::integer AS valid_ms
    ) bounded
    LEFT JOIN LATERAL (
      SELECT e.id, e.version, e.kind FROM saas.whatsapp_realtime_events e
      WHERE (e.tenant_id, e.line_id, e.conversation_id) = (p_tenant, p_line, p_conversation)
      ORDER BY e.version DESC LIMIT 1
    ) latest ON true
    WHERE authority_ends IS NOT NULL AND bounded.valid_ms > 0;
END;
$$;

REVOKE ALL ON FUNCTION saas.read_simulated_whatsapp_realtime(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.read_simulated_whatsapp_realtime(uuid, uuid, uuid, uuid, uuid) TO nexo_runtime;

COMMIT;
