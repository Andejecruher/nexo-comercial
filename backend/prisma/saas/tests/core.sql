-- Disposable database only. This fixture runs as the schema owner, never as runtime.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO saas.users (id, email, password_hash) VALUES
  ('10000000-0000-4000-8000-000000000001', 'platform@example.test', saas.crypt('disposable-platform', saas.gen_salt('bf'))),
  ('10000000-0000-4000-8000-000000000002', 'owner-a@example.test', saas.crypt('disposable-owner-a', saas.gen_salt('bf'))),
  ('10000000-0000-4000-8000-000000000003', 'owner-b@example.test', saas.crypt('disposable-owner-b', saas.gen_salt('bf')));
INSERT INTO saas.platform_admins (user_id) VALUES ('10000000-0000-4000-8000-000000000001');

DO $test$
DECLARE
  company uuid;
  owner_membership uuid;
BEGIN
  BEGIN
    PERFORM saas.provision_tenant('10000000-0000-4000-8000-000000000002',
      'forbidden-company', 'Forbidden', '10000000-0000-4000-8000-000000000002', 'starter', gen_random_uuid());
    RAISE EXCEPTION 'Non-platform user provisioned a tenant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM saas.provision_tenant('10000000-0000-4000-8000-000000000001',
      'invalid-plan', 'Invalid Plan', '10000000-0000-4000-8000-000000000002', 'nonexistent', gen_random_uuid());
    RAISE EXCEPTION 'Invalid plan provisioned a tenant';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  company := saas.provision_tenant('10000000-0000-4000-8000-000000000001',
    'company-a', 'Company A', '10000000-0000-4000-8000-000000000002', 'starter', gen_random_uuid());

  SELECT id INTO STRICT owner_membership FROM saas.tenant_memberships WHERE tenant_id = company;
  ASSERT (SELECT status = 'active' FROM saas.tenants WHERE id = company), 'Company was not activated';
  ASSERT EXISTS (SELECT FROM saas.tenant_settings WHERE tenant_id = company), 'Missing settings';
  ASSERT EXISTS (SELECT FROM saas.tenant_branding WHERE tenant_id = company), 'Missing branding';
  ASSERT EXISTS (SELECT FROM saas.subscriptions WHERE tenant_id = company AND status = 'active'), 'Missing subscription';
  ASSERT EXISTS (SELECT FROM saas.tenant_member_roles mr JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
    WHERE mr.tenant_id = company AND mr.membership_id = owner_membership AND r.slug = 'owner'), 'Missing owner role';
  ASSERT EXISTS (SELECT FROM saas.platform_audit_events p JOIN saas.tenant_audit_events t USING (correlation_id)
    WHERE p.tenant_id = company AND t.tenant_id = company), 'Missing correlated audit records';
  ASSERT NOT EXISTS (SELECT FROM saas.tenants WHERE slug IN ('invalid-plan', 'forbidden-company')), 'Failed company provision left data';

  BEGIN
    UPDATE saas.tenant_memberships SET status = 'revoked' WHERE tenant_id = company;
    RAISE EXCEPTION 'Last owner was revoked';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    DELETE FROM saas.tenant_member_roles WHERE tenant_id = company AND membership_id = owner_membership;
    RAISE EXCEPTION 'Last owner role was removed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  ASSERT (SELECT status = 'active' FROM saas.tenant_memberships WHERE id = owner_membership), 'Owner was not preserved';
  ASSERT (SELECT NOT technically_available FROM saas.modules WHERE slug = 'whatsapp'), 'Unvalidated WhatsApp was enabled';
END;
$test$;
ROLLBACK;
