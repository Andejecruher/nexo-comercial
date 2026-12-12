-- Campaign ownership diagnostic (Phase 2.6B) — READ ONLY.
--
-- Run only on an approved database or snapshot. It never writes, never
-- backfills and never returns phone numbers, message bodies, tokens or file
-- contents. Line and provider evidence is reported only to classify rows.
--
-- Usage (from backend/):
--   psql "$DATABASE_URL" -f scripts/diagnostics/campaign-ownership-audit.sql
--
-- Every campaign is classified. A strong line/phone match is evidence, not
-- authorization: no row is assigned by this report.

BEGIN TRANSACTION READ ONLY;

WITH line_tenants AS (
  -- A WABA can be shared by several lines. Collect their distinct owners.
  SELECT whatsapp_business_account_id AS waba_id,
         array_agg(DISTINCT communication_line_tenant_id::text)
           FILTER (WHERE communication_line_tenant_id IS NOT NULL) AS tenant_ids,
         count(*) FILTER (WHERE communication_line_tenant_id IS NULL) AS historical_lines
    FROM communication_lines
   WHERE whatsapp_business_account_id IS NOT NULL
   GROUP BY whatsapp_business_account_id
),
creator_memberships AS (
  SELECT c.created_by,
         count(*) AS memberships,
         array_agg(DISTINCT tm.tenant_id::text ORDER BY tm.tenant_id::text) AS tenant_ids
    FROM campaigns c
    JOIN tenant_memberships tm ON tm.user_id = c.created_by AND tm.status = 'active'
   GROUP BY c.created_by
),
recipient_evidence AS (
  SELECT r.campaign_id,
         array_agg(DISTINCT c.citizen_tenant_id::text)
           FILTER (WHERE c.citizen_tenant_id IS NOT NULL) AS citizen_tenant_ids,
         count(*) FILTER (WHERE r.citizen_id IS NULL) AS recipients_without_citizen,
         array_agg(DISTINCT m.tenant_id::text)
           FILTER (WHERE m.tenant_id IS NOT NULL) AS message_tenant_ids,
         count(*) FILTER (WHERE r.message_id IS NOT NULL AND m.id IS NULL) AS unprojected_message_ids
    FROM campaign_recipients r
    LEFT JOIN citizens c ON c.id = r.citizen_id
    LEFT JOIN messages m ON m.external_message_id = r.message_id
   GROUP BY r.campaign_id
)
SELECT
  c.id AS campaign_id,
  c.tenant_id AS campaign_tenant_id,
  c.line_id,
  cl.communication_line_tenant_id AS line_tenant_id,
  cl.whatsapp_business_account_id AS line_waba_id,
  c.phone_number_id AS campaign_phone_number_id,
  cl.whatsapp_phone_number_id AS line_phone_number_id,
  c.template_id,
  mt.tenant_id AS managed_template_tenant_id,
  a.id AS attachment_id,
  a.tenant_id AS attachment_tenant_id,
  cla.communication_line_tenant_id AS attachment_line_tenant_id,
  ln.tenant_ids AS waba_tenant_ids,
  ln.historical_lines AS waba_historical_lines,
  cm.memberships AS creator_active_memberships,
  cm.tenant_ids AS creator_membership_tenant_ids,
  re.citizen_tenant_ids AS recipient_citizen_tenant_ids,
  re.recipients_without_citizen,
  re.message_tenant_ids AS recipient_message_tenant_ids,
  re.unprojected_message_ids,
  (cl.id IS NULL) AS missing_line,
  (u.id IS NULL) AS missing_creator,
  (a.id IS NOT NULL AND a.campaign_id IS DISTINCT FROM c.id) AS attachment_not_claimed,
  CASE
    WHEN c.tenant_id IS NOT NULL THEN 'private-owner-assigned'
    WHEN cl.id IS NULL THEN 'insufficient-evidence-missing-line'
    WHEN cl.communication_line_tenant_id IS NOT NULL
         AND cl.whatsapp_phone_number_id IS NOT DISTINCT FROM c.phone_number_id
      THEN 'potential-unambiguous-line-evidence'
    WHEN cl.communication_line_tenant_id IS NOT NULL
      THEN 'crossed-reference-historical-to-private-line'
    WHEN cl.whatsapp_phone_number_id IS NOT NULL
         AND cl.whatsapp_phone_number_id IS DISTINCT FROM c.phone_number_id
      THEN 'inconsistent-phone-snapshot'
    WHEN coalesce(array_length(re.citizen_tenant_ids, 1), 0) > 1
      THEN 'ambiguous-recipient-owners'
    WHEN ln.tenant_ids IS NOT NULL AND array_length(ln.tenant_ids, 1) > 1
      THEN 'ambiguous-waba-owners'
    WHEN cl.communication_line_tenant_id IS NULL
         AND cl.whatsapp_phone_number_id IS NOT DISTINCT FROM c.phone_number_id
      THEN 'historical-legitimate-line-evidence'
    ELSE 'ambiguous-or-insufficient-evidence'
  END AS classification
FROM campaigns c
LEFT JOIN communication_lines cl ON cl.id = c.line_id
LEFT JOIN users u ON u.id = c.created_by
LEFT JOIN campaign_attachments a ON a.campaign_id = c.id
LEFT JOIN communication_lines cla ON cla.id = a.line_id
LEFT JOIN managed_templates mt ON mt.template_id = c.template_id
LEFT JOIN line_tenants ln ON ln.waba_id = cl.whatsapp_business_account_id
LEFT JOIN creator_memberships cm ON cm.created_by = c.created_by
LEFT JOIN recipient_evidence re ON re.campaign_id = c.id
ORDER BY classification, c.created_at, c.id;

-- Aggregate: how many campaigns of each class and how many cross references.
SELECT classification, count(*) AS campaigns
FROM (
  SELECT CASE
    WHEN c.tenant_id IS NOT NULL THEN 'private-owner-assigned'
    WHEN cl.id IS NULL THEN 'insufficient-evidence-missing-line'
    WHEN cl.communication_line_tenant_id IS NOT NULL
         AND cl.whatsapp_phone_number_id IS NOT DISTINCT FROM c.phone_number_id
      THEN 'potential-unambiguous-line-evidence'
    WHEN cl.communication_line_tenant_id IS NOT NULL
      THEN 'crossed-reference-historical-to-private-line'
    WHEN cl.whatsapp_phone_number_id IS NOT NULL
         AND cl.whatsapp_phone_number_id IS DISTINCT FROM c.phone_number_id
      THEN 'inconsistent-phone-snapshot'
    WHEN cl.communication_line_tenant_id IS NULL
         AND cl.whatsapp_phone_number_id IS NOT DISTINCT FROM c.phone_number_id
      THEN 'historical-legitimate-line-evidence'
    ELSE 'ambiguous-or-insufficient-evidence'
  END AS classification
  FROM campaigns c LEFT JOIN communication_lines cl ON cl.id = c.line_id
) classified
GROUP BY classification
ORDER BY classification;

COMMIT;

-- Findings that must stay contained until an authorized backfill:
--   * crossed-reference-historical-to-private-line
--   * inconsistent-phone-snapshot
--   * ambiguous-* / insufficient-evidence-*
-- None of them may be exposed through a tenant route or assigned by guess.
