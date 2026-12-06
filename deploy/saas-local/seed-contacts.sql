-- Requires the local fixture accounts and tenants. Run only as the migrator.
BEGIN;
DO $seed$
BEGIN
  IF current_database() <> 'nexo_phase01_saas_dev'
    OR current_user <> 'nexo_migrator'
    OR current_setting('cluster_name') <> 'nexo-saas-local' THEN
    RAISE EXCEPTION 'Contact fixtures require the local development migrator';
  END IF;
END;
$seed$;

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
