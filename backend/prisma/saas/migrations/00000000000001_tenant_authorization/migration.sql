BEGIN;

CREATE FUNCTION saas.open_session(p_email text, p_password text, p_hash bytea, p_expires_at timestamptz)
RETURNS TABLE (session_id uuid, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  identity saas.users%ROWTYPE;
  verifier text;
BEGIN
  IF octet_length(p_password) NOT BETWEEN 1 AND 72 OR p_expires_at <= now()
     OR p_expires_at > now() + interval '30 days' THEN
    RETURN;
  END IF;
  SELECT u.* INTO identity FROM saas.users u WHERE u.email = p_email AND u.status = 'active';
  -- Do the same bcrypt work for unknown or disabled identities.
  verifier := coalesce(identity.password_hash, '$2a$12$abcdefghijklmnopqrstuu');
  IF saas.crypt(p_password, verifier) IS DISTINCT FROM verifier OR identity.id IS NULL THEN RETURN; END IF;
  RETURN QUERY INSERT INTO saas.refresh_sessions AS s (user_id, token_hash, authz_version, expires_at)
    VALUES (identity.id, p_hash, identity.authz_version, p_expires_at) RETURNING s.id, s.user_id;
END;
$$;

CREATE FUNCTION saas.rotate_session(p_previous bytea, p_next bytea)
RETURNS TABLE (session_id uuid, user_id uuid, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  UPDATE saas.refresh_sessions AS s SET token_hash = p_next
    FROM saas.users AS u
    WHERE s.token_hash = p_previous AND s.revoked_at IS NULL AND s.expires_at > now()
      AND u.id = s.user_id AND u.status = 'active' AND s.authz_version = u.authz_version
    RETURNING s.id, s.user_id, s.expires_at;
$$;

CREATE FUNCTION saas.active_session(p_user uuid, p_session uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM saas.refresh_sessions s JOIN saas.users u ON u.id = s.user_id
    WHERE s.id = p_session AND s.user_id = p_user AND s.expires_at > statement_timestamp()
      AND s.revoked_at IS NULL AND u.status = 'active' AND s.authz_version = u.authz_version
  );
$$;

CREATE FUNCTION saas.close_session(p_user uuid, p_session uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  UPDATE saas.refresh_sessions SET revoked_at = now()
    WHERE id = p_session AND user_id = p_user AND revoked_at IS NULL;
$$;

CREATE FUNCTION saas.revoke_refresh(p_token_hash bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  UPDATE saas.refresh_sessions SET revoked_at = now()
    WHERE token_hash = p_token_hash AND revoked_at IS NULL;
$$;

CREATE FUNCTION saas.list_tenants(p_user uuid, p_session uuid)
RETURNS TABLE (id uuid, slug text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT t.id, t.slug::text, t.legal_name::text
    FROM saas.tenant_memberships m JOIN saas.tenants t ON t.id = m.tenant_id
    WHERE m.user_id = p_user AND m.status = 'active' AND t.status = 'active'
      AND saas.active_session(p_user, p_session) ORDER BY t.slug;
$$;

CREATE FUNCTION saas.resolve_membership(p_user uuid, p_session uuid, p_tenant uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.id FROM saas.tenant_memberships m
    JOIN saas.tenants t ON t.id = m.tenant_id
    JOIN saas.refresh_sessions s ON s.user_id = m.user_id AND s.id = p_session
    JOIN saas.users u ON u.id = s.user_id
    WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'active' AND t.status = 'active'
      AND u.status = 'active' AND u.authz_version = s.authz_version
      AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp();
$$;

CREATE FUNCTION saas.context_uuid(p_setting text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  value text := current_setting(p_setting, true);
BEGIN
  IF value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN value::uuid;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION saas.current_actor()
RETURNS TABLE (tenant_id uuid, membership_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.tenant_id, m.id, m.user_id
  FROM saas.tenant_memberships m JOIN saas.tenants t ON t.id = m.tenant_id
  WHERE m.tenant_id = saas.context_uuid('nexo.tenant_id')
    AND m.id = saas.context_uuid('nexo.membership_id')
    AND m.user_id = saas.context_uuid('nexo.user_id')
    AND m.status = 'active' AND t.status = 'active'
    AND saas.active_session(m.user_id, saas.context_uuid('nexo.session_id'));
$$;

CREATE FUNCTION saas.entitlements(p_tenant uuid)
RETURNS TABLE (slug text, contracted boolean, available boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.slug::text, COALESCE(pm.enabled, false), m.technically_available AND m.status = 'active'
  FROM saas.modules m
  LEFT JOIN saas.subscriptions s ON s.tenant_id = p_tenant AND s.status IN ('trialing', 'active')
    AND s.starts_at <= statement_timestamp() AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp())
  LEFT JOIN saas.plan_modules pm ON pm.plan_id = s.plan_id AND pm.module_slug = m.slug
  WHERE EXISTS (SELECT FROM saas.current_actor() a WHERE a.tenant_id = p_tenant)
  ORDER BY m.slug;
$$;

CREATE FUNCTION saas.authorized(p_tenant uuid, p_permission text DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM saas.current_actor() a WHERE a.tenant_id = p_tenant AND (
      p_permission IS NULL OR EXISTS (
        SELECT FROM saas.tenant_member_roles mr
        JOIN saas.role_permissions rp ON (rp.tenant_id, rp.role_id) = (mr.tenant_id, mr.role_id)
        JOIN saas.permissions p ON p.slug = rp.permission_slug
        WHERE mr.tenant_id = a.tenant_id AND mr.membership_id = a.membership_id AND p.slug = p_permission
          AND (p.module_slug IS NULL OR EXISTS (
            SELECT FROM saas.entitlements(a.tenant_id) e WHERE e.slug = p.module_slug AND e.contracted AND e.available
          ))
      )
    )
  );
$$;

CREATE FUNCTION saas.effective_permissions(p_tenant uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT p.slug::text FROM saas.permissions p WHERE saas.authorized(p_tenant, p.slug) ORDER BY p.slug;
$$;

CREATE FUNCTION saas.record_tenant_event(p_tenant uuid, p_action text, p_target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  INSERT INTO saas.tenant_audit_events (tenant_id, actor_member_id, actor_user_id, action, target_id, correlation_id)
    SELECT a.tenant_id, a.membership_id, a.user_id, p_action, p_target, saas.context_uuid('nexo.request_id')
    FROM saas.current_actor() a WHERE a.tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE insufficient_privilege USING MESSAGE = 'Tenant context required'; END IF;
END;
$$;

CREATE FUNCTION saas.lock_quota(p_tenant uuid, p_key text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  quota bigint;
BEGIN
  -- An actual update orders competing quota writers at every isolation level.
  UPDATE saas.tenants SET ownership_revision = ownership_revision + 1 WHERE id = p_tenant;
  SELECT l.value INTO STRICT quota FROM saas.subscriptions s JOIN saas.plan_limits l ON l.plan_id = s.plan_id
    WHERE s.tenant_id = p_tenant AND s.status IN ('active', 'trialing') AND l.limit_key = p_key
      AND s.starts_at <= statement_timestamp() AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp());
  RETURN quota;
EXCEPTION WHEN no_data_found THEN
  RAISE check_violation USING MESSAGE = 'No applicable quota';
END;
$$;

CREATE FUNCTION saas.invite_member(p_tenant uuid, p_email text, p_role text, p_hash bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  actor uuid;
  selected_role uuid;
  invitation uuid;
BEGIN
  IF NOT saas.authorized(p_tenant, 'members.invite') OR p_role NOT IN ('member','admin','owner')
     OR (p_role = 'owner' AND NOT saas.authorized(p_tenant, 'members.manage_owners')) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Invitation not permitted';
  END IF;
  SELECT membership_id INTO STRICT actor FROM saas.current_actor();
  SELECT id INTO STRICT selected_role FROM saas.roles WHERE tenant_id = p_tenant AND slug = p_role;
  UPDATE saas.tenant_invitations SET status = 'expired', updated_at = now()
    WHERE tenant_id = p_tenant AND email_normalized = p_email AND status = 'pending' AND expires_at <= now();
  INSERT INTO saas.tenant_invitations (tenant_id, email_normalized, token_hash, invited_by_member_id, role_id, expires_at)
    VALUES (p_tenant, p_email, p_hash, actor, selected_role, now() + interval '48 hours') RETURNING id INTO invitation;
  PERFORM saas.record_tenant_event(p_tenant, 'membership.invite', invitation);
  RETURN invitation;
END;
$$;

CREATE FUNCTION saas.accept_invitation(p_user uuid, p_session uuid, p_hash bytea, p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  invitation saas.tenant_invitations%ROWTYPE;
  membership uuid;
  quota bigint;
BEGIN
  IF NOT saas.active_session(p_user, p_session) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Session required';
  END IF;
  SELECT i.* INTO STRICT invitation FROM saas.tenant_invitations i
    JOIN saas.tenants t ON t.id = i.tenant_id JOIN saas.users u ON u.id = p_user AND u.email = i.email_normalized
    JOIN saas.tenant_memberships inviter ON (inviter.tenant_id, inviter.id) = (i.tenant_id, i.invited_by_member_id)
    JOIN saas.users inviter_user ON inviter_user.id = inviter.user_id
    JOIN saas.roles intended ON (intended.tenant_id, intended.id) = (i.tenant_id, i.role_id)
    WHERE i.token_hash = p_hash AND i.status = 'pending' AND i.expires_at > now() AND t.status = 'active'
      AND inviter.status = 'active' AND inviter_user.status = 'active'
      AND EXISTS (
        SELECT FROM saas.tenant_member_roles mr
        JOIN saas.role_permissions rp ON (rp.tenant_id, rp.role_id) = (mr.tenant_id, mr.role_id)
        WHERE mr.tenant_id = inviter.tenant_id AND mr.membership_id = inviter.id
          AND rp.permission_slug = CASE WHEN intended.slug = 'owner' THEN 'members.manage_owners' ELSE 'members.invite' END
      )
    FOR UPDATE OF i;
  quota := saas.lock_quota(invitation.tenant_id, 'users');
  IF NOT EXISTS (SELECT FROM saas.tenants WHERE id = invitation.tenant_id AND status = 'active')
     OR NOT saas.active_session(p_user, p_session) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Invitation not available';
  END IF;
  IF EXISTS (SELECT FROM saas.tenant_memberships WHERE tenant_id = invitation.tenant_id AND user_id = p_user) THEN
    RAISE unique_violation USING MESSAGE = 'Existing membership requires explicit management';
  END IF;
  IF (SELECT count(*) FROM saas.tenant_memberships WHERE tenant_id = invitation.tenant_id AND status = 'active') >= quota THEN
    RAISE check_violation USING MESSAGE = 'User quota exceeded';
  END IF;
  INSERT INTO saas.tenant_memberships (tenant_id, user_id) VALUES (invitation.tenant_id, p_user) RETURNING id INTO membership;
  INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
    VALUES (invitation.tenant_id, membership, invitation.role_id);
  UPDATE saas.tenant_invitations SET status = 'accepted', accepted_at = now(), updated_at = now(), accepted_by_user_id = p_user
    WHERE id = invitation.id;
  INSERT INTO saas.tenant_audit_events (tenant_id, actor_member_id, actor_user_id, action, target_id, correlation_id)
    VALUES (invitation.tenant_id, membership, p_user, 'membership.accept', invitation.id, p_request);
  RETURN invitation.tenant_id;
END;
$$;

CREATE FUNCTION saas.change_membership(p_tenant uuid, p_member uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  target saas.tenant_memberships%ROWTYPE;
  quota bigint;
BEGIN
  IF NOT saas.authorized(p_tenant, 'members.manage') OR p_status NOT IN ('active','suspended','revoked') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Membership change not permitted';
  END IF;
  quota := saas.lock_quota(p_tenant, 'users');
  IF NOT saas.authorized(p_tenant, 'members.manage') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Membership change not permitted';
  END IF;
  SELECT m.* INTO target FROM saas.tenant_memberships m WHERE m.tenant_id = p_tenant AND m.id = p_member FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (
    SELECT FROM saas.tenant_member_roles mr JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
    WHERE mr.tenant_id = p_tenant AND mr.membership_id = p_member AND r.slug = 'owner'
  ) AND NOT saas.authorized(p_tenant, 'members.manage_owners') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Owner administration not permitted';
  END IF;
  IF target.status = p_status THEN RETURN true; END IF;
  IF p_status = 'active' AND
    (SELECT count(*) FROM saas.tenant_memberships WHERE tenant_id = p_tenant AND status = 'active') >= quota THEN
    RAISE check_violation USING MESSAGE = 'User quota exceeded';
  END IF;
  PERFORM saas.record_tenant_event(p_tenant, 'membership.' || p_status, p_member);
  UPDATE saas.tenant_memberships SET status = p_status, revoked_at = CASE WHEN p_status = 'revoked' THEN now() END,
    authz_version = authz_version + 1, updated_at = now() WHERE id = p_member;
  RETURN true;
END;
$$;

CREATE FUNCTION saas.register_invited(p_invite bytea, p_password text, p_session_hash bytea, p_expires_at timestamptz, p_request uuid)
RETURNS TABLE (session_id uuid, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  invite_email text;
  identity uuid;
  session uuid;
BEGIN
  IF char_length(p_password) < 12 OR octet_length(p_password) > 72
     OR p_expires_at <= now() OR p_expires_at > now() + interval '30 days' THEN
    RAISE check_violation USING MESSAGE = 'Invalid registration';
  END IF;
  SELECT i.email_normalized INTO STRICT invite_email FROM saas.tenant_invitations i
    WHERE i.token_hash = p_invite AND i.status = 'pending' AND i.expires_at > now() FOR UPDATE;
  INSERT INTO saas.users (email, password_hash)
    VALUES (invite_email, saas.crypt(p_password, saas.gen_salt('bf', 12))) RETURNING id INTO identity;
  INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    VALUES (identity, p_session_hash, 1, p_expires_at) RETURNING id INTO session;
  PERFORM saas.accept_invitation(identity, session, p_invite, p_request);
  RETURN QUERY SELECT session, identity;
END;
$$;

CREATE FUNCTION saas.change_member_role(p_tenant uuid, p_member uuid, p_role uuid, p_grant boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  role_slug text;
BEGIN
  IF NOT saas.authorized(p_tenant, 'members.manage') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Role change not permitted';
  END IF;
  UPDATE saas.tenants SET ownership_revision = ownership_revision + 1 WHERE id = p_tenant;
  IF NOT saas.authorized(p_tenant, 'members.manage') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Role change not permitted';
  END IF;
  SELECT slug INTO role_slug FROM saas.roles WHERE tenant_id = p_tenant AND id = p_role;
  IF role_slug IS NULL OR NOT EXISTS (
    SELECT FROM saas.tenant_memberships WHERE tenant_id = p_tenant AND id = p_member AND status = 'active'
  ) THEN RETURN false; END IF;
  IF (role_slug = 'owner' OR EXISTS (
    SELECT FROM saas.tenant_member_roles mr JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
    WHERE mr.tenant_id = p_tenant AND mr.membership_id = p_member AND r.slug = 'owner'
  )) AND NOT saas.authorized(p_tenant, 'members.manage_owners') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Owner administration not permitted';
  END IF;
  IF p_grant THEN
    INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
      VALUES (p_tenant, p_member, p_role) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM saas.tenant_member_roles WHERE tenant_id = p_tenant AND membership_id = p_member AND role_id = p_role;
  END IF;
  IF FOUND THEN
    UPDATE saas.tenant_memberships SET authz_version = authz_version + 1, updated_at = now() WHERE id = p_member;
    PERFORM saas.record_tenant_event(p_tenant, CASE WHEN p_grant THEN 'membership.role_grant' ELSE 'membership.role_revoke' END, p_member);
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION saas.tenant_members(p_tenant uuid)
RETURNS TABLE (id uuid, email text, status text, roles text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT m.id,u.email::text,m.status::text,ARRAY(
    SELECT r.slug::text FROM saas.tenant_member_roles mr JOIN saas.roles r ON (r.tenant_id,r.id) = (mr.tenant_id,mr.role_id)
    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id ORDER BY r.slug
  )
  FROM saas.tenant_memberships m JOIN saas.users u ON u.id = m.user_id
  WHERE m.tenant_id = p_tenant AND saas.authorized(p_tenant,'members.read') ORDER BY m.id;
$$;

CREATE FUNCTION saas.update_settings(p_tenant uuid, p_version bigint, p_timezone text, p_locale text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  result bigint;
BEGIN
  IF NOT saas.authorized(p_tenant, 'settings.write') THEN
    RAISE insufficient_privilege USING MESSAGE = 'Settings change not permitted';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_timezone_names WHERE name = p_timezone)
    OR p_locale !~ '^[a-z]{2,3}(-[A-Z]{2})?$' THEN
    RAISE check_violation USING MESSAGE = 'Invalid company settings';
  END IF;
  UPDATE saas.tenant_settings SET timezone = p_timezone, locale = p_locale, version = version + 1, updated_at = now()
    WHERE tenant_id = p_tenant AND version = p_version RETURNING version INTO result;
  IF FOUND THEN PERFORM saas.record_tenant_event(p_tenant, 'settings.update', p_tenant); END IF;
  RETURN result;
END;
$$;

GRANT USAGE ON SCHEMA saas TO nexo_runtime;
GRANT EXECUTE ON FUNCTION saas.open_session(text,text,bytea,timestamptz), saas.rotate_session(bytea,bytea),
  saas.active_session(uuid,uuid), saas.close_session(uuid,uuid), saas.revoke_refresh(bytea), saas.list_tenants(uuid,uuid),
  saas.resolve_membership(uuid,uuid,uuid), saas.authorized(uuid,text), saas.effective_permissions(uuid),
  saas.entitlements(uuid), saas.invite_member(uuid,text,text,bytea), saas.accept_invitation(uuid,uuid,bytea,uuid),
  saas.change_membership(uuid,uuid,text), saas.change_member_role(uuid,uuid,uuid,boolean),
  saas.register_invited(bytea,text,bytea,timestamptz,uuid), saas.tenant_members(uuid),
  saas.update_settings(uuid,bigint,text,text) TO nexo_runtime;

GRANT SELECT ON saas.tenants, saas.tenant_settings, saas.roles, saas.subscriptions, saas.tenant_audit_events TO nexo_runtime;
CREATE POLICY runtime_read ON saas.tenants FOR SELECT TO nexo_runtime USING (saas.authorized(id));
CREATE POLICY runtime_read ON saas.tenant_settings FOR SELECT TO nexo_runtime USING (saas.authorized(tenant_id,'settings.read'));
CREATE POLICY runtime_read ON saas.roles FOR SELECT TO nexo_runtime USING (saas.authorized(tenant_id,'members.read'));
CREATE POLICY runtime_read ON saas.subscriptions FOR SELECT TO nexo_runtime USING (saas.authorized(tenant_id));
CREATE POLICY runtime_read ON saas.tenant_audit_events FOR SELECT TO nexo_runtime USING (saas.authorized(tenant_id,'audit.read'));

COMMIT;
