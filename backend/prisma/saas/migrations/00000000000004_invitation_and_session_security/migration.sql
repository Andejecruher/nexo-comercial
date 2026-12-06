BEGIN;

-- Only trusted provisioning can set address-bound proof. No verifier is shipped here.
ALTER TABLE saas.users ADD COLUMN verified_email varchar(320);
ALTER TABLE saas.users ADD CONSTRAINT users_verified_address_matches
  CHECK (verified_email IS NULL OR verified_email = email);
DROP FUNCTION saas.register_invited(bytea,text,bytea,timestamptz,uuid);

CREATE OR REPLACE FUNCTION saas.accept_invitation(p_user uuid, p_session uuid, p_hash bytea, p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  invitation saas.tenant_invitations%ROWTYPE;
  membership uuid;
  quota bigint;
BEGIN
  -- A fresh read after the write barrier is required; do not accept from an older transaction snapshot.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE serialization_failure USING MESSAGE = 'Retry invitation acceptance at read committed';
  END IF;

  -- Fast rejection is not authoritative: every condition is checked again after the barrier.
  IF NOT EXISTS (
    SELECT FROM saas.tenant_invitations i
    JOIN saas.users u ON u.id = p_user AND u.verified_email = i.email_normalized
    WHERE i.token_hash = p_hash AND i.status = 'pending'
      AND i.expires_at > clock_timestamp()
  ) THEN
    RAISE no_data_found USING MESSAGE = 'Invitation not available';
  END IF;

  -- Serialize rare invitation acceptance against native write locks, including direct SQL.
  -- Always acquire in this order; NOWAIT avoids waiting while another writer holds a partial set.
  LOCK TABLE saas.tenants, saas.tenant_memberships, saas.tenant_member_roles, saas.tenant_invitations
    IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  LOCK TABLE saas.users, saas.roles, saas.role_permissions, saas.permissions,
    saas.modules, saas.subscriptions, saas.plan_modules, saas.plan_limits
    IN SHARE MODE NOWAIT;

  -- The session row is independently ordered with logout/rotation.
  PERFORM FROM saas.refresh_sessions s JOIN saas.users u ON u.id = s.user_id
  WHERE s.user_id = p_user AND s.id = p_session AND s.revoked_at IS NULL
    AND s.expires_at > clock_timestamp() AND u.status = 'active' AND u.authz_version = s.authz_version
  FOR SHARE OF s, u NOWAIT;
  IF NOT FOUND THEN RAISE no_data_found USING MESSAGE = 'Invitation not available'; END IF;

  SELECT i.* INTO STRICT invitation FROM saas.tenant_invitations i
    JOIN saas.tenants t ON t.id = i.tenant_id
    JOIN saas.users u ON u.id = p_user AND u.email = i.email_normalized AND u.verified_email = i.email_normalized
    JOIN saas.tenant_memberships inviter ON (inviter.tenant_id, inviter.id) = (i.tenant_id, i.invited_by_member_id)
    JOIN saas.users inviter_user ON inviter_user.id = inviter.user_id
    JOIN saas.roles intended ON (intended.tenant_id, intended.id) = (i.tenant_id, i.role_id)
    CROSS JOIN LATERAL (
      SELECT ARRAY(
        SELECT DISTINCT rp.permission_slug
        FROM saas.tenant_member_roles mr
        JOIN saas.role_permissions rp ON (rp.tenant_id, rp.role_id) = (mr.tenant_id, mr.role_id)
        WHERE mr.tenant_id = inviter.tenant_id AND mr.membership_id = inviter.id
      ) AS assigned
    ) issuer
    WHERE i.token_hash = p_hash AND i.status = 'pending' AND i.expires_at > clock_timestamp()
      AND t.status = 'active' AND inviter.status = 'active' AND inviter_user.status = 'active'
      AND intended.slug IN ('member','admin','owner')
      AND NOT EXISTS (
        SELECT FROM unnest(
          CASE WHEN intended.slug = 'owner' THEN ARRAY['members.invite','members.manage_owners']
               ELSE ARRAY['members.invite'] END
        ) AS required(slug)
        WHERE NOT EXISTS (
          SELECT FROM saas.permissions p
          WHERE p.slug = required.slug AND p.slug = ANY(issuer.assigned)
            AND (p.module_slug IS NULL OR EXISTS (
              SELECT FROM saas.subscriptions s
              JOIN saas.plan_modules pm ON pm.plan_id = s.plan_id AND pm.enabled
              JOIN saas.modules mod ON mod.slug = pm.module_slug
              WHERE s.tenant_id = t.id AND s.status IN ('active','trialing')
                AND s.starts_at <= clock_timestamp() AND (s.ends_at IS NULL OR s.ends_at > clock_timestamp())
                AND mod.slug = p.module_slug AND mod.status = 'active' AND mod.technically_available
            ))
        )
      )
      -- Never delegate permissions beyond the issuer's assignments, even if currently dormant.
      AND NOT EXISTS (
        SELECT FROM saas.role_permissions rp
        WHERE (rp.tenant_id, rp.role_id) = (i.tenant_id, i.role_id)
          AND NOT (rp.permission_slug = ANY(issuer.assigned))
      )
    FOR NO KEY UPDATE OF i NOWAIT
    FOR KEY SHARE OF intended NOWAIT;

  PERFORM FROM saas.tenants t WHERE t.id = invitation.tenant_id FOR NO KEY UPDATE NOWAIT;
  quota := saas.lock_quota(invitation.tenant_id, 'users');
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

-- JWT-bound refresh and cookie-only restore share an atomic update of the stable session row.
DROP FUNCTION saas.rotate_session(bytea,bytea);
CREATE FUNCTION saas.rotate_session(
  p_previous bytea, p_next bytea, p_user uuid DEFAULT NULL, p_session uuid DEFAULT NULL
)
RETURNS TABLE (session_id uuid, user_id uuid, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  UPDATE saas.refresh_sessions AS s SET token_hash = p_next
    FROM saas.users AS u
    WHERE s.token_hash = p_previous AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
      AND u.id = s.user_id AND u.status = 'active' AND s.authz_version = u.authz_version
      AND ((p_user IS NULL AND p_session IS NULL) OR (s.user_id = p_user AND s.id = p_session))
    RETURNING s.id, s.user_id, s.expires_at;
$$;
REVOKE ALL ON FUNCTION saas.rotate_session(bytea,bytea,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saas.rotate_session(bytea,bytea,uuid,uuid) TO nexo_runtime;
DROP FUNCTION saas.revoke_refresh(bytea);

COMMIT;
