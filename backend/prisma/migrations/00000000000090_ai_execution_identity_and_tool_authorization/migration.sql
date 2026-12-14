-- Preserve unclassified phone-only windows as history. A new worker only
-- consumes the v1 namespace; old inbox rows can be admitted individually.
ALTER TABLE batch_windows ALTER COLUMN phone TYPE varchar(128);
ALTER TABLE batch_window_claims ALTER COLUMN phone TYPE varchar(128);
ALTER TABLE inbox_events ADD COLUMN batch_key varchar(128);
ALTER TABLE inbox_events ADD CONSTRAINT inbox_scoped_batch_membership CHECK (
  batch_key IS NULL OR (message_id IS NOT NULL AND communication_line_id IS NOT NULL
    AND batch_generation IS NOT NULL AND batch_generation > 0 AND batch_key LIKE 'v1:%')
);
CREATE INDEX inbox_events_batch_key_batch_generation_status_idx
  ON inbox_events(batch_key, batch_generation, status);

CREATE FUNCTION check_inbox_batch_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.batch_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN communication_lines l ON l.id = c.communication_line_id
    WHERE m.id = NEW.message_id AND m.direction = 'inbound' AND m.external_message_id = NEW.wamid
      AND m.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
      AND c.conversation_tenant_id IS NOT DISTINCT FROM NEW.tenant_id
      AND l.communication_line_tenant_id IS NOT DISTINCT FROM NEW.tenant_id
      AND l.id = NEW.communication_line_id
      AND NEW.batch_key = 'v1:' || COALESCE(NEW.tenant_id::text, 'historical') || ':' || l.id || ':' || c.id
  ) THEN
    RAISE EXCEPTION 'Inbox batch binding is invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbox_batch_binding BEFORE INSERT OR UPDATE OF batch_key, message_id,
  tenant_id, communication_line_id, wamid ON inbox_events
  FOR EACH ROW EXECUTE FUNCTION check_inbox_batch_binding();

ALTER TABLE ai_runs
  ADD COLUMN principal_kind varchar(32),
  ADD COLUMN source_message_id uuid REFERENCES messages(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD COLUMN configuration_digest char(64),
  ADD COLUMN policy_identity varchar(64),
  ADD COLUMN deadline timestamptz,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN attempt_token uuid,
  ADD COLUMN stop_reason varchar(40),
  ADD COLUMN max_tool_calls integer,
  ADD CONSTRAINT ai_runs_execution_coherent CHECK (
    (principal_kind IS NULL AND source_message_id IS NULL AND configuration_digest IS NULL
      AND policy_identity IS NULL AND deadline IS NULL AND lease_until IS NULL
      AND attempt_token IS NULL AND stop_reason IS NULL AND max_tool_calls IS NULL)
    OR (principal_kind IS NOT NULL AND principal_kind = 'historical_compat'
      AND source_message_id IS NOT NULL AND configuration_digest IS NOT NULL
      AND configuration_digest ~ '^[0-9a-f]{64}$' AND policy_identity IS NOT NULL
      AND deadline IS NOT NULL AND lease_until IS NOT NULL AND lease_until <= deadline
      AND deadline > created_at AND attempt_token IS NOT NULL AND max_tool_calls IS NOT NULL
      AND max_tool_calls >= 0 AND tool_calls_count BETWEEN 0 AND max_tool_calls
      AND steps BETWEEN 0 AND max_steps)
  );
CREATE UNIQUE INDEX ai_runs_source_message_id_key ON ai_runs(source_message_id);

CREATE FUNCTION check_ai_execution_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW.principal_kind, NEW.source_message_id, NEW.conversation_id,
      NEW.citizen_id, NEW.communication_line_id, NEW.agent_id, NEW.topic_id, NEW.prompt_id,
      NEW.provider, NEW.model, NEW.configuration_digest, NEW.policy_identity, NEW.deadline,
      NEW.max_steps, NEW.max_tool_calls, NEW.correlation_id, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.principal_kind, OLD.source_message_id, OLD.conversation_id,
      OLD.citizen_id, OLD.communication_line_id, OLD.agent_id, OLD.topic_id, OLD.prompt_id,
      OLD.provider, OLD.model, OLD.configuration_digest, OLD.policy_identity, OLD.deadline,
      OLD.max_steps, OLD.max_tool_calls, OLD.correlation_id, OLD.created_at)
    AND (OLD.principal_kind IS NOT NULL OR NEW.principal_kind IS NOT NULL) THEN
    RAISE EXCEPTION 'AI execution identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.principal_kind IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN communication_lines l ON l.id = c.communication_line_id
    JOIN ai_agents a ON a.id = COALESCE(l.agent_id, l.ai_agent_id)
    JOIN ai_agent_topics at ON at.agent_id = a.id AND at.topic_id = NEW.topic_id
    JOIN ai_topics t ON t.id = at.topic_id
    JOIN ai_prompts p ON p.id = NEW.prompt_id
    WHERE m.id = NEW.source_message_id AND m.direction = 'inbound' AND m.tenant_id IS NULL
      AND c.id = NEW.conversation_id AND c.citizen_id = NEW.citizen_id
      AND c.conversation_tenant_id IS NULL AND l.id = NEW.communication_line_id
      AND l.communication_line_tenant_id IS NULL AND a.id = NEW.agent_id AND a.owner_scope = 'platform_historical'
      AND (at.prompt_id = p.id OR t.system_prompt_id = p.id)
    FOR SHARE OF m, c, l, a, at, t, p
  ) THEN
    RAISE EXCEPTION 'AI execution resource binding is invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_execution_binding BEFORE INSERT OR UPDATE ON ai_runs
  FOR EACH ROW EXECUTE FUNCTION check_ai_execution_binding();

CREATE FUNCTION check_ai_source_message_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.conversation_id, NEW.direction) IS DISTINCT FROM ROW(OLD.conversation_id, OLD.direction)
    AND EXISTS (SELECT 1 FROM ai_runs WHERE source_message_id = OLD.id) THEN
    RAISE EXCEPTION 'AI source message binding is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_source_message_identity BEFORE UPDATE OF conversation_id, direction ON messages
  FOR EACH ROW EXECUTE FUNCTION check_ai_source_message_identity();

ALTER TABLE ai_tool_calls
  ADD COLUMN invocation_ordinal integer,
  ADD COLUMN attempt_token uuid,
  ADD COLUMN request_hash char(64),
  ADD COLUMN decision_reason varchar(40),
  ADD CONSTRAINT ai_tool_calls_invocation_coherent CHECK (
    (invocation_ordinal IS NULL AND attempt_token IS NULL AND request_hash IS NULL AND decision_reason IS NULL)
    OR (invocation_ordinal IS NOT NULL AND invocation_ordinal > 0 AND attempt_token IS NOT NULL
      AND request_hash IS NOT NULL AND request_hash ~ '^[0-9a-f]{64}$'
      AND (status <> 'blocked' OR decision_reason IS NOT NULL))
  );
CREATE UNIQUE INDEX ai_tool_calls_run_id_invocation_ordinal_key
  ON ai_tool_calls(run_id, invocation_ordinal);

CREATE FUNCTION check_ai_tool_invocation_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.invocation_ordinal IS NOT NULL OR NEW.invocation_ordinal IS NOT NULL)
    AND ROW(OLD.run_id, OLD.tool_id, OLD.tool_name, OLD.invocation_ordinal, OLD.attempt_token, OLD.request_hash)
    IS DISTINCT FROM
        ROW(NEW.run_id, NEW.tool_id, NEW.tool_name, NEW.invocation_ordinal, NEW.attempt_token, NEW.request_hash) THEN
    RAISE EXCEPTION 'AI invocation identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.invocation_ordinal IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ai_runs r
    JOIN ai_topic_tools b ON b.topic_id = r.topic_id AND b.tool_id = NEW.tool_id
    JOIN ai_tools t ON t.id = b.tool_id
    WHERE r.id = NEW.run_id AND r.principal_kind IS NOT NULL AND r.attempt_token = NEW.attempt_token
      AND NEW.invocation_ordinal <= r.max_tool_calls AND r.lease_until > clock_timestamp()
      AND r.deadline > clock_timestamp() AND r.stop_reason IS NULL AND r.status = 'running'
      AND b.is_active AND t.is_active AND t.name = NEW.tool_name
  ) THEN
    RAISE EXCEPTION 'AI tool invocation is not bound to a live execution' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_tool_invocation_binding BEFORE INSERT OR UPDATE ON ai_tool_calls
  FOR EACH ROW EXECUTE FUNCTION check_ai_tool_invocation_binding();
