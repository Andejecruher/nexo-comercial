BEGIN;

-- A line revision is an invalidation watermark, not a conversation feed.
-- A transactional row update cannot miss a writer that commits out of order.
CREATE TABLE saas.whatsapp_line_realtime_versions (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  PRIMARY KEY (tenant_id, line_id),
  FOREIGN KEY (tenant_id, line_id) REFERENCES saas.whatsapp_lines (tenant_id, id)
);
ALTER TABLE saas.whatsapp_line_realtime_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_line_realtime_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_line_realtime_versions TO nexo_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION saas.advance_whatsapp_line_realtime_version()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  INSERT INTO saas.whatsapp_line_realtime_versions AS current (tenant_id, line_id, version)
    VALUES (NEW.tenant_id, NEW.line_id, 1)
  ON CONFLICT (tenant_id, line_id) DO UPDATE SET version = current.version + 1;
  RETURN NEW;
END;
$$;
-- The existing writers target a single line per transaction. Advance the
-- watermark after their conversation writes, not in the middle of them.
CREATE CONSTRAINT TRIGGER bump_whatsapp_line_realtime_version
  AFTER INSERT ON saas.whatsapp_realtime_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION saas.advance_whatsapp_line_realtime_version();

CREATE FUNCTION saas.read_simulated_whatsapp_line_realtime(
  p_user uuid, p_session uuid, p_tenant uuid, p_line uuid
) RETURNS TABLE (version bigint, valid_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  member_id uuid;
  authority_ends timestamptz;
BEGIN
  -- Same live line→actor lock order as exact-thread subscriptions. The
  -- Socket.IO producer queues the hint synchronously before releasing them.
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'realtime');
  IF NOT FOUND THEN RETURN; END IF;
  member_id := saas.resolve_membership(p_user, p_session, p_tenant);
  IF member_id IS NULL OR NOT saas.lock_simulated_whatsapp_actor(
    p_tenant, p_line, p_user, member_id, p_session, 'communications.history.read'
  ) THEN RETURN; END IF;

  SELECT least(s.expires_at, t.ends_at) INTO authority_ends
  FROM saas.refresh_sessions s JOIN saas.subscriptions t ON t.tenant_id = p_tenant
  WHERE s.id = p_session AND t.status IN ('trialing', 'active');

  RETURN QUERY SELECT coalesce(v.version, 0), bounded.valid_ms
    FROM (SELECT least(2147483647,
      floor(extract(epoch FROM (authority_ends - clock_timestamp())) * 1000))::integer AS valid_ms
    ) bounded
    LEFT JOIN saas.whatsapp_line_realtime_versions v
      ON (v.tenant_id, v.line_id) = (p_tenant, p_line)
    WHERE authority_ends IS NOT NULL AND bounded.valid_ms > 0;
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_line_realtime_enabled(p_tenant uuid, p_line uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  RETURN saas.can_read_conversation_line(p_tenant, p_line)
    AND EXISTS (SELECT FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'realtime'));
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_page_dispatch(
  p_tenant uuid, p_line uuid, p_conversation uuid, p_messages uuid[]
) RETURNS TABLE (message_id uuid, state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF cardinality(p_messages) > 100 OR NOT saas.can_read_conversation_line(p_tenant, p_line)
    THEN RETURN; END IF;
  RETURN QUERY SELECT jobs.message_id, jobs.state FROM saas.whatsapp_sends jobs
  WHERE (jobs.tenant_id, jobs.line_id, jobs.conversation_id) = (p_tenant, p_line, p_conversation)
    AND jobs.message_id = ANY(p_messages);
END;
$$;

REVOKE ALL ON FUNCTION saas.advance_whatsapp_line_realtime_version(),
  saas.read_simulated_whatsapp_line_realtime(uuid, uuid, uuid, uuid),
  saas.simulated_whatsapp_line_realtime_enabled(uuid, uuid),
  saas.simulated_whatsapp_page_dispatch(uuid, uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  saas.read_simulated_whatsapp_line_realtime(uuid, uuid, uuid, uuid),
  saas.simulated_whatsapp_line_realtime_enabled(uuid, uuid),
  saas.simulated_whatsapp_page_dispatch(uuid, uuid, uuid, uuid[]) TO nexo_runtime;

COMMIT;
