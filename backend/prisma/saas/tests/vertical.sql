-- Run with nexo_runtime LOGIN after seed-dev.sql.
\set ON_ERROR_STOP on
BEGIN;
DO $test$
DECLARE
  actor uuid;
  session uuid;
  company_a uuid;
  company_b uuid;
  membership uuid;
  contact_a uuid;
  contact_b uuid;
  tag_b uuid;
  affected integer;
BEGIN
  ASSERT (SELECT count(*) FROM saas.citizens) = 0, 'Contact lookup without a tenant exposed rows';
  ASSERT (SELECT app_name FROM saas.public_branding('company-a')) = 'Company A', 'Public branding incorrect';

  SELECT session_id, user_id INTO STRICT session, actor FROM saas.open_session(
    'shared@example.test', 'nexo-local-fixture-only', decode(repeat('57',32),'hex'), now() + interval '1 day');
  SELECT id INTO STRICT company_a FROM saas.list_tenants(actor, session) WHERE slug = 'company-a';
  SELECT id INTO STRICT company_b FROM saas.list_tenants(actor, session) WHERE slug = 'company-b';
  PERFORM set_config('nexo.user_id', actor::text, true), set_config('nexo.session_id', session::text, true),
    set_config('nexo.request_id', gen_random_uuid()::text, true);

  membership := saas.resolve_membership(actor, session, company_b);
  PERFORM set_config('nexo.tenant_id', company_b::text, true), set_config('nexo.membership_id', membership::text, true);
  INSERT INTO saas.citizens (tenant_id, phone, name) VALUES (company_b, '529611234567', 'B') RETURNING id INTO contact_b;
  INSERT INTO saas.tags (tenant_id, name) VALUES (company_b, 'Customer') RETURNING id INTO tag_b;

  membership := saas.resolve_membership(actor, session, company_a);
  PERFORM set_config('nexo.tenant_id', company_a::text, true), set_config('nexo.membership_id', membership::text, true);
  INSERT INTO saas.citizens (tenant_id, phone, name) VALUES (company_a, '529611234567', 'A') RETURNING id INTO contact_a;
  INSERT INTO saas.tags (tenant_id, name) VALUES (company_a, 'Customer');
  ASSERT (SELECT count(*) FROM saas.citizens WHERE phone = '529611234567') = 1, 'Phone lookup crossed tenants';

  BEGIN
    INSERT INTO saas.citizens (tenant_id, phone) VALUES (company_b, '529611234568');
    RAISE EXCEPTION 'Cross-tenant insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE saas.citizens SET name = 'Forbidden' WHERE id = contact_b;
  GET DIAGNOSTICS affected = ROW_COUNT;
  ASSERT affected = 0, 'Cross-tenant update succeeded';
  DELETE FROM saas.citizens WHERE id = contact_b;
  GET DIAGNOSTICS affected = ROW_COUNT;
  ASSERT affected = 0, 'Cross-tenant delete succeeded';

  BEGIN
    INSERT INTO saas.citizen_tags (tenant_id, citizen_id, tag_id, assigned_by_member_id)
      VALUES (company_a, contact_a, tag_b, membership);
    RAISE EXCEPTION 'Cross-tenant tag relationship accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO saas.citizens (tenant_id, phone) VALUES (company_a, '529611234567');
    RAISE EXCEPTION 'Duplicate phone accepted inside tenant';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$test$;
ROLLBACK;
