-- Build fixed synthetic events only for the active fixture lines. The worker,
-- not the catalog role, admits these via the same scoped port as the simulator.
SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'tenantId', t.id, 'lineId', l.id, 'integrationId', i.id, 'wabaId', a.id,
  'metaAppId', i.meta_app_id, 'metaWabaId', a.waba_id, 'phoneNumberId', l.phone_number_id,
  'kind', 'message', 'phone', c.phone, 'externalId', 'wamid.nexo-dev-fixture-' || t.slug,
  'occurredAt', clock_timestamp(), 'messageType', 'text', 'body', 'Mensaje de muestra de Nexo Comercial'
)), '[]'::jsonb)
FROM saas.tenants t
JOIN saas.citizens c ON c.tenant_id = t.id
JOIN saas.whatsapp_integrations i ON i.tenant_id = t.id
JOIN saas.whatsapp_business_accounts a ON (a.tenant_id, a.integration_id) = (t.id, i.id)
JOIN saas.whatsapp_lines l ON (l.tenant_id, l.account_id) = (t.id, a.id)
JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (t.id, i.id)
WHERE current_database() = 'nexo_phase01_saas_dev' AND current_setting('cluster_name') = 'nexo-saas-local'
  AND current_user = 'nexo_migrator' AND session_user = 'nexo_migrator'
  AND (t.slug, i.meta_app_id, a.waba_id, l.phone_number_id) IN (
    ('company-a', '99000101', '99000102', '99000103'),
    ('company-b', '99000201', '99000202', '99000203')
  )
  AND c.phone = '529611112233' AND t.status = 'active' AND i.enabled AND l.enabled AND g.receive AND g.batches
  AND NOT EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = t.id);
