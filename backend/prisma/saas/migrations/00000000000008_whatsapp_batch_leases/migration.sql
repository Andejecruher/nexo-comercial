BEGIN;

CREATE TABLE saas.whatsapp_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  normalized_phone varchar(15) NOT NULL CHECK (normalized_phone ~ '^[1-9][0-9]{6,14}$'),
  generation bigint NOT NULL CHECK (generation > 0),
  opened_at timestamptz NOT NULL,
  closes_at timestamptz NOT NULL CHECK (closes_at > opened_at),
  available_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'completed', 'cancelled', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  lease_token uuid,
  lease_until timestamptz,
  UNIQUE (tenant_id, line_id, normalized_phone, generation),
  CHECK ((state = 'leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  FOREIGN KEY (tenant_id, line_id) REFERENCES saas.whatsapp_lines(tenant_id, id)
);
CREATE INDEX whatsapp_batch_poll_idx
  ON saas.whatsapp_batches (available_at, id) WHERE state IN ('pending', 'leased');
CREATE INDEX whatsapp_batch_predecessor_idx
  ON saas.whatsapp_batches (tenant_id, line_id, normalized_phone, generation) WHERE state IN ('pending', 'leased');

ALTER TABLE saas.whatsapp_inbox ADD UNIQUE (tenant_id, line_id, normalized_phone, id);

CREATE TABLE saas.whatsapp_batch_items (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  normalized_phone varchar(15) NOT NULL,
  generation bigint NOT NULL,
  inbox_id uuid PRIMARY KEY,
  FOREIGN KEY (tenant_id, line_id, normalized_phone, generation)
    REFERENCES saas.whatsapp_batches(tenant_id, line_id, normalized_phone, generation),
  FOREIGN KEY (tenant_id, line_id, normalized_phone, inbox_id)
    REFERENCES saas.whatsapp_inbox(tenant_id, line_id, normalized_phone, id)
);
CREATE INDEX whatsapp_batch_items_scope_idx
  ON saas.whatsapp_batch_items (tenant_id, line_id, normalized_phone, generation, inbox_id);

ALTER TABLE saas.whatsapp_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_batches TO nexo_migrator USING (true) WITH CHECK (true);
ALTER TABLE saas.whatsapp_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.whatsapp_batch_items FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.whatsapp_batch_items TO nexo_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION saas.assign_simulated_whatsapp_batch(p_event saas.whatsapp_inbox) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  current_batch saas.whatsapp_batches%ROWTYPE;
  next_generation bigint;
  boundary_time timestamptz;
BEGIN
  -- Serialize creation, not execution, for this exact logical scope.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'saas:wa:batch:' || p_event.tenant_id || ':' || p_event.line_id || ':' || p_event.normalized_phone, 0
  ));
  SELECT * INTO current_batch FROM saas.whatsapp_batches
  WHERE (tenant_id, line_id, normalized_phone) = (p_event.tenant_id, p_event.line_id, p_event.normalized_phone)
  ORDER BY generation DESC LIMIT 1 FOR UPDATE;

  boundary_time := clock_timestamp();
  IF current_batch.state = 'pending' AND current_batch.attempts = 0 AND current_batch.closes_at > boundary_time
    AND NOT EXISTS (
      SELECT FROM saas.whatsapp_batch_items
      WHERE (tenant_id, line_id, normalized_phone, generation) =
        (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, current_batch.generation)
      OFFSET 127 LIMIT 1
    ) THEN
    next_generation := current_batch.generation;
  ELSE
    next_generation := coalesce(current_batch.generation, 0) + 1;
    INSERT INTO saas.whatsapp_batches
      (tenant_id, line_id, normalized_phone, generation, opened_at, closes_at, available_at)
    VALUES (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, next_generation,
      boundary_time, boundary_time + interval '3 seconds', boundary_time + interval '3 seconds');
  END IF;
  INSERT INTO saas.whatsapp_batch_items (tenant_id, line_id, normalized_phone, generation, inbox_id)
  VALUES (p_event.tenant_id, p_event.line_id, p_event.normalized_phone, next_generation, p_event.id);
END;
$$;

-- Preserve events accepted before this migration. Only inserted (not replayed)
-- events create new batch items; the work and durable input commit together.
DO $backfill$
DECLARE
  event_row saas.whatsapp_inbox%ROWTYPE;
BEGIN
  FOR event_row IN SELECT * FROM saas.whatsapp_inbox
    ORDER BY tenant_id, line_id, normalized_phone, received_at, id LOOP
    PERFORM saas.assign_simulated_whatsapp_batch(event_row);
  END LOOP;
END;
$backfill$;

CREATE FUNCTION saas.assign_simulated_whatsapp_batch_trigger() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  PERFORM saas.assign_simulated_whatsapp_batch(NEW);
  RETURN NEW;
END;
$$;
CREATE TRIGGER assign_simulated_whatsapp_batch AFTER INSERT ON saas.whatsapp_inbox
  FOR EACH ROW EXECUTE FUNCTION saas.assign_simulated_whatsapp_batch_trigger();

CREATE FUNCTION saas.claim_simulated_whatsapp_batch(p_hint uuid, p_seconds integer)
RETURNS TABLE (batch_id uuid, token uuid, generation bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  candidate uuid;
  next_token uuid := gen_random_uuid();
BEGIN
  IF p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 120 THEN RAISE check_violation; END IF;
  -- An optional hint narrows lookup only. It carries no tenant, line or authority.
  -- Expired last attempts are retained as failed work; they do not block forever.
  WITH expired AS (
    SELECT id FROM saas.whatsapp_batches
    WHERE state = 'leased' AND attempts = 8 AND lease_until <= clock_timestamp()
    ORDER BY available_at, id LIMIT 32 FOR UPDATE SKIP LOCKED
  )
  UPDATE saas.whatsapp_batches b SET state = 'failed', lease_token = NULL, lease_until = NULL
  FROM expired WHERE b.id = expired.id;

  SELECT b.id INTO candidate FROM saas.whatsapp_batches b
  WHERE (p_hint IS NULL OR b.id = p_hint)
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

CREATE FUNCTION saas.renew_simulated_whatsapp_batch(p_batch uuid, p_token uuid, p_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 120 THEN RAISE check_violation; END IF;
  UPDATE saas.whatsapp_batches SET lease_until = GREATEST(lease_until, clock_timestamp() + make_interval(secs => p_seconds))
  WHERE id = p_batch AND state = 'leased' AND lease_token = p_token AND lease_until > clock_timestamp();
  RETURN FOUND;
END;
$$;

CREATE FUNCTION saas.cancel_simulated_whatsapp_line_batches() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  -- A later reactivation never revives cancelled work. Inbox and history stay intact.
  UPDATE saas.whatsapp_batches SET state = 'cancelled', lease_token = NULL, lease_until = NULL
  WHERE (tenant_id, line_id) = (NEW.tenant_id, NEW.id) AND state IN ('pending', 'leased');
  RETURN NEW;
END;
$$;
CREATE TRIGGER cancel_simulated_whatsapp_line_batches AFTER UPDATE OF enabled ON saas.whatsapp_lines
  FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled) EXECUTE FUNCTION saas.cancel_simulated_whatsapp_line_batches();

GRANT EXECUTE ON FUNCTION saas.claim_simulated_whatsapp_batch(uuid, integer),
  saas.renew_simulated_whatsapp_batch(uuid, uuid, integer) TO nexo_worker;

COMMIT;
