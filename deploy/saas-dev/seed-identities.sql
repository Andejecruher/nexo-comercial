-- Run once the 21 SaaS migrations and seed-catalog.sql have completed as nexo_migrator.
-- Run with psql -X -q -U nexo_local_admin -d nexo_phase01_saas_dev -f <mounted seed-dev.sql>.
-- Export all five NEXO_LOCAL_FIXTURE_*_PASSWORD values below to that psql process.
-- Provide distinct generated passwords of at most 72 bytes (bcrypt's limit).
-- Rerunning adds missing fixtures but does not reset existing account passwords.
\set ON_ERROR_STOP on
\set ECHO none
\set SHOW_CONTEXT never
BEGIN;

-- This file only provisions fixed identities in the disposable development database.
-- Existing role assignments, platform grants and branding may have been revised.
DO $seed$
BEGIN
  IF current_database() <> 'nexo_phase01_saas_dev'
    OR current_user <> 'nexo_local_admin'
    OR session_user <> 'nexo_local_admin'
    OR current_setting('cluster_name') <> 'nexo-saas-local'
    OR current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 THEN
    RAISE EXCEPTION 'Development fixture requires the local SaaS PostgreSQL 16 database and bootstrap administrator';
  END IF;
END;
$seed$;

-- Avoid logging SQL statements containing credentials, including on errors.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;
SET LOCAL log_transaction_sample_rate = 0;

\set platform_password ''
\set owner_a_password ''
\set owner_b_password ''
\set shared_password ''
\set restricted_password ''
\getenv platform_password NEXO_LOCAL_FIXTURE_PLATFORM_PASSWORD
\getenv owner_a_password NEXO_LOCAL_FIXTURE_OWNER_A_PASSWORD
\getenv owner_b_password NEXO_LOCAL_FIXTURE_OWNER_B_PASSWORD
\getenv shared_password NEXO_LOCAL_FIXTURE_SHARED_PASSWORD
\getenv restricted_password NEXO_LOCAL_FIXTURE_RESTRICTED_PASSWORD

SELECT bool_and(octet_length(password) BETWEEN 1 AND 72)
  AND count(DISTINCT password COLLATE "C") = 5 AS valid_fixture_passwords
FROM (VALUES (:'platform_password'), (:'owner_a_password'), (:'owner_b_password'),
  (:'shared_password'), (:'restricted_password')) AS input(password)
\gset
\if :valid_fixture_passwords
\else
DO $seed$
BEGIN
  RAISE EXCEPTION 'Development fixtures require five distinct passwords of 1 to 72 bytes';
END;
$seed$;
\endif

SELECT pg_advisory_xact_lock(hashtextextended('nexo-dev-fixture-identities', 0));
CREATE TEMP TABLE new_fixture_tenants (id uuid PRIMARY KEY, slug text NOT NULL) ON COMMIT DROP;
WITH inserted AS (
INSERT INTO saas.users (id, email, password_hash)
SELECT id::uuid, email, saas.crypt(password, saas.gen_salt('bf', 12)) FROM (VALUES
  ('10000000-0000-4000-8000-000000000001', 'platform@example.test', :'platform_password'),
  ('10000000-0000-4000-8000-000000000002', 'owner-a@example.test', :'owner_a_password'),
  ('10000000-0000-4000-8000-000000000003', 'owner-b@example.test', :'owner_b_password'),
  ('10000000-0000-4000-8000-000000000004', 'shared@example.test', :'shared_password'),
  ('10000000-0000-4000-8000-000000000005', 'restricted@example.test', :'restricted_password')
) AS fixture(id, email, password) ON CONFLICT (id) DO NOTHING
RETURNING id, email
)
INSERT INTO saas.platform_admins (user_id)
SELECT id FROM inserted
WHERE id = '10000000-0000-4000-8000-000000000001' AND email = 'platform@example.test';

DO $seed$
BEGIN
  IF NOT EXISTS (SELECT FROM saas.tenants WHERE slug = 'company-a') THEN
    INSERT INTO pg_temp.new_fixture_tenants SELECT
      saas.provision_tenant('10000000-0000-4000-8000-000000000001', 'company-a', 'Company A',
        '10000000-0000-4000-8000-000000000002', 'starter', gen_random_uuid()), 'company-a';
  END IF;
  IF NOT EXISTS (SELECT FROM saas.tenants WHERE slug = 'company-b') THEN
    INSERT INTO pg_temp.new_fixture_tenants SELECT
      saas.provision_tenant('10000000-0000-4000-8000-000000000001', 'company-b', 'Company B',
        '10000000-0000-4000-8000-000000000003', 'pro', gen_random_uuid()), 'company-b';
  END IF;
END;
$seed$;

INSERT INTO saas.tenant_memberships (tenant_id, user_id)
SELECT t.id, u.id FROM pg_temp.new_fixture_tenants t CROSS JOIN saas.users u
WHERE (t.slug IN ('company-a','company-b') AND u.email = 'shared@example.test')
   OR (t.slug = 'company-a' AND u.email = 'restricted@example.test')
ON CONFLICT (tenant_id, user_id) DO NOTHING;
INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
SELECT m.tenant_id, m.id, r.id FROM saas.tenant_memberships m
JOIN saas.users u ON u.id = m.user_id
JOIN pg_temp.new_fixture_tenants t ON t.id = m.tenant_id
JOIN saas.roles r ON r.tenant_id = m.tenant_id AND r.slug =
  CASE WHEN u.email = 'restricted@example.test' THEN 'member' ELSE 'admin' END
WHERE t.slug IN ('company-a','company-b') AND u.email IN ('shared@example.test','restricted@example.test')
ON CONFLICT DO NOTHING;

UPDATE saas.tenant_branding b SET app_name = v.label, primary_color = v.primary_color,
  public_enabled = true
FROM pg_temp.new_fixture_tenants t JOIN (VALUES ('company-a','Company A','#1d4ed8'),('company-b','Company B','#7e22ce'))
  AS v(slug,label,primary_color) ON v.slug = t.slug
WHERE t.id = b.tenant_id AND b.app_name = 'Nexo Comercial';

COMMIT;
