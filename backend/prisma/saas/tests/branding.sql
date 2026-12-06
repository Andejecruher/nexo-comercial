-- Run with nexo_runtime LOGIN after seed-dev.sql.
\set ON_ERROR_STOP on
BEGIN;
DO $test$
DECLARE
  actor uuid;
  session uuid;
  company_a uuid;
  membership uuid;
BEGIN
  ASSERT (SELECT app_name FROM saas.public_branding('company-a')) = 'Company A', 'Wrong public name';
  ASSERT (SELECT app_name FROM saas.public_branding('company-b')) = 'Company B', 'Wrong second public name';
  ASSERT NOT (SELECT hide_nexo_brand FROM saas.public_branding('company-a')), 'Starter hides platform brand';
  ASSERT NOT EXISTS (SELECT FROM saas.public_branding('unknown')), 'Unknown slug is public';
  SELECT session_id, user_id INTO STRICT session, actor FROM saas.open_session(
    'owner-a@example.test', 'nexo-local-fixture-only', decode(repeat('68',32),'hex'), now() + interval '1 day');
  SELECT id INTO STRICT company_a FROM saas.list_tenants(actor, session) WHERE slug = 'company-a';
  membership := saas.resolve_membership(actor, session, company_a);
  PERFORM set_config('nexo.tenant_id', company_a::text, true), set_config('nexo.user_id', actor::text, true),
    set_config('nexo.membership_id', membership::text, true), set_config('nexo.session_id', session::text, true),
    set_config('nexo.request_id', gen_random_uuid()::text, true);

  BEGIN
    PERFORM saas.update_branding(company_a, 1, 'Company A', 'A', '#111111', '#222222', '#333333', 'system',
      'light', NULL, NULL, NULL, true, false, true);
    RAISE EXCEPTION 'Starter can hide platform brand';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT saas.update_branding(company_a, 1, 'Company A2', 'A', '#111111', '#222222', '#333333', 'system',
    'light', 'Support', 'support@example.test', 'https://example.test/', false, false, true) = 2;
  ASSERT (SELECT support_email IS NULL FROM saas.public_branding('company-a')), 'Private support leaked';
  ASSERT saas.update_branding(company_a, 1, 'Stale', 'A', '#111111', '#222222', '#333333', 'system',
    'light', NULL, NULL, NULL, false, false, false) IS NULL, 'Stale write succeeded';
  ASSERT (SELECT app_name FROM saas.public_branding('company-a')) = 'Company A2', 'Stale write changed projection';
END;
$test$;
ROLLBACK;
