-- Disposable fixture DB. Run via a real nexo_runtime LOGIN; do not SET ROLE.
\set ON_ERROR_STOP on
DO $test$
BEGIN
  ASSERT current_user = 'nexo_runtime', 'Test did not use the runtime credential';
  ASSERT NOT EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb));
  ASSERT NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER'), 'Runtime inherited the owner';
  ASSERT NOT has_schema_privilege(current_user, 'saas', 'CREATE'), 'Runtime can create schema objects';
  ASSERT NOT has_table_privilege(current_user, 'saas.tenants', 'TRUNCATE'), 'Runtime can truncate a protected table';
  ASSERT NOT has_table_privilege(current_user, 'saas.users', 'SELECT'), 'Runtime can read global identities directly';
  ASSERT NOT has_column_privilege(current_user, 'saas.users', 'verified_email', 'UPDATE'),
    'Runtime can mark addresses as verified';
  ASSERT to_regprocedure('saas.register_invited(bytea,text,bytea,timestamptz,uuid)') IS NULL,
    'An invitation can still enroll a global identity';
  ASSERT NOT has_function_privilege(current_user, 'saas.provision_tenant(uuid,text,text,uuid,text,uuid)', 'EXECUTE'),
    'Runtime can provision companies';
  ASSERT (SELECT count(*) FROM saas.tenants) = 0, 'No-context query exposed tenants';
END;
$test$;

DO $test$
DECLARE
  shared_user uuid;
  shared_session uuid;
  company_a uuid;
  company_b uuid;
  membership uuid;
  restricted_user uuid;
  restricted_session uuid;
BEGIN
  SELECT session_id, user_id INTO STRICT shared_session, shared_user FROM saas.open_session(
    'shared@example.test', 'nexo-local-fixture-only', decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), now() + interval '1 day');
  ASSERT NOT EXISTS (SELECT FROM saas.open_session(
    'shared@example.test', 'incorrect', decode(repeat('ee',32),'hex'), now() + interval '1 day')), 'Invalid login opened a session';
  ASSERT (SELECT count(*) FROM saas.list_tenants(shared_user, shared_session)) = 2, 'Global session cannot see both memberships';
  SELECT id INTO STRICT company_a FROM saas.list_tenants(shared_user, shared_session) WHERE slug = 'company-a';
  SELECT id INTO STRICT company_b FROM saas.list_tenants(shared_user, shared_session) WHERE slug = 'company-b';

  membership := saas.resolve_membership(shared_user, shared_session, company_a);
  PERFORM set_config('nexo.tenant_id', company_a::text, true), set_config('nexo.user_id', shared_user::text, true),
    set_config('nexo.membership_id', membership::text, true), set_config('nexo.session_id', shared_session::text, true);
  ASSERT (SELECT count(*) FROM saas.tenants) = 1, 'Tenant RLS allowed cross-tenant reads';
  ASSERT NOT EXISTS (SELECT FROM saas.tenants WHERE id = company_b), 'Company B visible from A';
  ASSERT (SELECT contracted AND NOT available FROM saas.entitlements(company_a) WHERE slug = 'whatsapp'),
    'Contracted but unavailable module was enabled';
  ASSERT (SELECT NOT contracted FROM saas.entitlements(company_a) WHERE slug = 'ai_agents'), 'Uncontracted module was enabled';
  ASSERT NOT saas.authorized(company_a, 'members.manage_owners'), 'Admin escalated to owner management';

  SELECT session_id, user_id INTO STRICT restricted_session, restricted_user FROM saas.open_session(
    'restricted@example.test', 'nexo-local-fixture-only', decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), now() + interval '1 day');
  ASSERT saas.resolve_membership(restricted_user, restricted_session, company_b) IS NULL, 'Membership crossed tenants';
  ASSERT saas.resolve_membership(shared_user, restricted_session, company_a) IS NULL, 'Session was not bound to identity';
  PERFORM set_config('nexo.user_id', restricted_user::text, true), set_config('nexo.session_id', restricted_session::text, true);
  ASSERT NOT EXISTS (SELECT FROM saas.tenants), 'Mismatched session/membership opened tenant access';

  PERFORM set_config('nexo.membership_id', saas.resolve_membership(restricted_user, restricted_session, company_a)::text, true);
  ASSERT NOT saas.authorized(company_a, 'members.invite'), 'Restricted member can invite';
  PERFORM saas.close_session(restricted_user, restricted_session);
  ASSERT NOT EXISTS (SELECT FROM saas.tenants), 'Revoked session retained visibility';
END;
$test$;

DO $test$
BEGIN
  ASSERT (SELECT count(*) FROM saas.tenants) = 0, 'Connection leaked previous transaction context';
END;
$test$;
