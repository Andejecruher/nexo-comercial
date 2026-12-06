BEGIN;

-- Configuration is out-of-band on the isolated simulation database. No existing
-- integration is opted in, and neither the HTTP runtime nor the worker can opt in.
CREATE TABLE saas.whatsapp_simulation_gates (
  tenant_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  receive boolean NOT NULL DEFAULT false,
  batches boolean NOT NULL DEFAULT false,
  send boolean NOT NULL DEFAULT false,
  media boolean NOT NULL DEFAULT false,
  realtime boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, integration_id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES saas.whatsapp_integrations(tenant_id, id)
);

CREATE TABLE saas.whatsapp_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  normalized_phone varchar(15) NOT NULL CHECK (normalized_phone ~ '^[1-9][0-9]{6,14}$'),
  kind text NOT NULL CHECK (kind IN ('message', 'receipt')),
  external_id varchar(255) NOT NULL CHECK (length(btrim(external_id)) > 0),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 64),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  UNIQUE (tenant_id, line_id, kind, external_id, event_key),
  FOREIGN KEY (tenant_id, line_id) REFERENCES saas.whatsapp_lines(tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES saas.whatsapp_integrations(tenant_id, id)
);

ALTER TABLE saas.whatsapp_simulation_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_simulation_gates FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_simulation_gates TO nexo_migrator USING (true) WITH CHECK (true);
ALTER TABLE saas.whatsapp_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_inbox TO nexo_migrator USING (true) WITH CHECK (true);

-- Internal only: obtain the authoritative current line tuple, with its state,
-- entitlement and gates locked until the enclosing write completes.
CREATE FUNCTION saas.lock_simulated_whatsapp_line(p_tenant uuid, p_line uuid, p_feature text)
RETURNS TABLE (integration_id uuid, account_id uuid, meta_app_id text, waba_id text, phone_number_id text)
LANGUAGE sql VOLATILE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT i.id, a.id, i.meta_app_id::text, a.waba_id::text, l.phone_number_id::text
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
      WHEN 'media' THEN g.media WHEN 'realtime' THEN g.realtime ELSE false END
  FOR SHARE OF l, a, i, t, g, s, pm, m;
$$;

CREATE FUNCTION saas.accept_simulated_whatsapp_delivery(p_events jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  incoming record;
  authority record;
  inserted integer := 0;
  changed integer;
  deduplication_key text;
  payload jsonb;
BEGIN
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN RAISE check_violation; END IF;
  IF jsonb_array_length(p_events) > 128 OR octet_length(p_events::text) > 524288 THEN
    RAISE check_violation;
  END IF;

  -- The database port receives only normalized records from the signed HTTP adapter.
  -- Sorting lock acquisition also keeps overlapping multi-line deliveries deterministic.
  FOR incoming IN
    SELECT e.* FROM jsonb_to_recordset(p_events) AS e(
      "tenantId" uuid, "lineId" uuid, "integrationId" uuid, "wabaId" uuid,
      "metaAppId" text, "metaWabaId" text, "phoneNumberId" text,
      kind text, phone text, "externalId" text, "occurredAt" timestamptz,
      "messageType" text, body text, media jsonb, status text, "providerEventId" text
    ) ORDER BY e."tenantId", e."lineId", e.phone, e."occurredAt", e."externalId", e.kind
  LOOP
    SELECT * INTO authority FROM saas.lock_simulated_whatsapp_line(incoming."tenantId", incoming."lineId", 'receive');
    IF NOT FOUND OR (authority.integration_id, authority.account_id, authority.meta_app_id,
                     authority.waba_id, authority.phone_number_id) IS DISTINCT FROM
                    (incoming."integrationId", incoming."wabaId", incoming."metaAppId",
                     incoming."metaWabaId", incoming."phoneNumberId")
    THEN RAISE insufficient_privilege; END IF;

    IF incoming.kind = 'message' THEN
      IF incoming."messageType" IS NULL OR incoming."messageType" NOT IN (
        'text', 'unsupported', 'image', 'audio', 'video', 'document', 'sticker'
      ) OR incoming.body IS NULL OR length(incoming.body) > 16384 THEN RAISE check_violation; END IF;
      IF incoming."messageType" NOT IN ('text', 'unsupported') AND (
        incoming.media IS NULL OR jsonb_typeof(incoming.media) <> 'object'
        OR coalesce(length(incoming.media->>'id'), 0) NOT BETWEEN 1 AND 255
        OR coalesce(length(incoming.media->>'mime_type'), 0) > 127
        OR coalesce(length(incoming.media->>'filename'), 0) > 255
        OR coalesce(length(incoming.media->>'sha256'), 0) > 88
      ) THEN RAISE check_violation; END IF;
      deduplication_key := 'message';
      payload := jsonb_build_object('type', incoming."messageType", 'body', incoming.body);
      IF incoming."messageType" NOT IN ('text', 'unsupported') THEN
        payload := payload || jsonb_build_object('media', jsonb_strip_nulls(jsonb_build_object(
          'id', incoming.media->>'id', 'mime', incoming.media->>'mime_type',
          'filename', incoming.media->>'filename', 'sha256', incoming.media->>'sha256'
        )));
      END IF;
    ELSIF incoming.kind = 'receipt' THEN
      IF incoming.status IS NULL OR incoming.status NOT IN ('sent', 'delivered', 'read', 'failed') THEN
        RAISE check_violation;
      END IF;
      IF incoming."providerEventId" IS NOT NULL AND length(incoming."providerEventId") NOT BETWEEN 1 AND 255
      THEN RAISE check_violation; END IF;
      deduplication_key := encode(saas.digest(jsonb_build_array(incoming.phone, incoming."providerEventId",
        CASE WHEN incoming."providerEventId" IS NULL THEN incoming.status END,
        CASE WHEN incoming."providerEventId" IS NULL THEN incoming."occurredAt" END)::text, 'sha256'), 'hex');
      payload := jsonb_strip_nulls(jsonb_build_object('status', incoming.status,
        'providerEventId', incoming."providerEventId"));
    ELSE
      RAISE check_violation;
    END IF;

    payload := payload || jsonb_build_object('authority', jsonb_build_object(
      'accountId', authority.account_id, 'metaAppId', authority.meta_app_id,
      'wabaId', authority.waba_id, 'phoneNumberId', authority.phone_number_id
    ));
    INSERT INTO saas.whatsapp_inbox
      (tenant_id, line_id, integration_id, normalized_phone, kind, external_id, event_key, occurred_at, payload)
    VALUES (incoming."tenantId", incoming."lineId", authority.integration_id, incoming.phone,
      incoming.kind, incoming."externalId", deduplication_key, incoming."occurredAt", payload)
    ON CONFLICT (tenant_id, line_id, kind, external_id, event_key) DO NOTHING;
    GET DIAGNOSTICS changed = ROW_COUNT;
    inserted := inserted + changed;
  END LOOP;
  RETURN inserted;
END;
$$;

GRANT USAGE ON SCHEMA saas TO nexo_worker;
GRANT EXECUTE ON FUNCTION saas.accept_simulated_whatsapp_delivery(jsonb) TO nexo_worker;

COMMIT;
