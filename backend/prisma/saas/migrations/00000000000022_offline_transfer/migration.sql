BEGIN;

CREATE TABLE saas.offline_transfer_records (
  source text NOT NULL CHECK (source ~ '^[a-z0-9-]{1,60}$'),
  entity text NOT NULL,
  source_id text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id),
  target_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  transferred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, entity, source_id, tenant_id)
);
ALTER TABLE saas.offline_transfer_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.offline_transfer_records FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.offline_transfer_records TO nexo_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON saas.offline_transfer_records FROM PUBLIC;

ALTER TABLE saas.whatsapp_campaigns ALTER COLUMN actor_session_id DROP NOT NULL;
ALTER TABLE saas.whatsapp_campaigns
  ADD CHECK (actor_session_id IS NOT NULL OR state IN ('completed', 'cancelled'));
ALTER TABLE saas.whatsapp_campaign_recipients ADD COLUMN archived_dispatch text;
ALTER TABLE saas.whatsapp_campaign_recipients ADD COLUMN archived_receipt text;
ALTER TABLE saas.whatsapp_campaign_recipients ADD CHECK (
  archived_dispatch IS NULL OR
  (send_id IS NULL AND cancelled_at IS NOT NULL AND archived_dispatch IN ('accepted','rejected','unknown','cancelled','retry_exhausted'))
);
ALTER TABLE saas.whatsapp_campaign_recipients ADD CHECK (
  archived_receipt IS NULL OR (archived_dispatch IS NOT NULL AND archived_receipt IN ('sent','delivered','read','failed'))
);

CREATE FUNCTION saas.campaign_page_summary(p_tenant uuid, p_campaign uuid)
RETURNS TABLE(status text, total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT COALESCE(r.archived_receipt, r.archived_dispatch, s.state,
    CASE WHEN r.cancelled_at IS NULL THEN 'pending' ELSE 'cancelled' END), count(*)::integer
    FROM saas.whatsapp_campaign_recipients r
    LEFT JOIN saas.whatsapp_sends s ON s.id = r.send_id
    WHERE (r.tenant_id, r.campaign_id) = (p_tenant, p_campaign)
      AND saas.authorized(p_tenant, 'campaigns.read') AND saas.can_read_conversation_line(p_tenant, r.line_id)
    GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION saas.campaign_page_summary(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.campaign_page_summary(uuid, uuid) TO nexo_runtime;

CREATE OR REPLACE FUNCTION saas.simulated_campaign_results(p_tenant uuid, p_campaign uuid, p_after uuid)
RETURNS TABLE (id uuid, phone varchar, status text, receipt text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE campaign saas.whatsapp_campaigns%ROWTYPE;
BEGIN
  SELECT c.* INTO campaign FROM saas.whatsapp_campaigns c WHERE (c.tenant_id, c.id) = (p_tenant, p_campaign);
  IF NOT FOUND OR NOT saas.authorized(p_tenant, 'campaigns.read') OR
    NOT saas.can_read_conversation_line(p_tenant, campaign.line_id) THEN RAISE no_data_found; END IF;
  RETURN QUERY SELECT r.id, r.phone,
    COALESCE(r.archived_dispatch, s.state, CASE WHEN r.cancelled_at IS NULL THEN 'pending' ELSE 'cancelled' END),
    COALESCE(r.archived_receipt, (SELECT ms.status FROM saas.message_statuses ms
      WHERE (ms.tenant_id, ms.line_id, ms.conversation_id, ms.message_id) =
        (s.tenant_id, s.line_id, s.conversation_id, s.message_id)
      ORDER BY CASE ms.status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END DESC,
        ms.occurred_at DESC LIMIT 1))
  FROM saas.whatsapp_campaign_recipients r LEFT JOIN saas.whatsapp_sends s ON s.id = r.send_id
  WHERE (r.tenant_id, r.line_id, r.campaign_id) = (p_tenant, campaign.line_id, p_campaign)
    AND (p_after IS NULL OR r.id > p_after)
  ORDER BY r.id LIMIT 101;
END;
$$;

COMMIT;
