BEGIN;

ALTER TABLE saas.whatsapp_inbox
  ADD COLUMN receipt_attempts integer NOT NULL DEFAULT 0 CHECK (receipt_attempts BETWEEN 0 AND 16),
  ADD COLUMN receipt_available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN receipt_result text CHECK (receipt_result IN ('applied', 'duplicate_or_stale', 'unmatched', 'blocked'));
CREATE INDEX whatsapp_receipt_poll_idx ON saas.whatsapp_inbox (receipt_available_at, id)
  WHERE kind = 'receipt' AND handled_at IS NULL;

CREATE FUNCTION saas.simulated_whatsapp_event_authority_matches(
  event saas.whatsapp_inbox, integration uuid, account uuid, app text, waba text, phone_number text
) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT (event.integration_id, event.payload#>>'{authority,accountId}', event.payload#>>'{authority,metaAppId}',
          event.payload#>>'{authority,wabaId}', event.payload#>>'{authority,phoneNumberId}')
    IS NOT DISTINCT FROM (integration, account::text, app, waba, phone_number);
$$;

CREATE FUNCTION saas.process_simulated_whatsapp_receipt(p_hint uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  event saas.whatsapp_inbox%ROWTYPE;
  authority record;
  target record;
  state text;
  progress integer;
  rank integer;
BEGIN
  SELECT * INTO event FROM saas.whatsapp_inbox
  WHERE (p_hint IS NULL OR id = p_hint) AND kind = 'receipt' AND handled_at IS NULL
    AND receipt_available_at <= clock_timestamp()
  ORDER BY receipt_available_at, id LIMIT 1;
  IF NOT FOUND THEN RETURN 'idle'; END IF;

  -- Take authority before the work lock, as ingress does. Bodies and
  -- identifiers are never trusted to select a different line or integration.
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(event.tenant_id, event.line_id, 'receive');
  IF NOT FOUND OR NOT saas.simulated_whatsapp_event_authority_matches(event, authority.integration_id,
    authority.account_id, authority.meta_app_id, authority.waba_id, authority.phone_number_id)
  THEN state := 'blocked'; END IF;

  SELECT * INTO event FROM saas.whatsapp_inbox WHERE id = event.id AND handled_at IS NULL
    AND receipt_available_at <= clock_timestamp() FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;

  IF state IS NULL THEN
    -- Selecting through the accepted dispatch excludes inbound history,
    -- campaign messages and unknown sends even if an external ID coincides.
    SELECT m.id AS message_id, m.conversation_id INTO target
    FROM saas.messages m
    JOIN saas.whatsapp_sends j USING (tenant_id, line_id, conversation_id)
    JOIN saas.conversations v ON (v.tenant_id, v.line_id, v.id) = (m.tenant_id, m.line_id, m.conversation_id)
    WHERE (m.tenant_id, m.line_id, m.external_message_id) = (event.tenant_id, event.line_id, event.external_id)
      AND m.direction = 'outbound' AND j.message_id = m.id AND j.state = 'accepted'
      AND j.integration_id = event.integration_id AND j.dispatch_phone = event.normalized_phone
    FOR UPDATE OF v;

    IF NOT FOUND THEN
      IF event.receipt_attempts + 1 < 16 THEN
        UPDATE saas.whatsapp_inbox SET receipt_attempts = receipt_attempts + 1,
          receipt_available_at = clock_timestamp() + make_interval(secs => LEAST(300, power(2, receipt_attempts + 1)::int))
        WHERE id = event.id;
        RETURN 'pending';
      END IF;
      state := 'unmatched';
    ELSE
      -- Delivery proof outranks a failure, and an error cannot revoke proof
      -- already recorded. The conversation lock serializes receipt advancement.
      SELECT coalesce(max(CASE s.status WHEN 'sent' THEN 1 WHEN 'failed' THEN 2
        WHEN 'delivered' THEN 3 WHEN 'read' THEN 4 END), 0) INTO progress
      FROM saas.message_statuses s
      WHERE (s.tenant_id, s.line_id, s.conversation_id, s.message_id) =
        (event.tenant_id, event.line_id, target.conversation_id, target.message_id);
      rank := CASE event.payload->>'status' WHEN 'sent' THEN 1 WHEN 'failed' THEN 2
        WHEN 'delivered' THEN 3 WHEN 'read' THEN 4 END;
      state := CASE WHEN rank IS NULL THEN 'blocked' ELSE 'duplicate_or_stale' END;
      IF rank > progress THEN
        INSERT INTO saas.message_statuses
          (tenant_id, line_id, conversation_id, message_id, status, event_key, occurred_at)
        VALUES (event.tenant_id, event.line_id, target.conversation_id, target.message_id,
          event.payload->>'status', 'wa-receipt:' || event.id, event.occurred_at);
        PERFORM saas.record_simulated_whatsapp_change(event.tenant_id, event.line_id, target.conversation_id, 'delivery_changed');
        state := 'applied';
      END IF;
    END IF;
  END IF;

  UPDATE saas.whatsapp_inbox SET handled_at = clock_timestamp(), receipt_result = state,
    receipt_attempts = receipt_attempts + 1 WHERE id = event.id;
  RETURN state;
END;
$$;

INSERT INTO saas.permissions (slug, module_slug, description)
VALUES ('communications.simulation.media.read', 'communications.history', 'Download simulated WhatsApp attachments');

-- Provisioning grants catalog permissions to new system roles. Require a
-- separate explicit download opt-in for a particular line and membership.
CREATE TABLE saas.whatsapp_media_download_grants (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, line_id, membership_id),
  FOREIGN KEY (tenant_id, line_id, membership_id)
    REFERENCES saas.communication_line_memberships(tenant_id, line_id, membership_id) ON DELETE CASCADE
);
ALTER TABLE saas.whatsapp_media_download_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_media_download_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_media_download_grants TO nexo_migrator USING (true) WITH CHECK (true);

CREATE TABLE saas.whatsapp_media_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inbox_id uuid NOT NULL UNIQUE REFERENCES saas.whatsapp_inbox(id),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'available', 'failed', 'blocked')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  attachment_id uuid UNIQUE REFERENCES saas.conversation_attachments(id),
  content bytea CHECK (octet_length(content) BETWEEN 1 AND 1048576),
  CHECK ((state = 'leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state = 'available') = (attachment_id IS NOT NULL AND content IS NOT NULL)),
  CHECK ((attachment_id IS NULL) = (content IS NULL)),
  FOREIGN KEY (tenant_id, line_id, conversation_id, message_id)
    REFERENCES saas.messages(tenant_id, line_id, conversation_id, id)
);
CREATE INDEX whatsapp_media_poll_idx ON saas.whatsapp_media_jobs (available_at, id)
  WHERE state IN ('pending', 'leased');
ALTER TABLE saas.whatsapp_media_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_media_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_media_jobs TO nexo_migrator USING (true) WITH CHECK (true);

-- The Inbox event and Phase 03 message must both be committed (or both roll back).
CREATE FUNCTION saas.queue_simulated_whatsapp_media() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  INSERT INTO saas.whatsapp_media_jobs (inbox_id, tenant_id, line_id, conversation_id, message_id)
  SELECT NEW.id, m.tenant_id, m.line_id, m.conversation_id, m.id
  FROM saas.messages m
  JOIN saas.conversations v ON (v.tenant_id, v.line_id, v.id) = (m.tenant_id, m.line_id, m.conversation_id)
  JOIN saas.citizens c ON (c.tenant_id, c.id) = (v.tenant_id, v.citizen_id)
  WHERE (m.tenant_id, m.line_id, m.external_message_id, c.phone) =
    (NEW.tenant_id, NEW.line_id, NEW.external_id, NEW.normalized_phone)
    AND m.direction = 'inbound' AND m.message_type = NEW.payload->>'type'
    AND m.idempotency_key = 'wa-in:' || encode(saas.digest(NEW.external_id, 'sha256'), 'hex')
  ON CONFLICT (inbox_id) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER queue_simulated_whatsapp_media AFTER UPDATE OF handled_at ON saas.whatsapp_inbox
  FOR EACH ROW WHEN (OLD.handled_at IS NULL AND NEW.handled_at IS NOT NULL
    AND NEW.kind = 'message' AND NEW.payload ? 'media')
  EXECUTE FUNCTION saas.queue_simulated_whatsapp_media();

CREATE FUNCTION saas.claim_simulated_whatsapp_media(p_hint uuid)
RETURNS TABLE (job_id uuid, token uuid, tenant_id uuid, integration_id uuid, line_id uuid,
  account_id uuid, phone_number_id text, media_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  job saas.whatsapp_media_jobs%ROWTYPE;
  event saas.whatsapp_inbox%ROWTYPE;
  authority record;
  authorized boolean;
BEGIN
  SELECT * INTO job FROM saas.whatsapp_media_jobs j
  WHERE (p_hint IS NULL OR j.id = p_hint) AND j.available_at <= clock_timestamp()
    AND (j.state = 'pending' OR (j.state = 'leased' AND j.lease_until <= clock_timestamp()))
  ORDER BY j.available_at, j.id LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO STRICT event FROM saas.whatsapp_inbox WHERE id = job.inbox_id;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(job.tenant_id, job.line_id, 'media');
  authorized := FOUND AND saas.simulated_whatsapp_event_authority_matches(event, authority.integration_id,
    authority.account_id, authority.meta_app_id, authority.waba_id, authority.phone_number_id);

  SELECT * INTO job FROM saas.whatsapp_media_jobs j
  WHERE j.id = job.id AND j.available_at <= clock_timestamp()
    AND (j.state = 'pending' OR (j.state = 'leased' AND j.lease_until <= clock_timestamp()))
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  IF job.attempts >= 5 OR NOT authorized THEN
    UPDATE saas.whatsapp_media_jobs SET state = CASE WHEN authorized THEN 'failed' ELSE 'blocked' END,
      lease_token = NULL, lease_until = NULL WHERE id = job.id;
    RETURN;
  END IF;
  UPDATE saas.whatsapp_media_jobs SET state = 'leased', attempts = attempts + 1,
    lease_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '30 seconds'
  WHERE id = job.id RETURNING lease_token INTO token;
  RETURN QUERY SELECT job.id, token, job.tenant_id, event.integration_id, job.line_id, authority.account_id,
    authority.phone_number_id, event.payload#>>'{media,id}';
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_media_signature(p_kind text, p_type text, p_data bytea)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT CASE
    WHEN p_kind = 'image' AND p_type = 'image/png'
      THEN substring(p_data FROM 1 FOR 8) = decode('89504e470d0a1a0a', 'hex')
    WHEN p_kind = 'image' AND p_type = 'image/jpeg'
      THEN substring(p_data FROM 1 FOR 3) = decode('ffd8ff', 'hex')
    WHEN p_kind = 'sticker' AND p_type = 'image/webp'
      THEN substring(p_data FROM 1 FOR 4) = convert_to('RIFF', 'UTF8')
       AND substring(p_data FROM 9 FOR 4) = convert_to('WEBP', 'UTF8')
    WHEN p_kind = 'audio' AND p_type = 'audio/ogg'
      THEN substring(p_data FROM 1 FOR 4) = convert_to('OggS', 'UTF8')
    WHEN p_kind = 'video' AND p_type = 'video/mp4'
      THEN substring(p_data FROM 5 FOR 4) = convert_to('ftyp', 'UTF8')
    WHEN p_kind = 'document' AND p_type = 'application/pdf'
      THEN substring(p_data FROM 1 FOR 5) = convert_to('%PDF-', 'UTF8')
    ELSE false
  END;
$$;

CREATE FUNCTION saas.finish_simulated_whatsapp_media(p_job uuid, p_token uuid, p_mime text, p_data bytea)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  job saas.whatsapp_media_jobs%ROWTYPE;
  event saas.whatsapp_inbox%ROWTYPE;
  authority record;
  authorized boolean;
  result text;
  attachment uuid;
  declared text;
  checksum text;
  file_name text;
  actual_checksum bytea;
BEGIN
  SELECT * INTO job FROM saas.whatsapp_media_jobs WHERE id = p_job;
  IF NOT FOUND OR p_token IS NULL OR job.lease_token IS DISTINCT FROM p_token THEN RETURN 'stale'; END IF;
  SELECT * INTO STRICT event FROM saas.whatsapp_inbox WHERE id = job.inbox_id;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(job.tenant_id, job.line_id, 'media');
  authorized := FOUND AND saas.simulated_whatsapp_event_authority_matches(event, authority.integration_id,
    authority.account_id, authority.meta_app_id, authority.waba_id, authority.phone_number_id);
  PERFORM FROM saas.whatsapp_media_jobs WHERE id = p_job AND state = 'leased'
    AND lease_token = p_token AND lease_until > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;

  IF NOT authorized THEN
    result := 'blocked';
  ELSIF p_data IS NULL AND p_mime IS NULL THEN
    result := CASE WHEN job.attempts >= 5 THEN 'failed' ELSE 'pending' END;
  ELSIF p_data IS NULL OR p_mime IS NULL OR octet_length(p_data) NOT BETWEEN 1 AND 1048576
    OR NOT saas.simulated_whatsapp_media_signature(event.payload->>'type', p_mime, p_data)
  THEN result := 'failed';
  ELSE
    declared := event.payload#>>'{media,mime}';
    checksum := event.payload#>>'{media,sha256}';
    IF checksum IS NOT NULL THEN actual_checksum := saas.digest(p_data, 'sha256'); END IF;
    IF (declared IS NOT NULL AND lower(btrim(split_part(declared, ';', 1))) <> p_mime)
      OR (checksum IS NOT NULL AND checksum <> encode(actual_checksum, 'base64')
        AND lower(checksum) <> encode(actual_checksum, 'hex'))
    THEN result := 'failed';
    ELSE
      file_name := event.payload#>>'{media,filename}';
      IF file_name IS NULL OR file_name !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$' THEN
        file_name := 'attachment.' || CASE p_mime
          WHEN 'image/png' THEN 'png' WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/webp' THEN 'webp'
          WHEN 'audio/ogg' THEN 'ogg' WHEN 'video/mp4' THEN 'mp4' WHEN 'application/pdf' THEN 'pdf' END;
      END IF;
      INSERT INTO saas.conversation_attachments
        (tenant_id, line_id, conversation_id, message_id, file_name, mime_type, size_bytes)
      VALUES (job.tenant_id, job.line_id, job.conversation_id, job.message_id, file_name, p_mime, octet_length(p_data))
      RETURNING id INTO attachment;
      PERFORM saas.record_simulated_whatsapp_change(job.tenant_id, job.line_id, job.conversation_id, 'attachment_changed');
      result := 'available';
    END IF;
  END IF;

  UPDATE saas.whatsapp_media_jobs SET state = result, lease_token = NULL, lease_until = NULL,
    attachment_id = attachment, content = CASE WHEN result = 'available' THEN p_data ELSE NULL END,
    available_at = CASE WHEN result = 'pending'
      THEN clock_timestamp() + make_interval(secs => power(2, job.attempts)::int) ELSE available_at END
  WHERE id = p_job AND lease_token = p_token AND lease_until > clock_timestamp();
  IF NOT FOUND THEN RAISE serialization_failure USING MESSAGE = 'Media lease expired before commit'; END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION saas.authorize_simulated_whatsapp_attachment(p_tenant uuid, p_line uuid,
  p_conversation uuid, p_message uuid, p_attachment uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  authority record;
  job uuid;
BEGIN
  IF p_tenant IS DISTINCT FROM saas.context_uuid('nexo.tenant_id') THEN RETURN NULL; END IF;
  SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'media');
  IF NOT FOUND OR NOT COALESCE(saas.lock_simulated_whatsapp_actor(p_tenant, p_line,
      saas.context_uuid('nexo.user_id'), saas.context_uuid('nexo.membership_id'), saas.context_uuid('nexo.session_id'),
      'communications.simulation.media.read'), false)
  THEN RETURN NULL; END IF;
  PERFORM FROM saas.whatsapp_media_download_grants g
  WHERE (g.tenant_id, g.line_id, g.membership_id) = (p_tenant, p_line, saas.context_uuid('nexo.membership_id'))
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT j.id INTO job FROM saas.whatsapp_media_jobs j
  JOIN saas.whatsapp_inbox e ON e.id = j.inbox_id
  JOIN saas.conversation_attachments a ON a.id = j.attachment_id AND
    (a.tenant_id, a.line_id, a.conversation_id, a.message_id) = (j.tenant_id, j.line_id, j.conversation_id, j.message_id)
  WHERE (j.tenant_id, j.line_id, j.conversation_id, j.message_id, j.attachment_id) =
    (p_tenant, p_line, p_conversation, p_message, p_attachment)
    AND saas.simulated_whatsapp_event_authority_matches(e, authority.integration_id, authority.account_id,
      authority.meta_app_id, authority.waba_id, authority.phone_number_id) AND j.state = 'available';
  RETURN job;
END;
$$;

CREATE FUNCTION saas.simulated_whatsapp_attachment_available(p_tenant uuid, p_line uuid,
  p_conversation uuid, p_message uuid, p_attachment uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT saas.authorize_simulated_whatsapp_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment) IS NOT NULL;
$$;

CREATE FUNCTION saas.read_simulated_whatsapp_attachment(p_tenant uuid, p_line uuid,
  p_conversation uuid, p_message uuid, p_attachment uuid)
RETURNS TABLE (content bytea, mime_type text, file_name text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT j.content, a.mime_type::text, a.file_name::text FROM saas.whatsapp_media_jobs j
  JOIN saas.conversation_attachments a ON a.id = j.attachment_id
  WHERE j.id = saas.authorize_simulated_whatsapp_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment);
$$;

GRANT EXECUTE ON FUNCTION saas.process_simulated_whatsapp_receipt(uuid),
  saas.claim_simulated_whatsapp_media(uuid), saas.finish_simulated_whatsapp_media(uuid, uuid, text, bytea)
  TO nexo_worker;
GRANT EXECUTE ON FUNCTION saas.read_simulated_whatsapp_attachment(uuid, uuid, uuid, uuid, uuid),
  saas.simulated_whatsapp_attachment_available(uuid, uuid, uuid, uuid, uuid) TO nexo_runtime;

COMMIT;
