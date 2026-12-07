BEGIN;

ALTER TABLE saas.whatsapp_business_accounts ADD UNIQUE (tenant_id, id, integration_id);
ALTER TABLE saas.whatsapp_campaigns ADD CONSTRAINT whatsapp_campaigns_account_integration_fkey
  FOREIGN KEY (tenant_id, account_id, integration_id)
  REFERENCES saas.whatsapp_business_accounts (tenant_id, id, integration_id);

CREATE TABLE saas.whatsapp_campaign_media (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  file_name varchar(255) NOT NULL,
  mime_type varchar(127) NOT NULL,
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 1048576),
  PRIMARY KEY (tenant_id, line_id, campaign_id),
  FOREIGN KEY (tenant_id, line_id, campaign_id) REFERENCES saas.whatsapp_campaigns (tenant_id, line_id, id)
);
ALTER TABLE saas.whatsapp_campaign_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_campaign_media FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_campaign_media TO nexo_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON saas.whatsapp_campaign_media FROM PUBLIC;

CREATE FUNCTION saas.write_simulated_whatsapp_campaign_media(
  p_tenant uuid, p_campaign uuid, p_name text, p_mime text, p_content bytea
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
DECLARE actor record;
BEGIN
  SELECT * INTO actor FROM saas.current_actor() WHERE tenant_id = p_tenant;
  IF NOT FOUND OR NOT saas.authorized(p_tenant, 'campaigns.manage') THEN RAISE insufficient_privilege; END IF;
  SELECT c.* INTO campaign FROM saas.whatsapp_campaigns c WHERE (c.tenant_id, c.id) = (p_tenant, p_campaign) FOR UPDATE;
  IF NOT FOUND OR NOT saas.can_read_conversation_line(p_tenant, campaign.line_id) THEN RAISE no_data_found; END IF;
  IF campaign.state <> 'draft' THEN RAISE check_violation; END IF;
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, campaign.line_id, 'send');
  IF NOT FOUND OR NOT saas.lock_simulated_whatsapp_actor(p_tenant, campaign.line_id, actor.user_id,
    actor.membership_id, saas.context_uuid('nexo.session_id'), 'campaigns.manage') THEN RAISE insufficient_privilege; END IF;
  IF p_content IS NULL THEN
    DELETE FROM saas.whatsapp_campaign_media WHERE (tenant_id, line_id, campaign_id) = (p_tenant, campaign.line_id, p_campaign);
  ELSE
    IF length(btrim(p_name)) NOT BETWEEN 1 AND 255 OR p_name ~ '[[:cntrl:]/\\]'
      OR NOT saas.simulated_whatsapp_media_signature(
        CASE p_mime WHEN 'image/png' THEN 'image' WHEN 'image/jpeg' THEN 'image'
          WHEN 'video/mp4' THEN 'video' WHEN 'application/pdf' THEN 'document' ELSE '' END,
        p_mime, p_content
      ) THEN RAISE check_violation; END IF;
    INSERT INTO saas.whatsapp_campaign_media (tenant_id, line_id, campaign_id, file_name, mime_type, content)
    VALUES (p_tenant, campaign.line_id, p_campaign, p_name, p_mime, p_content)
    ON CONFLICT (tenant_id, line_id, campaign_id) DO UPDATE SET
      file_name = EXCLUDED.file_name, mime_type = EXCLUDED.mime_type, content = EXCLUDED.content;
  END IF;
  PERFORM saas.record_tenant_event(p_tenant, 'whatsapp.campaign.media', p_campaign);
END;
$$;

CREATE FUNCTION saas.simulated_campaign_media_info(p_tenant uuid, p_campaign uuid)
RETURNS TABLE (file_name varchar, mime_type varchar, bytes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.file_name, m.mime_type, octet_length(m.content) FROM saas.whatsapp_campaign_media m
  WHERE (m.tenant_id, m.campaign_id) = (p_tenant, p_campaign)
    AND saas.authorized(p_tenant, 'campaigns.read') AND saas.can_read_conversation_line(p_tenant, m.line_id);
$$;

CREATE FUNCTION saas.project_simulated_campaign_media()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  INSERT INTO saas.conversation_attachments (tenant_id, line_id, conversation_id, message_id, file_name, mime_type, size_bytes)
  SELECT s.tenant_id, s.line_id, s.conversation_id, s.message_id, m.file_name, m.mime_type, octet_length(m.content)
  FROM saas.whatsapp_sends s JOIN saas.whatsapp_campaign_media m
    ON (m.tenant_id, m.line_id, m.campaign_id) = (NEW.tenant_id, NEW.line_id, NEW.campaign_id)
  WHERE (s.tenant_id, s.line_id, s.id) = (NEW.tenant_id, NEW.line_id, NEW.send_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_simulated_campaign_media AFTER UPDATE OF send_id ON saas.whatsapp_campaign_recipients
  FOR EACH ROW WHEN (OLD.send_id IS NULL AND NEW.send_id IS NOT NULL) EXECUTE FUNCTION saas.project_simulated_campaign_media();

CREATE FUNCTION saas.authorize_simulated_campaign_media(p_tenant uuid, p_line uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF p_tenant IS DISTINCT FROM saas.context_uuid('nexo.tenant_id') THEN RETURN false; END IF;
  PERFORM FROM saas.lock_simulated_whatsapp_line(p_tenant, p_line, 'media');
  IF NOT FOUND OR NOT COALESCE(saas.lock_simulated_whatsapp_actor(p_tenant, p_line,
    saas.context_uuid('nexo.user_id'), saas.context_uuid('nexo.membership_id'),
    saas.context_uuid('nexo.session_id'), 'communications.simulation.media.read'), false)
  THEN RETURN false; END IF;
  PERFORM FROM saas.whatsapp_media_download_grants g
    WHERE (g.tenant_id, g.line_id, g.membership_id) = (p_tenant, p_line, saas.context_uuid('nexo.membership_id'))
    FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION saas.read_simulated_campaign_attachment(
  p_tenant uuid, p_line uuid, p_conversation uuid, p_message uuid, p_attachment uuid
) RETURNS TABLE(content bytea, mime_type text, file_name text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.content, m.mime_type::text, m.file_name::text FROM saas.conversation_attachments a
  JOIN saas.whatsapp_sends s ON (s.tenant_id, s.line_id, s.conversation_id, s.message_id) =
    (a.tenant_id, a.line_id, a.conversation_id, a.message_id)
  JOIN saas.whatsapp_campaign_recipients r ON (r.tenant_id, r.line_id, r.send_id) = (s.tenant_id, s.line_id, s.id)
  JOIN saas.whatsapp_campaign_media m ON (m.tenant_id, m.line_id, m.campaign_id) = (r.tenant_id, r.line_id, r.campaign_id)
  WHERE (a.tenant_id, a.line_id, a.conversation_id, a.message_id, a.id) =
    (p_tenant, p_line, p_conversation, p_message, p_attachment)
    AND saas.authorize_simulated_campaign_media(p_tenant, p_line);
$$;

CREATE OR REPLACE FUNCTION saas.simulated_whatsapp_attachment_available(p_tenant uuid, p_line uuid,
  p_conversation uuid, p_message uuid, p_attachment uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT saas.authorize_simulated_whatsapp_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment) IS NOT NULL
    OR EXISTS (SELECT FROM saas.read_simulated_campaign_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment));
$$;

CREATE OR REPLACE FUNCTION saas.read_simulated_whatsapp_attachment(p_tenant uuid, p_line uuid,
  p_conversation uuid, p_message uuid, p_attachment uuid)
RETURNS TABLE (content bytea, mime_type text, file_name text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT j.content, a.mime_type::text, a.file_name::text FROM saas.whatsapp_media_jobs j
  JOIN saas.conversation_attachments a ON a.id = j.attachment_id
  WHERE j.id = saas.authorize_simulated_whatsapp_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment)
  UNION ALL
  SELECT * FROM saas.read_simulated_campaign_attachment(p_tenant, p_line, p_conversation, p_message, p_attachment);
$$;

REVOKE ALL ON FUNCTION saas.write_simulated_whatsapp_campaign_media(uuid, uuid, text, text, bytea),
  saas.simulated_campaign_media_info(uuid, uuid), saas.project_simulated_campaign_media(),
  saas.authorize_simulated_campaign_media(uuid, uuid),
  saas.read_simulated_campaign_attachment(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.write_simulated_whatsapp_campaign_media(uuid, uuid, text, text, bytea),
  saas.simulated_campaign_media_info(uuid, uuid) TO nexo_runtime;

COMMIT;
