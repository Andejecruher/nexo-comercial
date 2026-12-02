-- Idempotent development fixtures. Only the named disposable databases are eligible.
BEGIN;
DO $seed$
BEGIN
  IF current_database() NOT IN ('nexo_phase01_saas_test', 'nexo_phase01_saas_dev') THEN
    RAISE EXCEPTION 'Development fixture requires the disposable SaaS test or dev database';
  END IF;
END;
$seed$;

INSERT INTO saas.users (id, email, password_hash)
SELECT id::uuid, email, saas.crypt('nexo-local-fixture-only', saas.gen_salt('bf', 12)) FROM (VALUES
  ('10000000-0000-4000-8000-000000000001', 'platform@example.test'),
  ('10000000-0000-4000-8000-000000000002', 'owner-a@example.test'),
  ('10000000-0000-4000-8000-000000000003', 'owner-b@example.test'),
  ('10000000-0000-4000-8000-000000000004', 'shared@example.test'),
  ('10000000-0000-4000-8000-000000000005', 'restricted@example.test')
) AS fixture(id, email) ON CONFLICT (id) DO NOTHING;
INSERT INTO saas.platform_admins (user_id) VALUES ('10000000-0000-4000-8000-000000000001') ON CONFLICT DO NOTHING;

DO $seed$
BEGIN
  IF NOT EXISTS (SELECT FROM saas.tenants WHERE slug = 'company-a') THEN
    PERFORM saas.provision_tenant('10000000-0000-4000-8000-000000000001', 'company-a', 'Company A',
      '10000000-0000-4000-8000-000000000002', 'starter', gen_random_uuid());
  END IF;
  IF NOT EXISTS (SELECT FROM saas.tenants WHERE slug = 'company-b') THEN
    PERFORM saas.provision_tenant('10000000-0000-4000-8000-000000000001', 'company-b', 'Company B',
      '10000000-0000-4000-8000-000000000003', 'pro', gen_random_uuid());
  END IF;
END;
$seed$;

INSERT INTO saas.tenant_memberships (tenant_id, user_id)
SELECT t.id, u.id FROM saas.tenants t CROSS JOIN saas.users u
WHERE (t.slug IN ('company-a','company-b') AND u.email = 'shared@example.test')
   OR (t.slug = 'company-a' AND u.email = 'restricted@example.test')
ON CONFLICT (tenant_id, user_id) DO NOTHING;
INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
SELECT m.tenant_id, m.id, r.id FROM saas.tenant_memberships m
JOIN saas.users u ON u.id = m.user_id
JOIN saas.tenants t ON t.id = m.tenant_id
JOIN saas.roles r ON r.tenant_id = m.tenant_id AND r.slug =
  CASE WHEN u.email = 'restricted@example.test' THEN 'member' ELSE 'admin' END
WHERE t.slug IN ('company-a','company-b') AND u.email IN ('shared@example.test','restricted@example.test')
ON CONFLICT DO NOTHING;

UPDATE saas.tenant_branding b SET app_name = v.label, primary_color = v.primary_color,
  public_enabled = true
FROM saas.tenants t JOIN (VALUES ('company-a','Company A','#1d4ed8'),('company-b','Company B','#7e22ce'))
  AS v(slug,label,primary_color) ON v.slug = t.slug
WHERE t.id = b.tenant_id AND b.app_name = 'Nexo Comercial';

INSERT INTO saas.citizens (tenant_id, phone, name)
SELECT t.id, '529611112233', t.legal_name || ' contact'
FROM saas.tenants t WHERE t.slug IN ('company-a','company-b')
  AND NOT EXISTS (SELECT FROM saas.citizens c WHERE c.tenant_id = t.id AND c.phone = '529611112233');
INSERT INTO saas.tags (tenant_id, name)
SELECT id, 'Sample' FROM saas.tenants WHERE slug IN ('company-a','company-b') ON CONFLICT DO NOTHING;
INSERT INTO saas.citizen_tags (tenant_id, citizen_id, tag_id, assigned_by_member_id)
SELECT t.id, c.id, tag.id, member.id
FROM saas.tenants t
JOIN saas.citizens c ON c.tenant_id = t.id AND c.phone = '529611112233'
JOIN saas.tags tag ON tag.tenant_id = t.id AND tag.name = 'Sample'
JOIN saas.tenant_memberships member ON member.tenant_id = t.id AND member.user_id =
  CASE WHEN t.slug = 'company-a' THEN '10000000-0000-4000-8000-000000000002'::uuid
    ELSE '10000000-0000-4000-8000-000000000003'::uuid END
WHERE t.slug IN ('company-a','company-b') ON CONFLICT DO NOTHING;

COMMIT;
