-- Development catalog v1. Inserts missing definitions without overriding published versions or availability.
BEGIN;
INSERT INTO saas.modules (slug, name, technically_available) SELECT slug, name, CASE
  WHEN slug = 'crm' THEN to_regclass('saas.citizens') IS NOT NULL
  WHEN slug IN ('branding.basic','branding.advanced','branding.hide_nexo') THEN to_regprocedure('saas.public_branding(text)') IS NOT NULL
  ELSE false END FROM (VALUES
  ('crm', 'CRM'), ('branding.basic', 'Basic Branding'), ('branding.advanced', 'Advanced Branding'),
  ('branding.hide_nexo', 'White Label'), ('sales', 'Sales'), ('tickets', 'Tickets'),
  ('whatsapp', 'WhatsApp'), ('whatsapp.campaigns', 'WhatsApp Campaigns'), ('ai_agents', 'AI Agents')
) AS modules(slug, name)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO saas.permissions (slug, module_slug, description) VALUES
  ('settings.read', NULL, 'Read company settings'),
  ('settings.write', NULL, 'Update company settings'),
  ('members.read', NULL, 'Read company memberships'),
  ('members.invite', NULL, 'Invite company members'),
  ('members.manage', NULL, 'Manage non-owner memberships'),
  ('members.manage_owners', NULL, 'Manage owner memberships and assignments'),
  ('audit.read', NULL, 'Read company audit events'),
  ('branding.read', 'branding.basic', 'Read company branding'),
  ('branding.write', 'branding.basic', 'Update company branding'),
  ('contacts.read', 'crm', 'Read company contacts'),
  ('contacts.write', 'crm', 'Modify company contacts'),
  ('tags.read', 'crm', 'Read company tags and assignments'),
  ('tags.write', 'crm', 'Modify company tags and assignments')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO saas.plans (code, version, name, status) VALUES
  ('starter', 1, 'Starter', 'active'),
  ('business', 1, 'Business', 'active'),
  ('pro', 1, 'Pro', 'active')
ON CONFLICT (code, version) DO NOTHING;

WITH entitlement(module_slug, first_plan) AS (VALUES
  ('crm', 1), ('branding.basic', 1), ('sales', 1), ('tickets', 1), ('whatsapp', 1),
  ('whatsapp.campaigns', 2), ('branding.advanced', 2), ('branding.hide_nexo', 3), ('ai_agents', 3)
)
INSERT INTO saas.plan_modules (plan_id, module_slug)
SELECT p.id, e.module_slug FROM saas.plans p CROSS JOIN entitlement e
WHERE p.version = 1 AND e.first_plan <= CASE p.code WHEN 'starter' THEN 1 WHEN 'business' THEN 2 WHEN 'pro' THEN 3 END
ON CONFLICT (plan_id, module_slug) DO NOTHING;

-- The foundation migration owns the module definition and backfills existing plans.
INSERT INTO saas.plan_modules (plan_id, module_slug, enabled)
SELECT plan_id, 'whatsapp.foundation', enabled
FROM saas.plan_modules WHERE module_slug = 'whatsapp'
  AND EXISTS (SELECT FROM saas.modules WHERE slug = 'whatsapp.foundation')
ON CONFLICT (plan_id, module_slug) DO NOTHING;

-- History is separately entitled and does not make operational WhatsApp available.
INSERT INTO saas.plan_modules (plan_id, module_slug, enabled)
SELECT plan_id, 'communications.history', enabled
FROM saas.plan_modules WHERE module_slug = 'whatsapp'
  AND EXISTS (SELECT FROM saas.modules WHERE slug = 'communications.history')
ON CONFLICT (plan_id, module_slug) DO NOTHING;

WITH quota(plan_code, limit_key, value) AS (VALUES
  ('starter', 'whatsapp_lines', 1), ('starter', 'users', 3), ('starter', 'contacts', 1000), ('starter', 'ai_agents', 0),
  ('business', 'whatsapp_lines', 5), ('business', 'users', 15), ('business', 'contacts', 10000), ('business', 'ai_agents', 0),
  ('pro', 'whatsapp_lines', 20), ('pro', 'users', 50), ('pro', 'contacts', 50000), ('pro', 'ai_agents', 10),
  ('business', 'campaign_recipients_daily', 2000), ('pro', 'campaign_recipients_daily', 2000)
)
INSERT INTO saas.plan_limits (plan_id, limit_key, value)
SELECT p.id, q.limit_key, q.value FROM saas.plans p JOIN quota q ON q.plan_code = p.code WHERE p.version = 1
ON CONFLICT (plan_id, limit_key) DO NOTHING;
COMMIT;
