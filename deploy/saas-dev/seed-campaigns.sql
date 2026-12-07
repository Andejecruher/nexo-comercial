BEGIN;
SET LOCAL search_path = '';

DO $seed$
BEGIN
  IF current_database() <> 'nexo_phase01_saas_dev' OR current_setting('cluster_name') <> 'nexo-saas-local'
    OR current_user <> 'nexo_migrator' OR session_user <> 'nexo_migrator' THEN
    RAISE insufficient_privilege;
  END IF;
END;
$seed$;

WITH fixture AS (
  SELECT t.id AS tenant, l.id AS line, l.account_id AS account, a.integration_id AS integration,
    m.id AS member, m.user_id, c.id AS contact, c.phone
  FROM saas.tenants t
  JOIN saas.whatsapp_lines l ON l.tenant_id = t.id
  JOIN saas.whatsapp_business_accounts a ON (a.tenant_id, a.id) = (t.id, l.account_id)
  JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (t.id, a.integration_id)
  JOIN saas.tenant_memberships m ON m.tenant_id = t.id
  JOIN saas.citizens c ON c.tenant_id = t.id
  WHERE t.slug = 'company-b' AND t.status = 'active' AND l.phone_number_id = '99000203' AND l.enabled AND g.send
    AND m.user_id = '10000000-0000-4000-8000-000000000003' AND m.status = 'active'
    AND c.phone = '529611112233'
), template AS (
  INSERT INTO saas.whatsapp_templates (id, tenant_id, account_id, name, language, body, status)
  SELECT '10000000-0000-4000-8000-000000000101', tenant, account, 'Bienvenida local', 'es_MX',
    'Hola {{name}}, gracias por contactar a Nexo Comercial.', 'approved'
  FROM fixture ON CONFLICT DO NOTHING RETURNING id, version
), enabled AS (
  UPDATE saas.modules SET technically_available = true
  WHERE slug = 'whatsapp.campaigns' AND status = 'active' AND EXISTS (SELECT FROM template)
  RETURNING slug
), campaign AS (
  INSERT INTO saas.whatsapp_campaigns (id, tenant_id, line_id, account_id, integration_id, template_id, template_version,
    created_by_member_id, actor_member_id, actor_user_id, request_key, request_hash, name, purpose, state)
  SELECT '10000000-0000-4000-8000-000000000102', tenant, line, account, integration, template.id, template.version,
    member, member, user_id, '10000000-0000-4000-8000-000000000103',
    encode(saas.digest('nexo-local-campaign-fixture', 'sha256'), 'hex'),
    'Bienvenida de ejemplo', 'Mostrar el historial de un despacho de prueba', 'completed'
  FROM fixture CROSS JOIN template CROSS JOIN enabled ON CONFLICT DO NOTHING RETURNING id
)
INSERT INTO saas.whatsapp_campaign_recipients (tenant_id, line_id, campaign_id, contact_id, phone,
  rendered_body, cancelled_at, archived_dispatch, archived_receipt)
SELECT tenant, line, campaign.id, contact, phone, 'Hola, mensaje ficticio.', now(), 'accepted', 'delivered'
FROM fixture CROSS JOIN campaign ON CONFLICT DO NOTHING;

COMMIT;
